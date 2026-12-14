package telegram

import (
	"bytes"
	"context"
	"encoding/json"
	"g-sign/internal/app"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestPublicBotRepliesOnlyToRequestingPrivateUser(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	root, e := app.New(ctx, app.Config{Public: true, Owner: 42, BotToken: "test-token", DataDir: t.TempDir(), Key: bytes.Repeat([]byte{1}, 32)})
	if e != nil {
		t.Fatal(e)
	}
	defer root.Close()
	hub, e := app.NewHub(root)
	if e != nil {
		t.Fatal(e)
	}
	defer hub.Close()
	var polls atomic.Int32
	recipient := make(chan int64, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "getUpdates"):
			if polls.Add(1) == 1 {
				w.Write([]byte(`{"ok":true,"result":[{"update_id":1,"message":{"text":"/start","from":{"id":99},"chat":{"id":99,"type":"private"}}}]}`))
			} else {
				cancel()
				w.Write([]byte(`{"ok":true,"result":[]}`))
			}
		case strings.HasSuffix(r.URL.Path, "sendMessage"):
			var p struct {
				ChatID int64 `json:"chat_id"`
			}
			json.NewDecoder(r.Body).Decode(&p)
			recipient <- p.ChatID
			w.Write([]byte(`{"ok":true,"result":{}}`))
		default:
			w.Write([]byte(`{"ok":true,"result":true}`))
		}
	}))
	defer server.Close()
	b := New(root)
	b.Hub = hub
	b.Base = server.URL
	b.HTTP = server.Client()
	b.Poll(ctx)
	select {
	case id := <-recipient:
		if id != 99 {
			t.Fatal("response sent to wrong user", id)
		}
	default:
		t.Fatal("public /start ignored")
	}
	offset, _ := root.Store.Get("telegram_offset")
	if string(offset) != "2" {
		t.Fatal("poll offset not persisted")
	}
}
