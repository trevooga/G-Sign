package web

import (
	"bytes"
	"crypto/rand"
	"embed"
	"io/fs"
	"net/http"
)

//go:embed dist
var frontend embed.FS

var frontendIndex = func() []byte {
	index, err := frontend.ReadFile("dist/index.html")
	if err != nil {
		panic(err)
	}
	return index
}()

var frontendAssets = func() http.Handler {
	files, err := fs.Sub(frontend, "dist")
	if err != nil {
		panic(err)
	}
	return http.FileServerFS(files)
}()

func serveFrontend(w http.ResponseWriter, r *http.Request) {
	// Radix inserts scroll-lock styles when a dialog or menu opens.
	nonce := rand.Text()
	setFrontendCSP(w, nonce)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if r.Method != http.MethodHead {
		w.Write(bytes.ReplaceAll(frontendIndex, []byte("__GSIGN_CSP_NONCE__"), []byte(nonce)))
	}
}

func setFrontendCSP(w http.ResponseWriter, nonce string) {
	styles := "'self'"
	if nonce != "" {
		styles += " 'nonce-" + nonce + "'"
	}
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self' https://telegram.org; style-src "+styles+"; connect-src 'self'; img-src 'self' data: https://t.me https://*.telegram.org https://*.telegram-cdn.org https://tile.openstreetmap.org; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors https://web.telegram.org https://*.telegram.org")
}
