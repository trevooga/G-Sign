package web

import (
	"encoding/json"
	"errors"
	"g-sign/internal/garmin"
	"g-sign/internal/model"
	"strconv"
	"strings"

	"bytes"
	"context"
	"g-sign/internal/app"
	"net/http/httptest"
	"testing"
)

func TestAPIAccessAndPlanValidation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	a, e := app.New(ctx, app.Config{Demo: true, DataDir: t.TempDir()})
	if e != nil {
		t.Fatal(e)
	}
	defer a.Close()
	defer cancel()
	handler := Handler(a)
	test := func(method, path, body string, want int, headers map[string]string) {
		t.Helper()
		r := httptest.NewRequest(method, "http://localhost"+path, bytes.NewBufferString(body))
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: %d != %d %s", method, path, w.Code, want, w.Body.String())
		}
	}
	headers := map[string]string{"X-GSign-Request": "1", "Content-Type": "application/json"}
	test("GET", "/api/dashboard?days=7", "", 200, nil)
	test("GET", "/api/dashboard?days=999", "", 400, nil)
	test("POST", "/api/plans", `{"date":"2026-12-14","title":"Run","minutes":40,"notes":""}`, 201, headers)
	test("POST", "/api/plans", `{"date":"bad","title":"Run","minutes":40}`, 400, headers)
	test("POST", "/api/plans", `{"date":"2026-12-14","title":"Run","minutes":0}`, 400, headers)
	test("POST", "/api/plans", `{}`, 403, nil)
	test("POST", "/api/plans", `{} {}`, 400, headers)
	test("PUT", "/api/garmin-key", `{"key":"this-is-demo-secret"}`, 400, headers)
	test("DELETE", "/api/plans/1", "", 204, headers)
	r := httptest.NewRequest("GET", "http://attacker.example/api/dashboard?days=7", nil)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal("DNS rebinding allowed")
	}
	a.Config.Demo = false
	a.Config.Owner = 42
	a.Config.BotToken = "token"
	test("GET", "/api/dashboard?days=7", "", 401, nil)
}

func TestGarminConnectionErrorsAreSpecificAndSafe(t *testing.T) {
	tests := []struct {
		name     string
		err      error
		code     int
		fragment string
	}{
		{"busy", app.ErrSyncInProgress, 409, "Синхронизация"},
		{"invalid key", garmin.StatusError{Code: 401}, 422, "HTTP 401"},
		{"forbidden", garmin.StatusError{Code: 403}, 502, "HTTP 403"},
		{"rate limited", garmin.StatusError{Code: 429}, 503, "HTTP 429"},
		{"upstream failure", garmin.StatusError{Code: 503}, 502, "HTTP 503"},
		{"timeout", garmin.ErrTimeout, 504, "не дождался"},
		{"network", garmin.ErrConnection, 502, "соединение"},
		{"token format", garmin.ErrTokenResponse, 502, "формат"},
		{"storage", errors.New("private-api-key must not be logged"), 500, "хранилища"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			code, message := garminConnectionError(tc.err)
			if code != tc.code || !strings.Contains(message, tc.fragment) {
				t.Fatalf("unexpected result %d %s", code, message)
			}
			if strings.Contains(message, "private-api-key") {
				t.Fatal("credential leak")
			}
		})
	}
}

func TestStructuredPlanAndDetailsHTTP(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, e := app.New(ctx, app.Config{Demo: true, DataDir: t.TempDir()})
	if e != nil {
		t.Fatal(e)
	}
	defer a.Close()
	handler := Handler(a)
	request := func(method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "http://localhost"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-GSign-Request", "1")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	body := `{"date":"2026-12-15","title":"Intervals","minutes":0,"workout":{"sport":"running","steps":[{"kind":"active","duration":{"type":"distance","value":200},"target":{"type":"hr_zone","zone":2}}]}}`
	w := request("POST", "/api/plans", body)
	if w.Code != 201 {
		t.Fatal(w.Code, w.Body.String())
	}
	var plan model.Plan
	if e = json.Unmarshal(w.Body.Bytes(), &plan); e != nil {
		t.Fatal(e)
	}
	id := strconv.FormatInt(plan.ID, 10)
	w = request("GET", "/api/plans/"+id+"/fit", "")
	if w.Code != 200 || w.Header().Get("Content-Type") != "application/octet-stream" || len(w.Body.Bytes()) < 30 {
		t.Fatal("FIT export failed", w.Code)
	}
	w = request("GET", "/api/sleep/2026-12-13/detail", "")
	if w.Code != 200 {
		t.Fatal("sleep details failed", w.Code)
	}
	var d model.Detail
	json.Unmarshal(w.Body.Bytes(), &d)
	if d.Duration != 28800 || len(d.Series) == 0 {
		t.Fatal("night graph missing")
	}
	w = request("GET", "/api/activities?days=90", "")
	if w.Code != 200 {
		t.Fatal("history failed", w.Code)
	}
	a.Config.Demo = false
	a.Config.Owner = 42
	a.Config.BotToken = "test-token"
	for _, p := range []string{"/api/connect/status", "/api/connect/devices", "/api/activities?days=90", "/api/activities/123/detail", "/api/sleep/2026-12-13/detail", "/api/plans/" + id + "/fit"} {
		if got := request("GET", p, ""); got.Code != 401 {
			t.Fatal("new route bypasses authentication", p, got.Code)
		}
	}
	for _, path := range []string{"/api/connect/login", "/api/plans/1/send"} {
		if got := request("POST", path, `{}`); got.Code != 401 {
			t.Fatal("write route bypasses owner auth", path, got.Code)
		}
	}

}
