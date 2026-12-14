package telegram

import (
	"context"
	"encoding/json"
	"fmt"
	"g-sign/internal/app"
	"g-sign/internal/garmin"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestDueInConfiguredTimezone(t *testing.T) {
	loc, _ := time.LoadLocation("Europe/Moscow")
	tests := []struct {
		hour    int
		slot    string
		morning bool
	}{{9, "", false}, {10, "2026-12-13/10", true}, {22, "2026-12-13/10", true}, {23, "2026-12-13/23", false}}
	for _, tc := range tests {
		now := time.Date(2026, 12, 13, tc.hour, 0, 0, 0, loc)
		slot, m := Due(now)
		if slot != tc.slot || m != tc.morning {
			t.Fatalf("hour %d: %s %v", tc.hour, slot, m)
		}
	}
	utc := time.Date(2026, 12, 13, 7, 0, 0, 0, time.UTC)
	slot, m := Due(utc.In(loc))
	if slot != "2026-12-13/10" || !m {
		t.Fatal("timezone not applied")
	}
}

func TestPollingRejectsOtherUsersAndGroups(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, e := app.New(ctx, app.Config{Demo: true, Owner: 42, BotToken: "test-token", AppURL: "https://example.test", DataDir: t.TempDir()})
	if e != nil {
		t.Fatal(e)
	}
	defer a.Close()
	var sent atomic.Int64
	var polls atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "setMyCommands"):
			fmt.Fprint(w, `{"ok":true,"result":true}`)
		case strings.HasSuffix(r.URL.Path, "getUpdates"):
			if polls.Add(1) == 1 {
				fmt.Fprint(w, `{"ok":true,"result":[{"update_id":1,"message":{"text":"/start","from":{"id":43},"chat":{"id":43,"type":"private"}}},{"update_id":2,"message":{"text":"/start","from":{"id":42},"chat":{"id":42,"type":"supergroup"}}},{"update_id":3,"message":{"text":"/start","from":{"id":42},"chat":{"id":42,"type":"private"}}}]}`)
			} else {
				fmt.Fprint(w, `{"ok":true,"result":[]}`)
				cancel()
			}
		case strings.HasSuffix(r.URL.Path, "sendMessage"):
			var body struct {
				ChatID int64  `json:"chat_id"`
				Text   string `json:"text"`
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.ChatID != 42 || !strings.Contains(body.Text, "G-Sign") {
				t.Error("invalid recipient or report")
			}
			sent.Add(1)
			fmt.Fprint(w, `{"ok":true,"result":{}}`)
		default:
			t.Error("unexpected Telegram method")
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	b := New(a)
	b.Base = server.URL
	b.HTTP = server.Client()
	b.Poll(ctx)
	if sent.Load() != 1 {
		t.Fatalf("messages sent: %d", sent.Load())
	}
	offset, e := a.Store.Get("telegram_offset")
	if e != nil || string(offset) != "4" {
		t.Fatal("offset not saved", e, string(offset))
	}
}

func TestRateLimitNotificationDoesNotBlameKey(t *testing.T) {
	message := syncFailureNotice(fmt.Errorf("sleep: %w", garmin.StatusError{Code: 429, RetryAt: time.Now().Add(time.Hour)}))
	if !strings.Contains(message, "HTTP 429") || !strings.Contains(message, "менять его не нужно") || strings.Contains(message, "Проверьте подключение") || strings.Contains(message, "5 минут") {
		t.Fatal("misleading rate-limit notification", message)
	}
}

func TestFITFileIsSentOnlyToConfiguredOwner(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, e := app.New(ctx, app.Config{Demo: true, Owner: 42, BotToken: "test-token", DataDir: t.TempDir()})
	if e != nil {
		t.Fatal(e)
	}
	defer a.Close()
	received := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/bottest-token/sendDocument" {
			t.Error("unexpected endpoint")
		}
		if e := r.ParseMultipartForm(1 << 20); e != nil {
			t.Error(e)
			return
		}
		defer r.MultipartForm.RemoveAll()
		if r.FormValue("chat_id") != "42" {
			t.Error("wrong recipient")
		}
		f, h, e := r.FormFile("document")
		if e != nil {
			t.Error(e)
			return
		}
		defer f.Close()
		b, _ := io.ReadAll(f)
		if h.Filename != "g-sign-7.fit" || string(b) != "FIT test bytes" {
			t.Error("file changed")
		}
		received = true
		fmt.Fprint(w, `{"ok":true,"result":{}}`)
	}))
	defer server.Close()
	bot := New(a)
	bot.Base = server.URL
	bot.HTTP = server.Client()
	if e = bot.SendFile(ctx, "g-sign-7.fit", []byte("FIT test bytes")); e != nil || !received {
		t.Fatal("FIT delivery failed", e)
	}
}
