package garmin

import (
	"context"
	"encoding/json"
	"errors"
	"g-sign/internal/activityfit"
	"g-sign/internal/model"
	"math"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

func (c *Client) withToken(ctx context.Context, key string, fn func() error) error {
	if c.token == "" || time.Now().After(c.expires) {
		if e := c.Authorize(ctx, key); e != nil {
			return e
		}
	}
	e := fn()
	var status StatusError
	if errors.As(e, &status) && status.Code == 401 {
		if e = c.Authorize(ctx, key); e != nil {
			return e
		}
		return fn()
	}
	return e
}
func (c *Client) ActivityDetail(ctx context.Context, key string, a model.Activity) (model.Detail, error) {
	var b []byte
	e := c.withToken(ctx, key, func() error {
		var err error
		b, err = c.request(ctx, "GET", "/download-service/files/activity/"+a.ID, "Bearer "+c.token)
		return err
	})
	if e != nil {
		return model.Detail{}, e
	}
	return activityfit.Decode(ctx, b, a.Name)
}
func timestamp(raw json.RawMessage, loc *time.Location) time.Time {
	if len(raw) == 0 || string(raw) == "null" {
		return time.Time{}
	}
	var n float64
	if json.Unmarshal(raw, &n) == nil {
		if n > 1e11 {
			n /= 1000
		}
		if n > 6e8 && n < 8e9 {
			return time.UnixMilli(int64(n * 1000))
		}
		return time.Time{}
	}
	var s string
	if json.Unmarshal(raw, &s) != nil {
		return time.Time{}
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05.999999999", "2006-01-02 15:04:05.999999999"} {
		if t, e := time.ParseInLocation(layout, s, loc); e == nil {
			return t
		}
	}
	return time.Time{}
}
func rawNumber(raw json.RawMessage) (float64, bool) {
	var n float64
	if json.Unmarshal(raw, &n) == nil && string(raw) != "null" && !math.IsNaN(n) && !math.IsInf(n, 0) {
		return n, true
	}
	return 0, false
}
func optionalMissing(e error) bool {
	var status StatusError
	return errors.As(e, &status) && (status.Code == 404 || status.Code == 403)
}
func descriptorIndexes(items []map[string]json.RawMessage, valueKey string, defaultValue int) (int, int) {
	ti, vi := 0, defaultValue
	for _, d := range items {
		index := -1
		key := ""
		for k, v := range d {
			if strings.HasSuffix(strings.ToLower(k), "index") {
				json.Unmarshal(v, &index)
			}
			if strings.HasSuffix(strings.ToLower(k), "key") {
				json.Unmarshal(v, &key)
			}
		}
		if index < 0 {
			continue
		}
		if strings.EqualFold(key, "timestamp") {
			ti = index
		}
		if strings.EqualFold(key, valueKey) {
			vi = index
		}
	}
	return ti, vi
}
func appendRows(series *model.Series, rows [][]json.RawMessage, ti, vi int, start, end time.Time, min, max float64) {
	for _, row := range rows {
		if ti < 0 || vi < 0 || ti >= len(row) || vi >= len(row) {
			continue
		}
		t := timestamp(row[ti], time.UTC)
		if t.IsZero() || t.Before(start) || t.After(end) {
			continue
		}
		v, ok := rawNumber(row[vi])
		if ok && v >= min && v <= max {
			series.Points = append(series.Points, model.Point{X: t.Sub(start).Seconds(), Y: v})
		}
	}
}
func (c *Client) SleepDetail(ctx context.Context, key, date string, loc *time.Location) (model.Detail, error) {
	d := model.Detail{Kind: "sleep", Title: "Ночь · " + date, Series: []model.Series{}, Notes: []string{"Personal API отдаёт суммы фаз сна, но не интервалы фаз. Гипнограмма по этим данным не строится."}, FetchedAt: time.Now().Unix()}
	e := c.withToken(ctx, key, func() error {
		var raw map[string]json.RawMessage
		if e := c.get(ctx, "/sleep-service/sleep/dailySleep?date="+url.QueryEscape(date), &raw); e != nil {
			if optionalMissing(e) {
				d.Notes = append(d.Notes, "Garmin не вернул подробности этой ночи.")
				return nil
			}
			return e
		}
		if nested, ok := raw["dailySleepDTO"]; ok {
			if json.Unmarshal(nested, &raw) != nil {
				return errors.New("invalid Garmin sleep data")
			}
		}
		d.Day = &model.Day{Date: date}
		for name, dst := range map[string]**float64{"sleepTimeSeconds": &d.Day.SleepSeconds, "deepSleepSeconds": &d.Day.DeepSeconds, "lightSleepSeconds": &d.Day.LightSeconds, "remSleepSeconds": &d.Day.REMSeconds, "awakeSleepSeconds": &d.Day.AwakeSeconds} {
			if n, ok := rawNumber(raw[name]); ok && n >= 0 {
				*dst = model.Ptr(n)
			}
		}
		var scores map[string]struct {
			Value *float64 `json:"value"`
		}
		if json.Unmarshal(raw["sleepScores"], &scores) == nil {
			d.Day.SleepScore = scores["overall"].Value
		}
		start, end := timestamp(raw["sleepStartTimestampGMT"], time.UTC), timestamp(raw["sleepEndTimestampGMT"], time.UTC)
		if start.IsZero() || end.IsZero() {
			start, end = timestamp(raw["sleepStartTimestampLocal"], loc), timestamp(raw["sleepEndTimestampLocal"], loc)
		}
		if start.IsZero() || end.IsZero() || !end.After(start) || end.Sub(start) > 48*time.Hour {
			d.Notes = append(d.Notes, "Время начала и окончания сна недоступно; точный ночной график не построен.")
			return nil
		}
		d.Start = start.Unix()
		d.Duration = end.Sub(start).Seconds()
		heart := model.Series{ID: "heart_rate", Name: "ЧСС", Unit: "уд/мин", Color: "#d33f3f"}
		battery := model.Series{ID: "body_battery", Name: "Body Battery", Unit: "/100", Color: "#4c8f0b"}
		oxygen := model.Series{ID: "spo2", Name: "SpO₂", Unit: "%", Color: "#0d7f88"}
		from := time.Date(start.In(loc).Year(), start.In(loc).Month(), start.In(loc).Day(), 0, 0, 0, 0, loc)
		to := time.Date(end.In(loc).Year(), end.In(loc).Month(), end.In(loc).Day(), 0, 0, 0, 0, loc)
		for day := from; !day.After(to); day = day.AddDate(0, 0, 1) {
			var hr struct {
				Values [][]json.RawMessage `json:"heartRateValues"`
			}
			if e := c.get(ctx, "/wellness-service/wellness/dailyHeartRate?date="+model.Date(day), &hr); e != nil {
				if !optionalMissing(e) {
					return e
				}
			} else {
				appendRows(&heart, hr.Values, 0, 1, start, end, 1, 255)
			}
			var spo struct {
				Rows        [][]json.RawMessage          `json:"spO2SingleValues"`
				Descriptors []map[string]json.RawMessage `json:"spO2SingleValuesDescriptorList"`
			}
			if e := c.get(ctx, "/wellness-service/wellness/daily/spo2acclimation/"+model.Date(day), &spo); e != nil {
				if !optionalMissing(e) {
					return e
				}
			} else {
				ti, vi := descriptorIndexes(spo.Descriptors, "spo2Level", 1)
				appendRows(&oxygen, spo.Rows, ti, vi, start, end, 1, 100)
			}
		}
		var reports []struct {
			Rows        [][]json.RawMessage          `json:"bodyBatteryValuesArray"`
			Descriptors []map[string]json.RawMessage `json:"bodyBatteryValueDescriptorDTOList"`
		}
		q := url.Values{"startDate": {model.Date(from)}, "endDate": {model.Date(to)}}.Encode()
		if e := c.get(ctx, "/wellness-service/wellness/bodyBattery/reports/daily?"+q, &reports); e != nil {
			if !optionalMissing(e) {
				return e
			}
		} else {
			for _, report := range reports {
				fallback := 1
				if len(report.Rows) > 0 && len(report.Rows[0]) > 2 {
					fallback = 2
				}
				ti, vi := descriptorIndexes(report.Descriptors, "bodyBatteryLevel", fallback)
				appendRows(&battery, report.Rows, ti, vi, start, end, 0, 100)
			}
		}
		d.Series = []model.Series{}
		for _, s := range []model.Series{heart, battery, oxygen} {
			if len(s.Points) == 0 {
				continue
			}
			sort.Slice(s.Points, func(i, j int) bool { return s.Points[i].X < s.Points[j].X })
			points := s.Points[:0]
			for _, p := range s.Points {
				if len(points) > 0 && points[len(points)-1].X == p.X {
					points[len(points)-1] = p
				} else {
					points = append(points, p)
				}
			}
			s.Points = points
			d.Series = append(d.Series, s)
		}
		if len(d.Series) == 0 {
			d.Notes = append(d.Notes, "Ночных измерений ЧСС, Body Battery и SpO₂ нет.")
		}
		return nil
	})
	return d, e
}

// Numeric identifiers are checked before being placed into an upstream URL.
func ValidActivityID(id string) bool { n, e := strconv.ParseUint(id, 10, 64); return e == nil && n > 0 }

func (c *Client) DayDetail(ctx context.Context, key, date string, loc *time.Location) (model.Detail, error) {
	start, e := time.ParseInLocation(time.DateOnly, date, loc)
	if e != nil {
		return model.Detail{}, e
	}
	end := start.AddDate(0, 0, 1)
	d := model.Detail{Kind: "day", Title: "ЧСС за день · " + date, Start: start.Unix(), Duration: end.Sub(start).Seconds(), Series: []model.Series{}, Notes: []string{"Время суток в вашем часовом поясе. Пропущенные измерения не заменяются нулём."}, FetchedAt: time.Now().Unix()}
	e = c.withToken(ctx, key, func() error {
		var hr struct {
			Values [][]json.RawMessage `json:"heartRateValues"`
		}
		if e := c.get(ctx, "/wellness-service/wellness/dailyHeartRate?date="+url.QueryEscape(date), &hr); e != nil {
			return e
		}
		s := model.Series{ID: "heart_rate", Name: "ЧСС", Unit: "уд/мин", Color: "#d33f3f"}
		appendRows(&s, hr.Values, 0, 1, start, end, 1, 255)
		sort.Slice(s.Points, func(i, j int) bool { return s.Points[i].X < s.Points[j].X })
		if len(s.Points) > 0 {
			d.Series = append(d.Series, s)
		}
		return nil
	})
	return d, e
}
