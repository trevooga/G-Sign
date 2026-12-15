package web

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"g-sign/internal/app"
	"g-sign/internal/connect"
	"g-sign/internal/model"
	"g-sign/internal/security"
	"net/http/httptest"
	"strings"
	"testing"
)

type athleteDeliveryRunner struct {
	tokens  []string
	devices []connect.Device
	queued  []string
}

func (f *athleteDeliveryRunner) Run(_ context.Context, m map[string]any) (connect.Result, error) {
	f.tokens = append(f.tokens, m["tokens"].(string))
	switch m["action"] {
	case "devices":
		if f.devices != nil {
			return connect.Result{Devices: f.devices}, nil
		}
		return connect.Result{Devices: []connect.Device{{ID: "987", Name: "Athlete watch"}}}, nil
	case "publish":
		return connect.Result{WorkoutID: 111}, nil
	case "schedule":
		return connect.Result{ScheduleID: 222}, nil
	case "queue":
		f.queued = append(f.queued, m["device_id"].(string))
		return connect.Result{Queued: true}, nil
	}
	return connect.Result{}, fmt.Errorf("unexpected bridge action")
}
func TestCoachOfferIsValidatedAndDeliveredOnlyThroughAthleteSession(t *testing.T) {
	root, e := app.New(context.Background(), app.Config{Public: true, Owner: 42, BotToken: "test-bot", DataDir: t.TempDir(), Key: bytes.Repeat([]byte{9}, 32)})
	if e != nil {
		t.Fatal(e)
	}
	defer root.Close()
	fake := &athleteDeliveryRunner{}
	root.Connect = fake
	hub, e := app.NewHub(root)
	if e != nil {
		t.Fatal(e)
	}
	defer hub.Close()
	handler := PublicHandler(hub)
	request := func(uid int64, method, path, body, mime string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://example.test"+path, strings.NewReader(body))
		r.Header.Set("X-Telegram-Init-Data", userAuth(uid, "test-bot"))
		r.Header.Set("X-GSign-Request", "1")
		if mime == "" {
			mime = "application/json"
		}
		r.Header.Set("Content-Type", mime)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	expect := func(uid int64, method, path, body string, code int) *httptest.ResponseRecorder {
		t.Helper()
		w := request(uid, method, path, body, "")
		if w.Code != code {
			t.Fatalf("%d %s %s: %d %s", uid, method, path, w.Code, w.Body.String())
		}
		return w
	}
	var athlete struct {
		Profile model.Profile `json:"profile"`
	}
	json.Unmarshal(expect(99, "GET", "/api/profile", "", 200).Body.Bytes(), &athlete)
	expect(42, "PUT", "/api/profile/mode", `{"trainer":true}`, 200)
	var rel struct {
		ID int64 `json:"id"`
	}
	json.Unmarshal(expect(42, "POST", "/api/coaching/invitations", fmt.Sprintf(`{"id":%q}`, athlete.Profile.PublicID), 201).Body.Bytes(), &rel)
	expect(99, "PUT", fmt.Sprintf("/api/coaching/invitations/%d", rel.ID), `{"accept":true}`, 200)
	path := fmt.Sprintf("/api/coaching/relationships/%d/assignments", rel.ID)
	// No arbitrary file, executable command or nested unknown JSON reaches storage.
	if w := request(42, "POST", path, "MZ executable bytes", "application/octet-stream"); w.Code != 415 {
		t.Fatal("raw file accepted", w.Code)
	}
	expect(42, "POST", path, `{"file":"payload.exe","plan":{}}`, 400)
	expect(42, "POST", path, `{"plan":{"date":"2026-12-20","title":"invalid","workout":{"sport":"running","steps":[{"kind":"exec","duration":{"type":"time","value":300},"target":{"type":"open"}}]}}}`, 400)
	expect(42, "POST", path, `{"plan":{"date":"2026-12-20","title":"invalid","workout":{"sport":"running","steps":[{"kind":"active","duration":{"type":"time","value":300},"target":{"type":"open"},"script":"execute()"}]}}}`, 400)
	var offer struct {
		ID int64 `json:"id"`
	}
	json.Unmarshal(expect(42, "POST", path, `{"plan":{"date":"2026-12-20","title":"Safe run","workout":{"sport":"running","steps":[{"kind":"active","duration":{"type":"time","value":300},"target":{"type":"open"}}]}}}`, 201).Body.Bytes(), &offer)
	route := fmt.Sprintf("/api/coaching/assignments/%d", offer.ID)
	expect(42, "PUT", route, `{"accept":true}`, 404)
	a, release, e := hub.Acquire(99)
	if e != nil {
		t.Fatal(e)
	}
	defer release()
	for _, tc := range []struct {
		a     *app.App
		token string
	}{{root, "coach-private"}, {a, "athlete-private"}} {
		raw, _ := json.Marshal(map[string]string{"tokens": tc.token, "account": tc.token})
		sealed, _ := security.Seal(tc.a.Config.Key, raw)
		tc.a.Store.Put("connect_session", sealed)
	}
	expect(42, "POST", "/api/plans/1/send", `{"device_id":"987"}`, 400)
	if len(fake.tokens) != 0 {
		t.Fatal("coach request reached athlete session")
	}
	var accepted struct {
		PlanID int64 `json:"plan_id"`
	}
	json.Unmarshal(expect(99, "PUT", route, `{"accept":true}`, 200).Body.Bytes(), &accepted)
	sent := expect(99, "POST", fmt.Sprintf("/api/plans/%d/send", accepted.PlanID), `{"device_id":"987"}`, 200)
	if !strings.Contains(sent.Body.String(), `"queued":true`) {
		t.Fatal("device queue not confirmed", sent.Body.String())
	}
	if len(fake.tokens) != 4 {
		t.Fatal("incomplete send pipeline", len(fake.tokens))
	}
	for _, token := range fake.tokens {
		if token != "athlete-private" {
			t.Fatal("wrong account session")
		}
	}
	for _, uid := range []int64{42, 99} {
		out := expect(uid, "GET", "/api/coaching", "", 200).Body.String()
		if strings.Contains(out, "private") {
			t.Fatal("credential leaked into coaching response")
		}
	}
}

func TestCoachSendsWithoutAcceptanceAndSeesClientChanges(t *testing.T) {
	root, e := app.New(context.Background(), app.Config{Public: true, Owner: 42, BotToken: "test-bot", DataDir: t.TempDir(), Key: bytes.Repeat([]byte{9}, 32)})
	if e != nil {
		t.Fatal(e)
	}
	defer root.Close()
	fake := &athleteDeliveryRunner{devices: []connect.Device{{ID: "987", Name: "Old watch"}, {ID: "654", Name: "Last watch"}}}
	root.Connect = fake
	hub, e := app.NewHub(root)
	if e != nil {
		t.Fatal(e)
	}
	defer hub.Close()
	handler := PublicHandler(hub)
	request := func(uid int64, method, path, body string, code int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "https://example.test"+path, strings.NewReader(body))
		r.Header.Set("X-Telegram-Init-Data", userAuth(uid, "test-bot"))
		r.Header.Set("X-GSign-Request", "1")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != code {
			t.Fatalf("%d %s %s => %d %s", uid, method, path, w.Code, w.Body.String())
		}
		return w
	}
	a, release, e := hub.Acquire(99)
	if e != nil {
		t.Fatal(e)
	}
	defer release()
	root.Store.EnsureProfile(42)
	root.Store.EnsureProfile(99)
	root.Store.SetTrainer(42, true)
	rid, _ := root.Store.Invite(42, 99)
	root.Store.ChangeRelationship(rid, 99, true)
	raw, _ := json.Marshal(map[string]string{"tokens": "athlete-private", "account": "athlete-A"})
	sealed, _ := security.Seal(a.Config.Key, raw)
	a.Store.Put("connect_session", sealed)
	personal := model.Plan{Date: "2026-12-20", Title: "Personal", Workout: &model.Workout{Sport: "running", Steps: []model.WorkoutStep{{Kind: "active", Duration: model.Criterion{Type: "time", Value: 300}, Target: model.Target{Type: "open"}}}}}
	personalID, _ := a.Store.AddPlan(personal)
	request(99, "POST", fmt.Sprintf("/api/plans/%d/send", personalID), `{"device_id":"654"}`, 200)
	var offer struct {
		ID int64 `json:"id"`
	}
	json.Unmarshal(request(42, "POST", fmt.Sprintf("/api/coaching/relationships/%d/assignments", rid), `{"plan":{"date":"2026-12-20","title":"Coach original","workout":{"sport":"running","steps":[{"kind":"active","duration":{"type":"time","value":300},"target":{"type":"open"}}]}}}`, 201).Body.Bytes(), &offer)
	var assignment model.Assignment
	read := func() model.Assignment {
		t.Helper()
		var inbox struct {
			Items []model.Assignment `json:"assignments"`
		}
		json.Unmarshal(request(42, "GET", "/api/coaching", "", 200).Body.Bytes(), &inbox)
		for _, v := range inbox.Items {
			if v.ID == offer.ID {
				return v
			}
		}
		t.Fatal("assignment missing")
		return model.Assignment{}
	}
	assignment = read()
	if assignment.Status != "assigned" || assignment.PlanID == 0 {
		t.Fatal("athlete acceptance still required", assignment)
	}
	send := fmt.Sprintf("/api/coaching/assignments/%d/send", offer.ID)
	request(99, "POST", send, `{}`, 404)
	request(77, "POST", send, `{}`, 404)
	request(42, "POST", send, `{}`, 200)
	if fake.queued[len(fake.queued)-1] != "654" {
		t.Fatal("did not select last watch", fake.queued)
	}
	assignment = read()
	if assignment.Delivery.QueuedAt == "" {
		t.Fatal("missing queue timestamp")
	}
	p, _ := a.Store.Plan(assignment.PlanID)
	p.Title = "Athlete edit"
	body, _ := json.Marshal(p)
	calls := len(fake.tokens)
	request(99, "PUT", fmt.Sprintf("/api/plans/%d", p.ID), string(body), 200)
	changed := read()
	if changed.ClientState != "modified" || changed.ClientChange != "modified" || changed.ClientChangedAt == "" {
		t.Fatal("edit not marked", changed)
	}
	read()
	if len(fake.tokens) != calls {
		t.Fatal("edit/read resent automatically")
	}
	request(42, "POST", send, `{}`, 409)
	if len(fake.tokens) != calls {
		t.Fatal("unconfirmed overwrite reached Garmin")
	}
	request(42, "POST", send, `{"restore":true}`, 200)
	p, _ = a.Store.Plan(assignment.PlanID)
	if p.Title != "Coach original" {
		t.Fatal("manual resend did not restore original")
	}
	restored := read()
	if restored.ClientState != "original" || restored.ClientChange != "modified" {
		t.Fatal("change history lost", restored)
	}
	calls = len(fake.tokens)
	request(99, "DELETE", fmt.Sprintf("/api/plans/%d", p.ID), "", 204)
	deleted := read()
	if deleted.ClientState != "deleted" || deleted.ClientChange != "deleted" {
		t.Fatal("deletion not marked", deleted)
	}
	if len(fake.tokens) != calls {
		t.Fatal("deletion triggered automatic send")
	}
	request(42, "POST", send, `{}`, 409)
	request(42, "POST", send, `{"restore":true}`, 200)
	recreated := read()
	if recreated.PlanID == p.ID || recreated.ClientState != "original" || recreated.ClientChange != "deleted" {
		t.Fatal("deleted assignment was not recreated safely", recreated)
	}
	for _, token := range fake.tokens {
		if token != "athlete-private" {
			t.Fatal("coach was given athlete session")
		}
	}
	calls = len(fake.tokens)
	request(99, "PUT", fmt.Sprintf("/api/coaching/invitations/%d", rid), `{"accept":false}`, 200)
	request(42, "POST", send, `{}`, 404)
	if len(fake.tokens) != calls {
		t.Fatal("revoked trainer reached Garmin")
	}
}
