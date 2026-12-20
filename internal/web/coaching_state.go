package web

import (
	"g-sign/internal/app"
	"net/http"
)

// Serialize local edits with athlete acceptance of a replacement.
func planWrite(a *app.App, fn http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !a.PlanMu.TryLock() {
			fail(w, 409, "Дождитесь завершения операции с тренировкой")
			return
		}
		defer a.PlanMu.Unlock()
		fn(w, r)
	}
}
