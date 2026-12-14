package garmin

import (
	"errors"

	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestDocumentedDTOsPaginationAndTokenRefresh(t *testing.T) {
	tokens, pages, heart := 0, 0, 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == tokenPath {
			if r.Method != "POST" || r.Header.Get("Authorization") != "ApiKey secret" {
				t.Error("invalid token exchange")
			}
			tokens++
			fmt.Fprint(w, fmt.Sprintf("jwt-token-%d", tokens))
			return
		}
		if r.Header.Get("Authorization") == "Bearer jwt-token-1" {
			w.WriteHeader(401)
			return
		}
		if r.Header.Get("Authorization") != "Bearer jwt-token-2" {
			t.Error("missing bearer token")
		}
		switch r.URL.Path {
		case "/usersummary-service/v2/dailysummaries":
			fmt.Fprint(w, `{"data":[{"calendarDate":"2026-12-13","movement":{"steps":{"value":7500}},"heartRate":{"restingValue":53},"bodyBattery":{"latestValue":73},"stress":{"avgLevel":-1},"calories":{"burnedTotal":2200}}]}`)
		case "/sleep-service/sleep/dailySleepSummariesByDate":
			fmt.Fprint(w, `[{"calendarDate":"2026-12-13","sleepTimeSeconds":28000,"deepSleepSeconds":5000,"sleepScores":{"overall":{"value":89}}}]`)
		case "/hrv-service/hrv/daily/2026-12-13/2026-12-13":
			fmt.Fprint(w, `{"hrvSummaries":[{"calendarDate":"2026-12-13","lastNightAvg":65}]}`)
		case "/wellness-service/wellness/dailyHeartRate":
			heart++
			if r.URL.Query().Get("date") != "2026-12-13" {
				t.Error("wrong heart date")
			}
			fmt.Fprint(w, `{"heartRateValues":[[1,60],[2,null],[3,-1],[4,80],[5,0]]}`)
		case "/activitylist-service/activities/search/activities":
			pages++
			if r.URL.Query().Get("excludeChildren") != "true" {
				t.Error("multisport double counting")
			}
			n := 100
			offset := 0
			if r.URL.Query().Get("start") == "100" {
				n = 1
				offset = 100
			}
			page := []map[string]any{}
			for i := 0; i < n; i++ {
				page = append(page, map[string]any{"activityId": offset + i + 1, "activityName": "Run", "startTimeLocal": "2026-12-13 10:00:00", "activityType": map[string]string{"typeKey": "running"}, "duration": 1800, "distance": 5000, "averageHR": 145})
			}
			json.NewEncoder(w).Encode(page)
		default:
			t.Error("unexpected path", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	c := New()
	c.Base = server.URL
	c.Delay = 0
	c.HTTP = server.Client()
	date, _ := time.Parse(time.DateOnly, "2026-12-13")
	days, as, e := c.Fetch(context.Background(), "secret", date, date)
	if e != nil {
		t.Fatal(e)
	}
	if tokens != 2 || heart != 1 || pages != 2 || len(as) != 101 || len(days) != 1 {
		t.Fatalf("wrong request counts %d %d %d %d %d", tokens, heart, pages, len(as), len(days))
	}
	d := days[0]
	if *d.Steps != 7500 || *d.RestingHR != 53 || *d.AverageHR != 70 || d.Stress != nil || *d.HRV != 65 || *d.SleepScore != 89 || *d.BodyBattery != 73 {
		t.Fatalf("bad normalization %+v", d)
	}
}
func TestErrorsDoNotExposeCredentials(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(429); fmt.Fprint(w, "secret-key") }))
	defer server.Close()
	c := New()
	c.Base = server.URL
	c.Delay = 0
	c.HTTP = server.Client()
	e := c.Authorize(context.Background(), "secret-key")
	if e == nil || strings.Contains(e.Error(), "secret-key") {
		t.Fatal("credential leak", e)
	}
}

type failedTransport struct{ err error }

func (f failedTransport) RoundTrip(*http.Request) (*http.Response, error) { return nil, f.err }

type timeoutFailure struct{}

func (timeoutFailure) Error() string   { return "private-key in transport details" }
func (timeoutFailure) Timeout() bool   { return true }
func (timeoutFailure) Temporary() bool { return true }
func TestTransportErrorsAreClassifiedWithoutLeakingDetails(t *testing.T) {
	tests := []struct {
		name      string
		transport error
		want      error
	}{{"timeout", timeoutFailure{}, ErrTimeout}, {"network", errors.New("private-key in URL"), ErrConnection}, {"canceled", context.Canceled, context.Canceled}}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			c := New()
			c.Delay = 0
			c.HTTP = &http.Client{Transport: failedTransport{tc.transport}}
			err := c.Authorize(context.Background(), "private-key")
			if !errors.Is(err, tc.want) || strings.Contains(err.Error(), "private-key") {
				t.Fatalf("unsafe or unclassified error: %v", err)
			}
		})
	}
}

func TestRetryAfterAndBoundedRateLimitRetries(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	for _, tc := range []struct {
		header string
		want   time.Duration
	}{{"7", 7 * time.Second}, {now.Add(20 * time.Second).Format(http.TimeFormat), 20 * time.Second}, {"invalid", time.Minute}, {"-1", time.Minute}, {"99999999999999999999", time.Minute}} {
		if got := retryDelay(tc.header, now, time.Minute); got != tc.want {
			t.Fatalf("Retry-After %q: %v", tc.header, got)
		}
	}
	calls := 0
	var waits []time.Duration
	var notices []time.Duration
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls < 3 {
			w.Header().Set("Retry-After", "7")
			w.WriteHeader(429)
			fmt.Fprint(w, "private upstream body")
			return
		}
		fmt.Fprint(w, `{"ok":true}`)
	}))
	defer server.Close()
	c := New()
	c.Base = server.URL
	c.HTTP = server.Client()
	c.Delay = 0
	c.wait = func(ctx context.Context, d time.Duration) error {
		if d > 0 {
			waits = append(waits, d)
		}
		return ctx.Err()
	}
	c.OnRateLimit = func(d time.Duration) { notices = append(notices, d) }
	var out struct {
		OK bool `json:"ok"`
	}
	if err := c.get(context.Background(), "/sleep-service/example", &out); err != nil {
		t.Fatal(err)
	}
	if calls != 3 || !out.OK || len(waits) != 2 || waits[0] != 7*time.Second || waits[1] != 7*time.Second || len(notices) != 4 || notices[3] != 0 {
		t.Fatal("wrong retry behavior", calls, waits, notices)
	}
	calls = 0
	c.MaxRateRetries = 1
	err := c.get(context.Background(), "/sleep-service/example", &out)
	var status StatusError
	if !errors.As(err, &status) || status.Code != 429 || status.RetryAt.IsZero() || calls != 2 {
		t.Fatal("retry limit not honored", calls, err)
	}
	calls = 0
	err = c.Authorize(context.Background(), "private-key")
	if !errors.As(err, &status) || status.Code != 429 || calls != 1 {
		t.Fatal("interactive token exchange retried unexpectedly")
	}
}
func TestRateLimitRespectsDeadlineAndCancellation(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Retry-After", "3600")
		w.WriteHeader(429)
	}))
	defer server.Close()
	c := New()
	c.Base = server.URL
	c.HTTP = server.Client()
	c.Delay = 0
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	var out any
	err := c.get(ctx, "/usersummary-service/example", &out)
	var status StatusError
	if !errors.As(err, &status) || status.Code != 429 || calls != 1 || time.Until(status.RetryAt) < 59*time.Minute {
		t.Fatal("server cooldown shortened", err, calls)
	}
	canceled, stop := context.WithCancel(context.Background())
	stop()
	if err = sleepContext(canceled, time.Hour); !errors.Is(err, context.Canceled) {
		t.Fatal("wait ignores cancellation", err)
	}
}
