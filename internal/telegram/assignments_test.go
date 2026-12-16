package telegram

import (
	"context"
	"encoding/json"
	"g-sign/internal/app"
	"g-sign/internal/model"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOfferNotification(t *testing.T) {
	ctx := context.Background()
	a, err := app.New(ctx, app.Config{Demo: true, Owner: 42, BotToken: "test", AppURL: "https://example.test/app", DataDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	rel, err := a.Store.Invite(42, 99)
	if err != nil {
		t.Fatal(err)
	}
	if err = a.Store.ChangeRelationship(rel, 99, true); err != nil {
		t.Fatal(err)
	}
	b := New(a)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ID     int64           `json:"chat_id"`
			Text   string          `json:"text"`
			Markup json.RawMessage `json:"reply_markup"`
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || body.ID != 99 || !strings.Contains(body.Text, "назначил") || !strings.Contains(string(body.Markup), "section=coaching") || r.URL.Path != "/bottest/sendMessage" {
			t.Error("invalid notification", body)
		}
		w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()
	b.Base = server.URL
	add := func(sender int64) int64 {
		id, e := a.Store.AddAssignment(model.Assignment{SenderID: sender, RelationID: rel})
		if e != nil {
			t.Fatal(e)
		}
		return id
	}
	check := func(want bool) {
		t.Helper()
		if more, e := b.sendAssignmentNotice(ctx); e != nil || more != want {
			t.Fatal("queue", more, e)
		}
	}
	proposal := add(99)
	check(false)
	add(42)
	check(true)
	check(false)
	item, err := a.Store.Assignment(proposal)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = a.Store.EndorseProposal(item, 42); err != nil {
		t.Fatal(err)
	}
	check(true)
	id := add(42)
	if err = a.Store.DecideAssignment(id, "declined", 0); err != nil {
		t.Fatal(err)
	}
	check(false)
	add(42)
	if err = a.Store.ChangeRelationship(rel, 99, false); err != nil {
		t.Fatal(err)
	}
	check(false)
}
