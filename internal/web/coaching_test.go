package web

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"g-sign/internal/app"
	"g-sign/internal/model"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCoachingConsentIsolationAndIdempotentAcceptance(t *testing.T) {
	root, e := app.New(context.Background(), app.Config{Public: true, Owner: 42, BotToken: "test-bot", DataDir: t.TempDir(), Key: bytes.Repeat([]byte{7}, 32)})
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
	expect := func(uid int64, method, path, body string, code int) *httptest.ResponseRecorder {
		t.Helper()
		w := request(uid, method, path, body)
		if w.Code != code {
			t.Fatalf("%d %s %s: %d %s", uid, method, path, w.Code, w.Body.String())
		}
		return w
	}
	var athlete, coach struct {
		Profile model.Profile `json:"profile"`
	}
	json.Unmarshal(expect(99, "GET", "/api/profile", "", 200).Body.Bytes(), &athlete)
	json.Unmarshal(expect(42, "GET", "/api/profile", "", 200).Body.Bytes(), &coach)
	expect(42, "POST", "/api/coaching/invitations", fmt.Sprintf(`{"id":%q}`, athlete.Profile.PublicID), 403)
	expect(42, "PUT", "/api/profile/mode", `{"trainer":true}`, 200)
	var invite struct {
		ID int64 `json:"id"`
	}
	json.Unmarshal(expect(42, "POST", "/api/coaching/invitations", fmt.Sprintf(`{"id":%q}`, athlete.Profile.PublicID), 201).Body.Bytes(), &invite)
	prefix := fmt.Sprintf("/api/coaching/relationships/%d", invite.ID)
	expect(42, "GET", prefix+"/athlete", "", 404)
	expect(42, "PUT", fmt.Sprintf("/api/coaching/invitations/%d", invite.ID), `{"accept":true}`, 404)
	expect(99, "PUT", fmt.Sprintf("/api/coaching/invitations/%d", invite.ID), `{"accept":true}`, 200)
	expect(42, "PUT", prefix+"/notes", `{"body":"coach private"}`, 200)
	expect(99, "PUT", prefix+"/notes", `{"body":"athlete private"}`, 200)
	for _, tc := range []struct {
		id           int64
		own, foreign string
	}{{42, "coach private", "athlete private"}, {99, "athlete private", "coach private"}} {
		w := expect(tc.id, "GET", prefix+"/notes", "", 200)
		if !strings.Contains(w.Body.String(), tc.own) || strings.Contains(w.Body.String(), tc.foreign) {
			t.Fatal("private notes leaked")
		}
	}
	expect(100, "GET", prefix+"/athlete", "", 404)
	expect(100, "GET", prefix+"/notes", "", 404)
	plan := `{"plan":{"date":"2026-12-20","title":"Coach run","kind":"race","workout":{"sport":"running","steps":[{"kind":"active","duration":{"type":"distance","value":5000},"target":{"type":"open"}}]}}}`
	var offer struct {
		ID int64 `json:"id"`
	}
	json.Unmarshal(expect(42, "POST", prefix+"/assignments", plan, 201).Body.Bytes(), &offer)
	route := fmt.Sprintf("/api/coaching/assignments/%d", offer.ID)
	expect(100, "PUT", route, `{"accept":true}`, 404)
	expect(42, "PUT", route, `{"accept":true}`, 404)
	a, release, e := hub.Acquire(99)
	if e != nil {
		t.Fatal(e)
	}
	defer release()
	before, _ := a.Store.Plans()
	if len(before) != 0 {
		t.Fatal("coach assignment appeared before per-plan acceptance")
	}
	expect(99, "PUT", route, `{"accept":true}`, 200)
	expect(99, "PUT", route, `{"accept":true}`, 200)
	plans, e := a.Store.Plans()
	if e != nil || len(plans) != 1 || plans[0].Kind != "race" || plans[0].CoachID != coach.Profile.PublicID || plans[0].AssignmentID != offer.ID {
		t.Fatalf("accept import invalid: %+v %v", plans, e)
	}
	a.Store.Save(nil, []model.Activity{{ID: "100", Name: "athlete session", Date: "2026-12-15", Type: "running", Seconds: 1800}})
	expect(99, "PUT", "/api/activities/100/feedback", `{"comment":"Hard but good","effort":8}`, 200)
	feedback := expect(42, "GET", prefix+"/athlete", "", 200).Body.String()
	if !strings.Contains(feedback, "Hard but good") || strings.Contains(feedback, "private") {
		t.Fatal("feedback missing or private notes leaked")
	}

	expect(42, "PUT", prefix+"/access", `{}`, 403)
	expect(99, "PUT", prefix+"/access", `{"hide_routes":true,"hide_history":true,"hide_feedback":true,"hide_plans":true}`, 200)
	hidden := expect(42, "GET", prefix+"/athlete", "", 200).Body.String()
	for _, secret := range []string{"Hard but good", "athlete session", "Coach run"} {
		if strings.Contains(hidden, secret) {
			t.Fatal(hidden)
		}
	}
	expect(42, "GET", prefix+"/activities/100/detail", "", 403)
	expect(99, "PUT", prefix+"/access", `{}`, 200)
	// An athlete proposal still needs athlete approval after coach endorsement.
	proposal := `{"replaces_plan_id":1,"plan":{"date":"2026-12-20","title":"Shorter run","workout":{"sport":"running","steps":[{"kind":"active","duration":{"type":"distance","value":3000},"target":{"type":"open"}}]}}}`
	var proposed struct {
		ID int64 `json:"id"`
	}
	json.Unmarshal(expect(99, "POST", prefix+"/assignments", proposal, 201).Body.Bytes(), &proposed)
	proposalRoute := fmt.Sprintf("/api/coaching/assignments/%d", proposed.ID)
	expect(42, "PUT", proposalRoute, `{"accept":true}`, 200)
	expect(42, "PUT", proposalRoute, `{"accept":true}`, 200)
	unchanged, _ := a.Store.Plan(1)
	if unchanged.Title != "Coach run" {
		t.Fatal("endorsed proposal changed the plan before approval")
	}
	var inbox struct {
		Assignments []model.Assignment `json:"assignments"`
	}
	json.Unmarshal(expect(99, "GET", "/api/coaching", "", 200).Body.Bytes(), &inbox)
	pending := []model.Assignment{}
	for _, item := range inbox.Assignments {
		if item.Status == "pending" && item.Plan.Title == "Shorter run" {
			pending = append(pending, item)
		}
	}
	if len(pending) != 1 {
		t.Fatal("proposal endorsement duplicated", len(pending))
	}
	revisedRoute := fmt.Sprintf("/api/coaching/assignments/%d", pending[0].ID)
	expect(99, "PUT", revisedRoute, `{"accept":true}`, 200)
	expect(99, "PUT", revisedRoute, `{"accept":true}`, 200)
	revised, _ := a.Store.Plans()
	if len(revised) != 1 || revised[0].Title != "Shorter run" || revised[0].CoachID != coach.Profile.PublicID {
		t.Fatal("replacement import failed", revised)
	}
	// A late offer cannot reset completion or its Garmin activity link.
	if e = json.Unmarshal(expect(42, "POST", prefix+"/assignments", proposal, 201).Body.Bytes(), &proposed); e != nil {
		t.Fatal(e)
	}
	expect(99, "PUT", "/api/plans/1/completion", `{"completed":true,"activity_id":"100"}`, 200)
	expect(99, "PUT", fmt.Sprintf("/api/coaching/assignments/%d", proposed.ID), `{"accept":true}`, 409)
	current, err := a.Store.Plan(1)
	if err != nil || !current.Completed || current.CompletedActivityID != "100" {
		t.Fatal(current, err)
	}
	// A second trainer can coexist; ending one relation leaves the other intact.
	expect(100, "PUT", "/api/profile/mode", `{"trainer":true}`, 200)
	var second struct {
		ID int64 `json:"id"`
	}
	json.Unmarshal(expect(100, "POST", "/api/coaching/invitations", fmt.Sprintf(`{"id":%q}`, athlete.Profile.PublicID), 201).Body.Bytes(), &second)
	expect(99, "PUT", fmt.Sprintf("/api/coaching/invitations/%d", second.ID), `{"accept":true}`, 200)
	secondPath := fmt.Sprintf("/api/coaching/relationships/%d/athlete", second.ID)
	expect(100, "GET", secondPath, "", 200)
	expect(99, "PUT", fmt.Sprintf("/api/coaching/invitations/%d", invite.ID), `{"accept":false}`, 200)
	expect(42, "GET", prefix+"/athlete", "", 404)
	expect(42, "GET", prefix+"/activities/100/detail", "", 404)
	expect(42, "POST", prefix+"/assignments", plan, 404)
	expect(100, "GET", secondPath, "", 200)
	after, _ := a.Store.Plans()
	if len(after) != 1 {
		t.Fatal("revocation must retain athlete's accepted plans")
	}
}
func TestProfileAggregatesOnlyWalkingAndAllStoredHistory(t *testing.T) {
	a, e := app.New(context.Background(), app.Config{Demo: true, DataDir: t.TempDir()})
	if e != nil {
		t.Fatal(e)
	}
	defer a.Close()
	a.Store.ReplaceGarmin(nil)
	a.Store.Save([]model.Day{{Date: "2020-01-01", Steps: model.Ptr(1000)}, {Date: "2026-01-01", Steps: model.Ptr(20000)}, {Date: "2026-01-02"}}, []model.Activity{{ID: "1", Date: "2020-01-01", Type: "walking", Meters: 2000, Seconds: 1800}, {ID: "2", Date: "2026-01-01", Type: "cycling", Meters: 50000, Seconds: 7200}, {ID: "3", Date: "2026-01-01", Type: "running", Meters: 5000, Seconds: 2000}})
	r := httptest.NewRequest("GET", "http://localhost/api/profile?year=2026", nil)
	w := httptest.NewRecorder()
	Handler(a).ServeHTTP(w, r)
	var data struct {
		Steps      float64        `json:"steps"`
		Walking    float64        `json:"walking_meters"`
		Activities int            `json:"activities"`
		Days       []model.Day    `json:"days"`
		Longest    model.Activity `json:"longest"`
	}
	if e = json.Unmarshal(w.Body.Bytes(), &data); e != nil {
		t.Fatal(e)
	}
	if w.Code != 200 || data.Steps != 21000 || data.Walking != 2000 || data.Activities != 3 || len(data.Days) != 2 || data.Longest.ID != "2" {
		t.Fatalf("bad totals: %+v status %d", data, w.Code)
	}
}

func TestPlanWriteIsTenantLocal(t *testing.T) {
	a, b := &app.App{}, &app.App{}
	a.PlanMu.Lock()
	defer a.PlanMu.Unlock()
	for _, tc := range []struct {
		tenant *app.App
		code   int
	}{{a, 409}, {b, 204}} {
		w := httptest.NewRecorder()
		planWrite(tc.tenant, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })(w, httptest.NewRequest("PUT", "/", nil))
		if w.Code != tc.code {
			t.Fatal(w.Code)
		}
	}
}
