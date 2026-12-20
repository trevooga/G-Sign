package web

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"g-sign/internal/app"
	"g-sign/internal/model"
	"g-sign/internal/security"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"
)

func userAuth(id int64, token string) string {
	return signedWebUser(fmt.Sprintf(`{"id":%d}`, id), token)
}
func signedWebUser(user, token string) string {
	v := url.Values{"auth_date": {strconv.FormatInt(time.Now().Unix(), 10)}, "user": {user}}
	check := "auth_date=" + v.Get("auth_date") + "\nuser=" + v.Get("user")
	secret := hmac.New(sha256.New, []byte("WebAppData"))
	secret.Write([]byte(token))
	h := hmac.New(sha256.New, secret.Sum(nil))
	h.Write([]byte(check))
	v.Set("hash", hex.EncodeToString(h.Sum(nil)))
	return v.Encode()
}
func TestPublicUsersCannotReadOrMutateEachOther(t *testing.T) {
	root, e := app.New(context.Background(), app.Config{Public: true, Owner: 42, BotToken: "test-bot", DataDir: t.TempDir(), Key: bytes.Repeat([]byte{9}, 32)})
	if e != nil {
		t.Fatal(e)
	}
	defer root.Close()
	hub, e := app.NewHub(root)
	if e != nil {
		t.Fatal(e)
	}
	defer hub.Close()
	handler := PublicHandler(hub)
	request := func(uid int64, method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://example.test"+path, strings.NewReader(body))
		r.Header.Set("X-Telegram-Init-Data", userAuth(uid, "test-bot"))
		r.Header.Set("X-GSign-Request", "1")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	owner := request(42, "POST", "/api/plans", `{"date":"2026-12-20","title":"owner-only","minutes":30}`)
	other := request(99, "POST", "/api/plans", `{"date":"2026-12-20","title":"other-only","minutes":60}`)
	if owner.Code != 201 || other.Code != 201 {
		t.Fatal(owner.Code, other.Code)
	}
	for _, tc := range []struct {
		id           int64
		own, foreign string
	}{{42, "owner-only", "other-only"}, {99, "other-only", "owner-only"}} {
		w := request(tc.id, "GET", "/api/dashboard?days=1&user_id=42", "")
		if w.Code != 200 || !strings.Contains(w.Body.String(), tc.own) || strings.Contains(w.Body.String(), tc.foreign) {
			t.Fatal("tenant dashboard isolation failed", tc.id, w.Code)
		}
	}
	root.Store.AddPlan(model.Plan{Date: "2026-12-20", Title: "private-second", Minutes: 20})
	if w := request(99, "GET", "/api/plans/2/fit", ""); w.Code != 404 {
		t.Fatal("foreign plan visible", w.Code)
	}
	if w := request(99, "PUT", "/api/plans/2", `{"date":"2026-12-20","title":"hacked","minutes":60}`); w.Code != 404 {
		t.Fatal("foreign plan update", w.Code)
	}
	root.Store.Save(nil, []model.Activity{{ID: "100", Date: time.Now().Format(time.DateOnly), Meters: 11100, Seconds: 3330, Type: "running"}})
	user, release, e := hub.Acquire(99)
	if e != nil {
		t.Fatal(e)
	}
	defer release()
	user.Store.Save(nil, []model.Activity{{ID: "100", Date: time.Now().Format(time.DateOnly), Meters: 22200, Seconds: 3330, Type: "running"}})
	w := request(99, "GET", "/api/activities?days=90", "")
	var rows []model.Activity
	if json.Unmarshal(w.Body.Bytes(), &rows) != nil || len(rows) != 1 || rows[0].Meters != 22200 {
		t.Fatal("activity isolation failed")
	}
	body := fmt.Sprintf(`{"date":%q,"title":"Forecast","workout":{"sport":"running","steps":[{"kind":"active","duration":{"type":"distance","value":1000},"target":{"type":"open"}}]}}`, time.Now().Add(48*time.Hour).Format(time.DateOnly))
	first := request(42, "POST", "/api/plans/forecast", body)
	second := request(99, "POST", "/api/plans/forecast", body)
	var fa, fb struct {
		Available bool    `json:"available"`
		Min       float64 `json:"min_seconds"`
	}
	json.Unmarshal(first.Body.Bytes(), &fa)
	json.Unmarshal(second.Body.Bytes(), &fb)
	if first.Code != 200 || second.Code != 200 || !fa.Available || !fb.Available || fa.Min == fb.Min {
		t.Fatal("forecast history was shared across users", first.Code, second.Code)
	}

	sealed, _ := security.Seal(root.Config.Key, []byte("owner-private-key"))
	if _, e = security.Open(user.Config.Key, sealed); e == nil {
		t.Fatal("encryption keys are not separated")
	}
	r := httptest.NewRequest("GET", "https://example.test/api/dashboard?days=1", nil)
	r.Header.Set("X-Telegram-Init-Data", userAuth(42, "wrong-token"))
	out := httptest.NewRecorder()
	handler.ServeHTTP(out, r)
	if out.Code != 401 {
		t.Fatal("forged auth accepted")
	}
	for _, path := range []string{"/api/connect/status", "/api/connect/devices", "/api/plans/forecast", "/api/plans/1/garmin"} {
		r = httptest.NewRequest(http.MethodGet, "https://example.test"+path, nil)
		out = httptest.NewRecorder()
		handler.ServeHTTP(out, r)
		if out.Code != 401 {
			t.Fatal("unauthenticated route", path, out.Code)
		}
	}
}

func TestTelegramAvatarFromVerifiedProfile(t *testing.T) {
	a, err := app.New(context.Background(), app.Config{Public: true, Owner: 42, BotToken: "test-bot", DataDir: t.TempDir(), Key: bytes.Repeat([]byte{2}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	hub, err := app.NewHub(a)
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	h := PublicHandler(hub)
	for _, tc := range []struct{ photo, want string }{
		{"https://t.me/i/userpic/320/test.jpg", "https://t.me/i/userpic/320/test.jpg"},
		{"https://example.test/test.jpg", ""},
		{"", ""},
	} {
		r := httptest.NewRequest("GET", "https://example.test/api/profile", nil)
		r.Header.Set("X-Telegram-Init-Data", signedWebUser(fmt.Sprintf(`{"id":42,"photo_url":%q}`, tc.photo), "test-bot"))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		profile, e := a.Store.Profile(42)
		if w.Code != 200 || e != nil || profile.Avatar != tc.want {
			t.Fatalf("avatar %q: %d %v %q", tc.photo, w.Code, e, profile.Avatar)
		}
	}
}

func TestConcurrentPublicDashboards(t *testing.T) {
	root, e := app.New(context.Background(), app.Config{Public: true, Owner: 42, BotToken: "local-load", DataDir: t.TempDir(), Key: bytes.Repeat([]byte{9}, 32)})
	if e != nil {
		t.Fatal(e)
	}
	defer root.Close()
	hub, e := app.NewHub(root)
	if e != nil {
		t.Fatal(e)
	}
	defer hub.Close()
	handler := PublicHandler(hub)
	const count = 50
	start := make(chan struct{})
	results := make(chan int, count)
	for n := 0; n < count; n++ {
		go func(uid int64) {
			r := httptest.NewRequest("GET", "https://example.test/api/dashboard?days=30", nil)
			r.Header.Set("X-Telegram-Init-Data", userAuth(uid, "local-load"))
			w := httptest.NewRecorder()
			<-start
			handler.ServeHTTP(w, r)
			results <- w.Code
		}(int64(n + 100))
	}
	close(start)
	codes := map[int]int{}
	for i := 0; i < count; i++ {
		codes[<-results]++
	}
	if codes[200] != count {
		t.Fatal(codes)
	}
}
