package app

import (
	"context"
	"encoding/json"
	"g-sign/internal/connect"
	"strings"
	"testing"
)

func TestConnectSleepNeedsNoPersonalAPIKeyAndCachesByAccount(t *testing.T) {
	a := connectApp(t)
	calls := 0
	a.Connect = bridgeFunc(func(_ context.Context, m map[string]any) (connect.Result, error) {
		calls++
		if m["action"] != "sleep" || m["tokens"] == "" {
			t.Fatal("unexpected request", m["action"])
		}
		return connect.Result{Sleep: json.RawMessage(`{"dailySleepDTO":{"sleepTimeSeconds":20000},"sleepLevels":[]}`)}, nil
	})
	if _, e := a.SleepStages(context.Background(), "2026-12-15"); e == nil {
		t.Fatal("anonymous Connect read allowed")
	}
	a.saveConnect(connectSession{Tokens: "private-A", Account: "A"})
	d, e := a.SleepStages(context.Background(), "2026-12-15")
	if e != nil {
		t.Fatal(e)
	}
	a.SleepStages(context.Background(), "2026-12-15")
	if calls != 1 {
		t.Fatal("cache missed", calls)
	}
	raw, _ := json.Marshal(d)
	if strings.Contains(string(raw), "private") {
		t.Fatal("session leaked")
	}
	a.saveConnect(connectSession{Tokens: "private-B", Account: "B"})
	a.SleepStages(context.Background(), "2026-12-15")
	if calls != 2 {
		t.Fatal("account cache crossed")
	}
	if e := a.DisconnectConnect(); e != nil {
		t.Fatal(e)
	}
	cached, _ := a.Store.ValuesWithPrefix("connect_sleep:")
	if len(cached) != 0 {
		t.Fatal("logout retained Connect sleep cache")
	}
}
