package web

import (
	"g-sign/internal/app"
	"g-sign/internal/security"
	"net/http"
	"strings"
	"time"
)

func PublicHandler(h *app.Hub) http.Handler {
	static := Handler(h.Root)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			static.ServeHTTP(w, r)
			return
		}
		id, e := security.AuthenticateInitData(r.Header.Get("X-Telegram-Init-Data"), h.Root.Config.BotToken, time.Now())
		if e != nil {
			fail(w, 401, "Откройте приложение заново через Telegram")
			return
		}
		a, release, e := h.AcquireRequest(r.Context(), id)
		if e != nil {
			if e == app.ErrAccess {
				fail(w, 403, "Доступ запрещён")
			} else {
				fail(w, 503, "Сервис занят. Повторите через минуту")
			}
			return
		}
		defer release()
		handler(a, true).ServeHTTP(w, r)
	})
}
