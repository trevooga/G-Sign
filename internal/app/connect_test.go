package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"g-sign/internal/connect"
	"g-sign/internal/model"
	"strings"
	"testing"
)

type bridgeFunc func(context.Context, map[string]any) (connect.Result, error)

func (f bridgeFunc) Run(c context.Context, m map[string]any) (connect.Result, error) { return f(c, m) }
func connectApp(t *testing.T) *App {
	t.Helper()
	a, e := New(context.Background(), Config{DataDir: t.TempDir(), Key: bytes.Repeat([]byte{7}, 32)})
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { a.Close() })
	return a
}
func TestConnectSessionMFAAndEncryption(t *testing.T) {
	a := connectApp(t)
	a.Connect = bridgeFunc(func(_ context.Context, m map[string]any) (connect.Result, error) {
		if m["action"] == "login" {
			if m["password"] != "test-password" {
				t.Fatal("missing password")
			}
			return connect.Result{MFA: json.RawMessage(`{"cookies":"private-cookie"}`)}, nil
		}
		return connect.Result{Tokens: "private-session", Account: "account-A"}, nil
	})
	s, e := a.LoginConnect(context.Background(), "owner@example.test", "test-password", "")
	if e != nil || !s.Pending || s.Connected {
		t.Fatal(s, e)
	}
	raw, _ := a.Store.Get("connect_session")
	if bytes.Contains(raw, []byte("private-cookie")) || bytes.Contains(raw, []byte("test-password")) {
		t.Fatal("plaintext persisted")
	}
	s, e = a.LoginConnect(context.Background(), "", "", "123456")
	if e != nil || s.Pending || !s.Connected {
		t.Fatal(s, e)
	}
	raw, _ = a.Store.Get("connect_session")
	if bytes.Contains(raw, []byte("private-session")) {
		t.Fatal("session unencrypted")
	}
	public, _ := json.Marshal(s)
	if strings.Contains(string(public), "private") {
		t.Fatal("secret in status")
	}
	if e = a.DisconnectConnect(); e != nil || a.ConnectStatus().Connected {
		t.Fatal("disconnect failed")
	}
}
func TestDeliveryResumesPartialFailureAndIsAccountScoped(t *testing.T) {
	a := connectApp(t)
	a.saveConnect(connectSession{Tokens: "old-token", Account: "A"})
	p := model.Plan{Date: "2026-12-15", Title: "Run", Workout: &model.Workout{Sport: "running", Steps: []model.WorkoutStep{{Kind: "active", Duration: model.Criterion{Type: "time", Value: 600}}}}}
	id, _ := a.Store.AddPlan(p)
	published, scheduled, queued := 0, 0, 0
	failQueue := true
	a.Connect = bridgeFunc(func(_ context.Context, m map[string]any) (connect.Result, error) {
		switch m["action"] {
		case "devices":
			return connect.Result{Devices: []connect.Device{{ID: "42"}}}, nil
		case "publish":
			published++
			return connect.Result{WorkoutID: int64(100 + published), Tokens: "refreshed-token"}, nil
		case "schedule":
			scheduled++
			if m["tokens"] != "refreshed-token" {
				t.Fatal("refreshed session lost")
			}
			return connect.Result{ScheduleID: 12}, nil
		case "queue":
			queued++
			if failQueue {
				return connect.Result{}, errors.New("temporary failure")
			}
			return connect.Result{Queued: true}, nil
		}
		t.Fatal("unexpected action")
		return connect.Result{}, nil
	})
	if _, e := a.DeliverPlan(context.Background(), id, "42"); e == nil {
		t.Fatal("queue failure hidden")
	}
	p.ID = id
	checkState := func(want string) {
		t.Helper()
		published, states, e := a.PublicationStates([]model.Plan{p})
		if e != nil || !published["1"] || states["1"] != want {
			t.Fatal(published, states, e)
		}
	}
	checkState("scheduled")
	failQueue = false
	d, e := a.DeliverPlan(context.Background(), id, "42")
	if e != nil || !d.Queued || published != 1 || scheduled != 1 || queued != 2 {
		t.Fatal(d, e, published, scheduled, queued)
	}
	checkState("queued")
	p.Date = "2026-12-16"
	checkState("outdated")
	a.Store.UpdatePlan(p)
	if _, e = a.DeliverPlan(context.Background(), id, "42"); e != nil || published != 1 || scheduled != 2 {
		t.Fatal("date edit reuploaded workout", e)
	}
	a.saveConnect(connectSession{Tokens: "new-account-token", Account: "B"})
	if _, e = a.DeliverPlan(context.Background(), id, "42"); e != nil || published != 2 {
		t.Fatal("another account reused remote id", e)
	}
	if _, e = a.DeliverPlan(context.Background(), id, "99"); e == nil || published != 2 {
		t.Fatal("unknown device mutated Garmin")
	}
}

func TestGarminDeleteKeepsLocalPlanAndChecksAccount(t *testing.T) {
	a := connectApp(t)
	a.saveConnect(connectSession{Tokens: "session-A", Account: "A"})
	id, _ := a.Store.AddPlan(model.Plan{Date: "2026-12-20", Title: "Keep locally", Minutes: 20})
	d := Delivery{Marker: "owned-marker", WorkoutID: 123, ScheduleID: 456}
	data, _ := json.Marshal(d)
	a.Store.Put(deliveryKey("A", id), data)
	calls := 0
	reject := true
	a.Connect = bridgeFunc(func(_ context.Context, m map[string]any) (connect.Result, error) {
		calls++
		if m["action"] != "delete" || m["marker"] != "owned-marker" || m["tokens"] != "session-A" {
			t.Fatal("wrong deletion scope")
		}
		if reject {
			return connect.Result{Error: "ownership"}, nil
		}
		return connect.Result{Deleted: true}, nil
	})
	if e := a.DeleteGarminPlan(context.Background(), id); e == nil {
		t.Fatal("ownership rejection ignored")
	}
	if b, _ := a.Store.Get(deliveryKey("A", id)); len(b) == 0 {
		t.Fatal("failed deletion lost recovery state")
	}
	reject = false
	if e := a.DeleteGarminPlan(context.Background(), id); e != nil {
		t.Fatal(e)
	}
	if _, e := a.Store.Plan(id); e != nil {
		t.Fatal("remote deletion removed local plan")
	}
	if b, _ := a.Store.Get(deliveryKey("A", id)); len(b) != 0 {
		t.Fatal("remote checkpoint not cleared")
	}
	a.saveConnect(connectSession{Tokens: "session-B", Account: "B"})
	if e := a.DeleteGarminPlan(context.Background(), id); e == nil || calls != 2 {
		t.Fatal("other account used owner's mapping")
	}
}

func TestOrphanPublicationRemainsDeletableAndAccountBound(t *testing.T) {
	a := connectApp(t)
	a.saveConnect(connectSession{Tokens: "session-A", Account: "A"})
	id, _ := a.Store.AddPlan(model.Plan{Date: "2026-12-20", Title: "Published", Minutes: 20})
	d := Delivery{Marker: "owned", Title: "Published", WorkoutID: 123, ScheduleID: 456}
	data, _ := json.Marshal(d)
	ref := deliveryKey("A", id)
	a.Store.Put(ref, data)
	a.Store.DeletePlan(id)
	rows, e := a.Publications()
	if e != nil || len(rows) != 1 || rows[0].Local || rows[0].Ref != ref {
		t.Fatal("orphan publication disappeared", e)
	}
	called := false
	a.Connect = bridgeFunc(func(_ context.Context, m map[string]any) (connect.Result, error) {
		called = true
		if m["action"] != "delete" || m["marker"] != "owned" {
			t.Fatal("wrong scope")
		}
		return connect.Result{Deleted: true}, nil
	})
	if e = a.DeletePublication(context.Background(), deliveryKey("B", id)); e == nil || called {
		t.Fatal("foreign account reference accepted")
	}
	if e = a.DeletePublication(context.Background(), ref); e != nil || !called {
		t.Fatal(e)
	}
	rows, e = a.Publications()
	if e != nil || len(rows) != 0 {
		t.Fatal("deleted reference remained", e)
	}
}

func TestLastWatchIsAccountScopedAndNeverGuessedFromMultipleDevices(t *testing.T) {
	a := connectApp(t)
	a.saveConnect(connectSession{Tokens: "A", Account: "A"})
	p := model.Plan{Date: "2026-12-20", Title: "Test", Workout: &model.Workout{Sport: "running", Steps: []model.WorkoutStep{{Kind: "active", Duration: model.Criterion{Type: "time", Value: 300}, Target: model.Target{Type: "open"}}}}}
	id, _ := a.Store.AddPlan(p)
	queued := []string{}
	devices := []connect.Device{{ID: "1"}, {ID: "2"}}
	a.Connect = bridgeFunc(func(_ context.Context, m map[string]any) (connect.Result, error) {
		switch m["action"] {
		case "devices":
			return connect.Result{Devices: devices}, nil
		case "publish":
			return connect.Result{WorkoutID: 111}, nil
		case "schedule":
			return connect.Result{ScheduleID: 222}, nil
		case "queue":
			queued = append(queued, m["device_id"].(string))
			return connect.Result{Queued: true}, nil
		}
		return connect.Result{}, errors.New("unexpected action")
	})
	if _, e := a.DeliverPlan(context.Background(), id, ""); e == nil {
		t.Fatal("guessed a watch with no history")
	}
	if len(queued) != 0 {
		t.Fatal("unexpected queue")
	}
	if _, e := a.DeliverPlan(context.Background(), id, "2"); e != nil {
		t.Fatal(e)
	}
	if _, e := a.DeliverPlan(context.Background(), id, ""); e != nil {
		t.Fatal(e)
	}
	if len(queued) != 2 || queued[1] != "2" {
		t.Fatal("last device not reused", queued)
	}
	a.Store.Delete(lastDeviceKey("A"))
	if _, e := a.DeliverPlan(context.Background(), id, ""); e != nil {
		t.Fatal("legacy last watch recovery failed", e)
	}
	a.saveConnect(connectSession{Tokens: "B", Account: "B"})
	if _, e := a.DeliverPlan(context.Background(), id, ""); e == nil {
		t.Fatal("last watch leaked across Garmin accounts")
	}
	a.saveConnect(connectSession{Tokens: "A", Account: "A"})
	devices = []connect.Device{{ID: "1"}}
	if _, e := a.DeliverPlan(context.Background(), id, ""); e == nil {
		t.Fatal("removed watch silently replaced")
	}
	a.saveConnect(connectSession{Tokens: "B", Account: "B"})
	if _, e := a.DeliverPlan(context.Background(), id, ""); e != nil {
		t.Fatal("sole device fallback failed", e)
	}
}

func TestUnconfirmedPublication(t *testing.T) {
	a := connectApp(t)
	if e := a.saveConnect(connectSession{Tokens: "fake", Account: "A"}); e != nil {
		t.Fatal(e)
	}
	if e := a.Store.Put(deliveryKey("A", 1), []byte(`{"marker":"ref"}`)); e != nil {
		t.Fatal(e)
	}
	published, states, e := a.PublicationStates([]model.Plan{{ID: 1}})
	if e != nil || published["1"] || states["1"] != "unknown" {
		t.Fatal(published, states, e)
	}
}

func TestVerifyPublicationIsAccountScopedAndReadOnly(t *testing.T) {
	a := connectApp(t)
	if e := a.saveConnect(connectSession{Tokens: "saved", Account: "A"}); e != nil {
		t.Fatal(e)
	}
	ref := deliveryKey("A", 1)
	if e := a.Store.Put(ref, []byte(`{"marker":"ref"}`)); e != nil {
		t.Fatal(e)
	}
	seen := 0
	a.Connect = bridgeFunc(func(_ context.Context, m map[string]any) (connect.Result, error) {
		if m["action"] != "verify" || m["marker"] != "ref" {
			t.Fatal(m)
		}
		seen++
		if seen == 1 {
			return connect.Result{WorkoutID: 42}, nil
		}
		return connect.Result{}, nil
	})
	if e := a.VerifyPublication(context.Background(), deliveryKey("B", 1)); e == nil || seen != 0 {
		t.Fatal(e)
	}
	if e := a.VerifyPublication(context.Background(), ref); e != nil {
		t.Fatal(e)
	}
	plans := []model.Plan{{ID: 1}}
	_, states, e := a.PublicationStates(plans)
	if e != nil || states["1"] != "published" {
		t.Fatal(states, e)
	}
	if e := a.VerifyPublication(context.Background(), ref); e != ErrNotConfirmed {
		t.Fatal(e)
	}
	pub, states, e := a.PublicationStates(plans)
	if e != nil || pub["1"] || states["1"] != "unknown" {
		t.Fatal(states, e)
	}
}
