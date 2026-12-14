// Package garmin implements the published Garmin Connect Personal API.
// Endpoint and DTO reference: https://developer.garmin.com/gc-developer-program/personal/swagger-docs/
package garmin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"g-sign/internal/model"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const BaseURL = "https://personal.connectapi.garmin.com"
const tokenPath = "/personalapitoken-service/personal-api/personal-api-key/token"

type Client struct {
	HTTP           *http.Client
	Base           string
	token          string
	expires        time.Time
	Delay          time.Duration
	MaxRateRetries int
	OnRateLimit    func(time.Duration)
	wait           func(context.Context, time.Duration) error
}

func New() *Client {
	return &Client{HTTP: &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, Base: BaseURL, Delay: 3 * time.Second, MaxRateRetries: 4}
}

var (
	ErrConnection    = errors.New("Garmin connection failed")
	ErrTimeout       = errors.New("Garmin request timed out")
	ErrTokenResponse = errors.New("invalid Garmin token response")
)

// Fresh preserves the transport configuration without reusing account tokens.
func (c *Client) Fresh() *Client {
	return &Client{HTTP: c.HTTP, Base: c.Base, Delay: c.Delay, MaxRateRetries: c.MaxRateRetries, wait: c.wait}
}

type StatusError struct {
	Code    int
	RetryAt time.Time
}

func (e StatusError) Error() string {
	if e.Code == 429 && !e.RetryAt.IsZero() {
		return "Garmin HTTP 429; повтор после " + e.RetryAt.UTC().Format(time.RFC3339)
	}
	return fmt.Sprintf("Garmin HTTP %d", e.Code)
}
func sleepContext(ctx context.Context, delay time.Duration) error {
	if delay <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}
func (c *Client) pause(ctx context.Context, delay time.Duration) error {
	if c.wait != nil {
		return c.wait(ctx, delay)
	}
	return sleepContext(ctx, delay)
}
func retryDelay(value string, now time.Time, fallback time.Duration) time.Duration {
	if seconds, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64); err == nil && seconds >= 0 && seconds <= int64((1<<63-1)/time.Second) {
		return time.Duration(seconds) * time.Second
	}
	if date, err := http.ParseTime(value); err == nil {
		if date.Before(now) {
			return 0
		}
		return date.Sub(now)
	}
	return fallback
}
func resource(path string) string {
	switch {
	case strings.HasPrefix(path, tokenPath):
		return "token"
	case strings.HasPrefix(path, "/usersummary-service/"):
		return "daily summaries"
	case strings.HasPrefix(path, "/sleep-service/"):
		return "sleep"
	case strings.HasPrefix(path, "/hrv-service/"):
		return "HRV"
	case strings.HasPrefix(path, "/wellness-service/"):
		return "heart rate"
	case strings.HasPrefix(path, "/activitylist-service/"):
		return "activities"
	default:
		return "data"
	}
}
func (c *Client) request(ctx context.Context, method, path, auth string) ([]byte, error) {
	for attempt := 0; ; attempt++ {
		if err := c.pause(ctx, c.Delay); err != nil {
			return nil, err
		}
		req, e := http.NewRequestWithContext(ctx, method, c.Base+path, nil)
		if e != nil {
			return nil, errors.New("invalid Garmin request")
		}
		req.Header.Set("Authorization", auth)
		req.Header.Set("Accept", "application/json")
		if strings.HasPrefix(path, "/download-service/") {
			req.Header.Set("Accept", "application/zip, application/x-zip-compressed, application/octet-stream")
		}
		if path == tokenPath {
			req.Header.Set("Accept", "*/*")
		}
		resp, e := c.HTTP.Do(req)
		if e != nil {
			if errors.Is(e, context.Canceled) {
				return nil, context.Canceled
			}
			var network net.Error
			if errors.Is(e, context.DeadlineExceeded) || (errors.As(e, &network) && network.Timeout()) {
				return nil, ErrTimeout
			}
			return nil, ErrConnection
		}
		if resp.StatusCode == 429 {
			backoff := time.Minute * time.Duration(1<<min(attempt, 4))
			delay := retryDelay(resp.Header.Get("Retry-After"), time.Now(), backoff)
			retryAt := time.Now().Add(delay)
			resp.Body.Close()
			// This is a conservative local pacing policy, not a published Garmin quota.
			if c.Delay > 0 {
				c.Delay = min(c.Delay*2, 15*time.Second)
			}
			slog.Warn("Garmin rate limit", "resource", resource(path), "retry_at", retryAt.UTC().Format(time.RFC3339), "attempt", attempt+1)
			status := StatusError{Code: 429, RetryAt: retryAt}
			if method != http.MethodGet || attempt >= c.MaxRateRetries {
				return nil, status
			}
			if deadline, ok := ctx.Deadline(); ok && retryAt.After(deadline) {
				return nil, status
			}
			if c.OnRateLimit != nil {
				c.OnRateLimit(delay)
			}
			e = c.pause(ctx, delay)
			if c.OnRateLimit != nil {
				c.OnRateLimit(0)
			}
			if e != nil {
				return nil, e
			}
			continue
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			resp.Body.Close()
			return nil, StatusError{Code: resp.StatusCode}
		}
		max := 16 << 20
		if strings.HasPrefix(path, "/download-service/") {
			max = 32 << 20
		}
		b, e := io.ReadAll(io.LimitReader(resp.Body, int64(max)+1))
		resp.Body.Close()
		if e != nil {
			return nil, errors.New("cannot read Garmin response")
		}
		if len(b) > max {
			return nil, errors.New("Garmin response too large")
		}
		return b, nil
	}
}

func (c *Client) Authorize(ctx context.Context, key string) error {
	b, e := c.request(ctx, "POST", tokenPath, "ApiKey "+key)
	if e != nil {
		return e
	}
	token := strings.TrimSpace(string(b))
	if token == "" || strings.ContainsAny(token, "\r\n") {
		return ErrTokenResponse
	}
	// The official token endpoint returns a raw JWT, not a JSON object.
	c.token = token
	c.expires = time.Now().Add(20 * time.Hour)
	return nil
}
func (c *Client) get(ctx context.Context, path string, out any) error {
	b, e := c.request(ctx, "GET", path, "Bearer "+c.token)
	if e != nil {
		return fmt.Errorf("%s: %w", resource(path), e)
	}
	if len(b) == 0 {
		return nil
	}
	if e = json.Unmarshal(b, out); e != nil {
		return errors.New("invalid Garmin data response")
	}
	return nil
}
func num(v *float64, positive bool) *float64 {
	if v == nil || *v < 0 || (positive && *v == 0) {
		return nil
	}
	return v
}

type daily struct {
	Date     string `json:"calendarDate"`
	Movement struct {
		Steps struct {
			Value *float64 `json:"value"`
		} `json:"steps"`
	} `json:"movement"`
	Calories struct {
		Total *float64 `json:"burnedTotal"`
	} `json:"calories"`
	Heart struct {
		Resting *float64 `json:"restingValue"`
	} `json:"heartRate"`
	Stress struct {
		Average *float64 `json:"avgLevel"`
	} `json:"stress"`
	Battery struct {
		Latest *float64 `json:"latestValue"`
	} `json:"bodyBattery"`
}
type sleep struct {
	Date   string   `json:"calendarDate"`
	Total  *float64 `json:"sleepTimeSeconds"`
	Deep   *float64 `json:"deepSleepSeconds"`
	Light  *float64 `json:"lightSleepSeconds"`
	REM    *float64 `json:"remSleepSeconds"`
	Awake  *float64 `json:"awakeSleepSeconds"`
	Scores map[string]struct {
		Value *float64 `json:"value"`
	} `json:"sleepScores"`
}
type activity struct {
	ID    int64  `json:"activityId"`
	Name  string `json:"activityName"`
	Start string `json:"startTimeLocal"`
	Type  struct {
		Key string `json:"typeKey"`
	} `json:"activityType"`
	Seconds float64  `json:"duration"`
	Meters  float64  `json:"distance"`
	HR      *float64 `json:"averageHR"`
	MaxHR   *float64 `json:"maxHR"`
}

func (c *Client) Fetch(ctx context.Context, key string, start, end time.Time) ([]model.Day, []model.Activity, error) {
	if c.token == "" || time.Now().After(c.expires) {
		if e := c.Authorize(ctx, key); e != nil {
			return nil, nil, e
		}
	}
	ds, as, e := c.fetch(ctx, start, end)
	var se StatusError
	if errors.As(e, &se) && se.Code == 401 {
		if e = c.Authorize(ctx, key); e != nil {
			return nil, nil, e
		}
		return c.fetch(ctx, start, end)
	}
	return ds, as, e
}
func (c *Client) fetch(ctx context.Context, start, end time.Time) ([]model.Day, []model.Activity, error) {
	from, to := model.Date(start), model.Date(end)
	q := url.Values{"startDate": {from}, "endDate": {to}}.Encode()
	var summaries struct {
		Data []daily `json:"data"`
	}
	if e := c.get(ctx, "/usersummary-service/v2/dailysummaries?"+q, &summaries); e != nil {
		return nil, nil, e
	}
	byDate := map[string]*model.Day{}
	day := func(date string) *model.Day {
		if date < from || date > to {
			return nil
		}
		if byDate[date] == nil {
			byDate[date] = &model.Day{Date: date}
		}
		return byDate[date]
	}
	for _, d := range summaries.Data {
		v := day(d.Date)
		if v == nil {
			continue
		}
		v.Steps = num(d.Movement.Steps.Value, false)
		v.RestingHR = num(d.Heart.Resting, true)
		v.Stress = num(d.Stress.Average, false)
		v.BodyBattery = num(d.Battery.Latest, true)
		v.Calories = num(d.Calories.Total, false)
	}
	var sleeps []sleep
	if e := c.get(ctx, "/sleep-service/sleep/dailySleepSummariesByDate?"+q, &sleeps); e != nil {
		return nil, nil, e
	}
	for _, d := range sleeps {
		v := day(d.Date)
		if v == nil {
			continue
		}
		v.SleepSeconds = num(d.Total, true)
		v.DeepSeconds = num(d.Deep, false)
		v.LightSeconds = num(d.Light, false)
		v.REMSeconds = num(d.REM, false)
		v.AwakeSeconds = num(d.Awake, false)
		v.SleepScore = num(d.Scores["overall"].Value, false)
	}
	var hrv struct {
		Summaries []struct {
			Date    string   `json:"calendarDate"`
			Average *float64 `json:"lastNightAvg"`
		} `json:"hrvSummaries"`
	}
	if e := c.get(ctx, "/hrv-service/hrv/daily/"+from+"/"+to, &hrv); e != nil {
		return nil, nil, e
	}
	for _, d := range hrv.Summaries {
		if v := day(d.Date); v != nil {
			v.HRV = num(d.Average, true)
		}
	}
	days := []model.Day{}
	for date := start; !date.After(end); date = date.AddDate(0, 0, 1) {
		var heart struct {
			Values [][]*float64 `json:"heartRateValues"`
		}
		if e := c.get(ctx, "/wellness-service/wellness/dailyHeartRate?date="+model.Date(date), &heart); e != nil {
			return nil, nil, e
		}
		var values []*float64
		for _, p := range heart.Values {
			if len(p) >= 2 {
				if n := num(p[1], true); n != nil {
					values = append(values, n)
				}
			}
		}
		if len(values) > 0 {
			day(model.Date(date)).AverageHR = model.Mean(values)
		}
		if d := byDate[model.Date(date)]; d != nil {
			days = append(days, *d)
		}
	}
	activities := []model.Activity{}
	for offset := 0; offset < 100000; offset += 100 {
		var page []activity
		if e := c.get(ctx, "/activitylist-service/activities/search/activities?"+q+"&excludeChildren=true&limit=100&start="+strconv.Itoa(offset), &page); e != nil {
			return nil, nil, e
		}
		for _, a := range page {
			if a.ID <= 0 || len(a.Start) < 10 {
				continue
			}
			date := a.Start[:10]
			if date < from || date > to {
				continue
			}
			activities = append(activities, model.Activity{ID: strconv.FormatInt(a.ID, 10), Date: date, Name: a.Name, Type: a.Type.Key, Seconds: a.Seconds, Meters: a.Meters, AverageHR: num(a.HR, true), MaxHR: num(a.MaxHR, true)})
		}
		if len(page) < 100 {
			return days, activities, nil
		}
	}
	return nil, nil, errors.New("Garmin activity pagination limit exceeded")
}
