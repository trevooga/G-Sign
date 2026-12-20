package web

import (
	"context"
	"g-sign/internal/app"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

func TestEmbeddedFrontend(t *testing.T) {
	demo, err := app.New(context.Background(), app.Config{Demo: true, DataDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	defer demo.Close()
	handler := Handler(demo)
	get := func(path string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://localhost"+path, nil))
		return w
	}
	root := get("/")
	bundle := regexp.MustCompile(`src="(/assets/[^"]+\.js)"`).FindStringSubmatch(root.Body.String())
	nonce := regexp.MustCompile(`nonce="([A-Z2-7]+)"`).FindStringSubmatch(root.Body.String())
	if root.Code != 200 || len(bundle) != 2 || len(nonce) != 2 || !strings.Contains(root.Body.String(), `id="root"`) {
		t.Fatal("index must contain the React root, compiled Vite module and style nonce")
	}
	if !strings.Contains(root.Header().Get("Content-Security-Policy"), "'nonce-"+nonce[1]+"'") {
		t.Fatal("index and CSP must use the same style nonce")
	}
	if strings.Contains(get("/").Body.String(), `nonce="`+nonce[1]+`"`) {
		t.Fatal("style nonce must be fresh per response")
	}
	if asset := get(bundle[1]); asset.Code != 200 || !strings.Contains(asset.Header().Get("Cache-Control"), "immutable") || !strings.Contains(asset.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("embedded module: %d %v", asset.Code, asset.Header())
	}
	for _, path := range []string{"/app.js", "/style.css", "/assets/app.js", "/src/main.tsx"} {
		if got := get(path).Code; got != 404 {
			t.Errorf("%s: got %d, want 404", path, got)
		}
	}
}
