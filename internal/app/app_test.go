package app

import (
	"encoding/json"
	"errors"
	"g-sign/internal/model"

	"context"
	"fmt"
	"g-sign/internal/garmin"
	"g-sign/internal/security"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestBackfillAndRecentRefresh(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	a, e := New(ctx, Config{DataDir: t.TempDir(), Key: make([]byte, 32)})
	if e != nil {
		t.Fatal(e)
	}
	defer a.Close()
	defer cancel()
	heartCalls, sleepCalls := 0, 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/personalapitoken-service/personal-api/personal-api-key/token":
			fmt.Fprint(w, "test-jwt")
		case "/usersummary-service/v2/dailysummaries":
			fmt.Fprint(w, `{"data":[]}`)
		case "/sleep-service/sleep/dailySleepSummariesByDate":
			sleepCalls++
			from, _ := time.Parse(time.DateOnly, r.URL.Query().Get("startDate"))
			to, _ := time.Parse(time.DateOnly, r.URL.Query().Get("endDate"))
			if to.Sub(from) > 30*24*time.Hour {
				t.Error("sleep API range too large")
			}
			fmt.Fprint(w, `[]`)
		case "/wellness-service/wellness/dailyHeartRate":
			heartCalls++
			fmt.Fprint(w, `{"heartRateValues":[[0,65]]}`)
		case "/activitylist-service/activities/search/activities":
			fmt.Fprint(w, `[]`)
		default:
			fmt.Fprint(w, `{"hrvSummaries":[]}`)
		}
	}))
	defer server.Close()
	a.Garmin = garmin.New()
	a.Garmin.Base = server.URL
	a.Garmin.HTTP = server.Client()
	a.Garmin.Delay = 0
	key, _ := security.Seal(a.Config.Key, []byte("key"))
	if e = a.Store.ReplaceGarmin(key); e != nil {
		t.Fatal(e)
	}
	if e = a.sync(ctx); e != nil {
		t.Fatal(e)
	}
	if heartCalls != 90 || sleepCalls != 3 {
		t.Fatalf("history calls %d %d", heartCalls, sleepCalls)
	}
	if e = a.sync(ctx); e != nil {
		t.Fatal(e)
	}
	if heartCalls != 93 || sleepCalls != 4 {
		t.Fatalf("refresh calls %d %d", heartCalls, sleepCalls)
	}
	s, e := a.Status()
	if e != nil || s.LastSync == "" {
		t.Fatal("sync status missing")
	}
	days, _, e := a.Range(30)
	if e != nil || len(days) != 30 {
		t.Fatal("history unavailable", len(days), e)
	}
}
func TestProductionConfigurationFailsClosed(t *testing.T) {
	t.Setenv("G_SIGN_DATA_DIR", t.TempDir())
	t.Setenv("TELEGRAM_OWNER_ID", "")
	t.Setenv("TELEGRAM_BOT_TOKEN", "")
	t.Setenv("G_SIGN_ADDR", "")
	if _, e := ConfigFromEnv(false); e == nil {
		t.Fatal("missing owner accepted")
	}
	t.Setenv("TELEGRAM_OWNER_ID", "42")
	t.Setenv("TELEGRAM_BOT_TOKEN", "test-token")
	t.Setenv("G_SIGN_APP_URL", "http://example.test")
	if _, e := ConfigFromEnv(false); e == nil {
		t.Fatal("HTTP mini app accepted")
	}
	t.Setenv("G_SIGN_APP_URL", "https://example.test")
	t.Setenv("G_SIGN_ENCRYPTION_KEY", "")
	first, e := ConfigFromEnv(false)
	if e != nil {
		t.Fatal(e)
	}
	second, e := ConfigFromEnv(false)
	if e != nil || string(first.Key) != string(second.Key) {
		t.Fatal("encryption key not persisted")
	}
	t.Setenv("G_SIGN_ADDR", "0.0.0.0:8088")
	if _, e := ConfigFromEnv(true); e == nil {
		t.Fatal("demo exposed to network")
	}
}

func TestRejectedKeyPreservesPreviousConnection(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, e := New(ctx, Config{DataDir: t.TempDir(), Key: make([]byte, 32)})
	if e != nil {
		t.Fatal(e)
	}
	defer a.Close()
	old, _ := security.Seal(a.Config.Key, []byte("old-key"))
	if e = a.Store.ReplaceGarmin(old); e != nil {
		t.Fatal(e)
	}
	if e = a.Store.Save([]model.Day{{Date: "2026-12-13", Steps: model.Ptr(123)}}, nil); e != nil {
		t.Fatal(e)
	}
	accept := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Accept") != "*/*" {
			t.Error("token exchange differs from official client")
		}
		if !accept {
			w.WriteHeader(401)
			fmt.Fprint(w, r.Header.Get("Authorization"))
			return
		}
		fmt.Fprint(w, "test-token")
	}))
	defer server.Close()
	a.Garmin.Base = server.URL
	a.Garmin.HTTP = server.Client()
	a.Garmin.Delay = 0
	if e = a.SetKey(ctx, "new-private-key"); e == nil {
		t.Fatal("invalid key accepted")
	}
	stored, _ := a.Store.Get("garmin_key")
	if string(stored) != string(old) {
		t.Fatal("old connection lost after rejected replacement")
	}
	days, _ := a.Store.Days("2026-12-13", "2026-12-13")
	if len(days) != 1 {
		t.Fatal("history lost after rejected replacement")
	}
	a.busy = true
	if e = a.SetKey(ctx, "new-private-key"); !errors.Is(e, ErrSyncInProgress) {
		t.Fatal("busy state not identified")
	}
	a.busy = false
	accept = true
	if e = a.SetKey(ctx, "new-private-key"); e != nil {
		t.Fatal(e)
	}
	stored, _ = a.Store.Get("garmin_key")
	plain, e := security.Open(a.Config.Key, stored)
	if e != nil || string(plain) != "new-private-key" {
		t.Fatal("new key not encrypted correctly")
	}
}

func TestPersistedCooldownPreservesTypedErrorAndAvoidsRequests(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, e := New(ctx, Config{DataDir: t.TempDir(), Key: make([]byte, 32)})
	if e != nil {
		t.Fatal(e)
	}
	defer a.Close()
	cipher, _ := security.Seal(a.Config.Key, []byte("key"))
	if e = a.Store.ReplaceGarmin(cipher); e != nil {
		t.Fatal(e)
	}
	until := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	if e = a.Store.Put("garmin_retry_at", []byte(until.Format(time.RFC3339))); e != nil {
		t.Fatal(e)
	}
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls++; w.WriteHeader(500) }))
	defer server.Close()
	a.Garmin.Base = server.URL
	a.Garmin.Delay = 0
	waitCtx, stop := context.WithTimeout(ctx, 2*time.Second)
	defer stop()
	e = a.SyncAndWait(waitCtx)
	var rate garmin.StatusError
	if !errors.As(e, &rate) || rate.Code != 429 || !rate.RetryAt.Equal(until) || calls != 0 {
		t.Fatalf("cooldown lost: %v, calls=%d", e, calls)
	}
}

func TestCachedDetailsRemainReadableWhileSyncOwnsTransport(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, e := New(ctx, Config{DataDir: t.TempDir(), Key: make([]byte, 32)})
	if e != nil {
		t.Fatal(e)
	}
	defer a.Close()
	cached := model.Detail{Kind: "sleep", Start: 123, Duration: 300, FetchedAt: time.Now().Unix()}
	b, _ := json.Marshal(cached)
	a.Store.Put("sleep_detail:2026-12-13", b)
	a.busy = true
	a.apiMu.Lock()
	defer a.apiMu.Unlock()
	d, e := a.Detail(ctx, "sleep", "2026-12-13", false)
	if e != nil || d.Duration != 300 {
		t.Fatal("cache blocked by sync", e)
	}
	if _, e = a.Detail(ctx, "sleep", "2026-12-12", false); !errors.Is(e, ErrSyncInProgress) {
		t.Fatal("parallel Garmin access allowed", e)
	}
}

func TestOverviewIsTodayEvenWhenAnalyticsUsesMonth(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, e := New(ctx, Config{DataDir: t.TempDir(), Key: make([]byte, 32)})
	if e != nil {
		t.Fatal(e)
	}
	defer a.Close()
	now := time.Now().In(mustLocation("Europe/Moscow"))
	today, yesterday := model.Date(now), model.Date(now.AddDate(0, 0, -1))
	a.Store.Save([]model.Day{{Date: yesterday, Steps: model.Ptr(9900), SleepSeconds: model.Ptr(28000)}, {Date: today, Steps: model.Ptr(100), AverageHR: model.Ptr(70)}}, nil)
	future := model.Date(now.AddDate(0, 0, 2))
	a.Store.AddPlan(model.Plan{Date: future, Title: "Next", Minutes: 40})
	snapshot, e := a.Snapshot(30)
	if e != nil {
		t.Fatal(e)
	}
	d := snapshot["today"].(*model.Day)
	last := snapshot["last_sleep"].(*model.Day)
	plans := snapshot["upcoming_plans"].([]model.Plan)
	if *d.Steps != 100 || last.Date != yesterday || len(plans) != 1 || plans[0].Date != future {
		t.Fatal("overview mixed period or lost last sleep/next date")
	}
}
