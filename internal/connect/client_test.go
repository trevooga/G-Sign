package connect

import (
	"context"
	"os"
	"testing"
)

// Optional real subprocess check, with no network or credentials.
func TestPythonProtocolOffline(t *testing.T) {
	python := os.Getenv("G_SIGN_TEST_PYTHON")
	if python == "" {
		t.Skip("set G_SIGN_TEST_PYTHON to the pinned Python environment")
	}
	r, e := (Python{Path: python}).Run(context.Background(), map[string]any{"action": "devices", "tokens": "{}"})
	if e != nil {
		t.Fatal(e)
	}
	if r.Error != "upstream" || r.Tokens != "" || r.Account != "" {
		t.Fatalf("unexpected protocol result: error=%s", r.Error)
	}
}
