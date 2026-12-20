package web

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"g-sign/internal/app"
	"g-sign/internal/garmin"
	"g-sign/internal/model"
	"g-sign/internal/security"
	"g-sign/internal/telegram"
	"g-sign/internal/workout"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

func Handler(a *app.App) http.Handler { return handler(a, false) }

// Only PublicHandler passes verified after signature verification and tenant selection.
func handler(a *app.App, verified bool) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", serveFrontend)
	mux.HandleFunc("GET /assets/{file}", func(w http.ResponseWriter, r *http.Request) {
		// Vite includes the content hash in asset names. Never cache HTML or private responses.
		if _, e := fs.Stat(frontend, "dist/assets/"+r.PathValue("file")); e == nil {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		frontendAssets.ServeHTTP(w, r)
	})
	mux.Handle("GET /icon.svg", frontendAssets)
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { reply(w, 200, map[string]string{"status": "ok"}) })
	api := http.NewServeMux()
	coachingRoutes(api, a)
	profileRoutes(api, a)
	connectRoutes(api, a)
	planRoutes(api, a)
	api.HandleFunc("GET /api/dashboard", func(w http.ResponseWriter, r *http.Request) {
		period, e := strconv.Atoi(r.URL.Query().Get("days"))
		if e != nil || (period != 1 && period != 7 && period != 30) {
			fail(w, 400, "Выберите период: 1, 7 или 30 дней")
			return
		}
		data, e := a.Snapshot(period)
		if e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, data)
	})
	api.HandleFunc("GET /api/status", func(w http.ResponseWriter, r *http.Request) {
		s, e := a.Status()
		if e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, s)
	})
	api.HandleFunc("POST /api/sync", func(w http.ResponseWriter, r *http.Request) {
		if !a.StartSync() {
			fail(w, 409, "Синхронизация уже выполняется")
			return
		}
		reply(w, 202, map[string]string{"status": "started"})
	})
	api.HandleFunc("PUT /api/garmin-key", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Key string `json:"key"`
		}
		if !decode(w, r, &input) {
			return
		}
		key := strings.TrimSpace(input.Key)
		if len(key) < 10 || len(key) > 4096 || strings.ContainsAny(key, "\r\n\x00") {
			fail(w, 400, "Проверьте API-ключ Garmin")
			return
		}
		if e := a.SetKey(r.Context(), key); e != nil {
			code, message := garminConnectionError(e)
			// Only typed status codes and static classifications are logged, never
			// upstream response bodies, request headers, keys or transport errors.
			slog.Warn("Garmin connection rejected", "status", code, "reason", message)
			fail(w, code, message)
			return
		}
		a.StartSync()
		reply(w, 202, map[string]bool{"connected": true})
	})
	api.HandleFunc("DELETE /api/garmin-key", func(w http.ResponseWriter, r *http.Request) {
		if e := a.SetKey(r.Context(), ""); e != nil {
			fail(w, 409, "Дождитесь завершения синхронизации")
			return
		}
		reply(w, 200, map[string]bool{"connected": false})
	})
	api.HandleFunc("PUT /api/settings", func(w http.ResponseWriter, r *http.Request) {
		var st model.Settings
		if !decode(w, r, &st) {
			return
		}
		if e := a.SaveSettings(st); e != nil {
			fail(w, 400, e.Error())
			return
		}
		reply(w, 200, st)
	})
	api.HandleFunc("POST /api/plans", func(w http.ResponseWriter, r *http.Request) {
		var p model.Plan
		if !decode(w, r, &p) {
			return
		}
		p.Version = 0
		p.CoachID = ""
		p.AssignmentID = 0
		p.Completed = false
		p.CompletedActivityID = ""
		p.Title = strings.TrimSpace(p.Title)
		p.Notes = strings.TrimSpace(p.Notes)
		if e := workout.ValidatePlan(p); e != nil {
			fail(w, 400, e.Error())
			return
		}
		var e error
		p.ID, e = a.Store.AddPlan(p)
		if e != nil {
			internal(w, e)
			return
		}
		a.InvalidateForecast()
		reply(w, 201, p)
	})
	api.HandleFunc("DELETE /api/plans/{id}", planWrite(a, func(w http.ResponseWriter, r *http.Request) {
		id, e := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if e != nil || id <= 0 {
			fail(w, 400, "Некорректный ID тренировки")
			return
		}
		if e = a.Store.DeletePlan(id); e != nil {
			internal(w, e)
			return
		}
		a.InvalidateForecast()
		w.WriteHeader(204)
	}))
	api.HandleFunc("GET /api/activities/{id}/detail", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !garmin.ValidActivityID(id) && !(a.Config.Demo && strings.HasPrefix(id, "demo-")) {
			fail(w, 400, "Некорректный ID тренировки")
			return
		}
		d, e := a.Detail(r.Context(), "activity", id, r.URL.Query().Get("refresh") == "1")
		if e != nil {
			detailError(w, e)
			return
		}
		reply(w, 200, d)
	})
	api.HandleFunc("GET /api/sleep/{date}/detail", func(w http.ResponseWriter, r *http.Request) {
		date := r.PathValue("date")
		if _, e := time.Parse(time.DateOnly, date); e != nil {
			fail(w, 400, "Некорректная дата сна")
			return
		}
		d, e := a.Detail(r.Context(), "sleep", date, r.URL.Query().Get("refresh") == "1")
		if e != nil {
			detailError(w, e)
			return
		}
		reply(w, 200, d)
	})
	api.HandleFunc("PUT /api/plans/{id}", planWrite(a, func(w http.ResponseWriter, r *http.Request) {
		id, e := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if e != nil || id < 1 {
			fail(w, 400, "Некорректный ID плана")
			return
		}
		var p model.Plan
		if !decode(w, r, &p) {
			return
		}
		old, err := a.Store.Plan(id)
		if err != nil {
			fail(w, 404, "План не найден")
			return
		}
		if p.Version != old.Version {
			fail(w, 409, "План изменился. Откройте свежую версию перед сохранением.")
			return
		}
		p.CoachID = old.CoachID
		p.AssignmentID = old.AssignmentID
		p.ID = id
		p.Completed = old.Completed
		p.CompletedActivityID = old.CompletedActivityID
		p.Title = strings.TrimSpace(p.Title)
		p.Notes = strings.TrimSpace(p.Notes)
		if e = workout.ValidatePlan(p); e != nil {
			fail(w, 400, e.Error())
			return
		}
		if e = a.Store.UpdatePlan(p); e != nil {
			if errors.Is(e, sql.ErrNoRows) {
				fail(w, 404, "План не найден")
			} else {
				internal(w, e)
			}
			return
		}
		p.Version++
		a.InvalidateForecast()
		reply(w, 200, p)
	}))
	api.HandleFunc("GET /api/plans/{id}/fit", func(w http.ResponseWriter, r *http.Request) {
		id, e := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if e != nil || id < 1 {
			fail(w, 400, "Некорректный ID плана")
			return
		}
		p, e := a.Store.Plan(id)
		if e != nil {
			if errors.Is(e, sql.ErrNoRows) {
				fail(w, 404, "План не найден")
			} else {
				internal(w, e)
			}
			return
		}
		b, e := workout.Encode(p)
		if e != nil {
			fail(w, 400, e.Error())
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"g-sign-%d.fit\"", id))
		w.Write(b)
	})

	api.HandleFunc("GET /api/activities/{id}", func(w http.ResponseWriter, r *http.Request) {
		activity, e := a.Store.Activity(r.PathValue("id"))
		if e != nil {
			fail(w, 404, "Тренировка не найдена")
			return
		}
		reply(w, 200, activity)
	})
	api.HandleFunc("GET /api/activities", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("days") == "all" {
			as, e := a.Store.Activities("0001-01-01", "9999-12-31")
			if e != nil {
				internal(w, e)
				return
			}
			reply(w, 200, as)
			return
		}

		n, e := strconv.Atoi(r.URL.Query().Get("days"))
		if e != nil || (n != 30 && n != 90) {
			fail(w, 400, "Выберите историю за 30 или 90 дней")
			return
		}
		st, e := a.Store.Settings()
		if e != nil {
			internal(w, e)
			return
		}
		loc, e := time.LoadLocation(st.Timezone)
		if e != nil {
			internal(w, e)
			return
		}
		now := time.Now().In(loc)
		as, e := a.Store.Activities(model.Date(now.AddDate(0, 0, 1-n)), model.Date(now))
		if e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, as)
	})
	api.HandleFunc("POST /api/plans/{id}/fit-message", func(w http.ResponseWriter, r *http.Request) {
		if a.Config.Demo {
			fail(w, 400, "Отправка файлов отключена в деморежиме")
			return
		}
		id, e := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if e != nil || id < 1 {
			fail(w, 400, "Некорректный ID плана")
			return
		}
		p, e := a.Store.Plan(id)
		if e != nil {
			fail(w, 404, "План не найден")
			return
		}
		b, e := workout.Encode(p)
		if e != nil {
			fail(w, 400, e.Error())
			return
		}
		if e = telegram.New(a).SendFile(r.Context(), fmt.Sprintf("g-sign-%d.fit", id), b); e != nil {
			fail(w, 502, "Не удалось отправить FIT. Отправьте /start боту и попробуйте ещё раз.")
			return
		}
		reply(w, 200, map[string]bool{"sent": true})
	})

	mux.Handle("/api/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !a.Config.Demo && !verified {
			if e := security.ValidateInitData(r.Header.Get("X-Telegram-Init-Data"), a.Config.BotToken, a.Config.Owner, time.Now()); e != nil {
				fail(w, 401, "Откройте приложение заново через Telegram")
				return
			}
		}
		if r.Method != "GET" {
			if r.Header.Get("X-GSign-Request") != "1" {
				fail(w, 403, "Недопустимый запрос")
				return
			}
			if origin := r.Header.Get("Origin"); origin != "" {
				u, e := url.Parse(origin)
				if e != nil || u.Host != r.Host {
					fail(w, 403, "Недопустимый источник запроса")
					return
				}
			}
			if r.Method != "DELETE" && !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
				fail(w, 415, "Ожидается JSON")
				return
			}
		}
		if !a.Config.Demo {
			_, pattern := api.Handler(r)
			if !a.AllowRequest(pattern, time.Now()) {
				w.Header().Set("Retry-After", "60")
				fail(w, 429, "Слишком много запросов. Повторите через минуту")
				return
			}
		}
		if e := syncIdentity(a, r); e != nil {
			internal(w, e)
			return
		}
		api.ServeHTTP(w, r)
	}))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if a.Config.Demo {
			u, e := url.Parse("http://" + r.Host)
			if e != nil || !(u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost" || u.Hostname() == "::1") {
				fail(w, 403, "Demo is local only")
				return
			}
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		setFrontendCSP(w, "")
		mux.ServeHTTP(w, r)
	})
}
func reply(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	if e := json.NewEncoder(w).Encode(v); e != nil {
		slog.Warn("response write failed")
	}
}
func fail(w http.ResponseWriter, code int, message string) {
	reply(w, code, map[string]string{"error": message})
}
func internal(w http.ResponseWriter, e error) {
	slog.Error("storage request failed", "error", e)
	fail(w, 500, "Не удалось прочитать или сохранить данные")
}
func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	limit := int64(16 << 10)
	if strings.HasPrefix(r.URL.Path, "/api/plans") || strings.HasPrefix(r.URL.Path, "/api/coaching") {
		limit = 512 << 10
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if e := dec.Decode(v); e != nil {
		fail(w, 400, "Некорректный JSON")
		return false
	}
	if e := dec.Decode(new(any)); !errors.Is(e, io.EOF) {
		fail(w, 400, "Ожидается один JSON-объект")
		return false
	}
	return true
}

// garminConnectionError deliberately ignores arbitrary upstream error strings.
func garminConnectionError(err error) (int, string) {
	if errors.Is(err, app.ErrSyncInProgress) {
		return 409, "Синхронизация уже выполняется. Дождитесь её завершения и повторите подключение."
	}
	if errors.Is(err, app.ErrDemoCredentials) {
		return 400, "В деморежиме подключение Garmin отключено."
	}
	var status garmin.StatusError
	if errors.As(err, &status) {
		switch status.Code {
		case 400, 401:
			return 422, fmt.Sprintf("Garmin отклонил Personal API Key (HTTP %d). Проверьте срок действия ключа и скопируйте его целиком из Garmin Connect, без префикса ApiKey.", status.Code)
		case 403:
			return 502, "Garmin запретил запрос (HTTP 403). Причиной могут быть ограничения ключа или доступа с сервера."
		case 429:
			return 503, "Garmin ограничил частоту запросов (HTTP 429). Повторите подключение через несколько минут."
		default:
			return 502, fmt.Sprintf("Garmin вернул HTTP %d при получении токена. Повторите попытку позже.", status.Code)
		}
	}
	if errors.Is(err, garmin.ErrTimeout) {
		return 504, "Сервер не дождался ответа Garmin. Повторите попытку позже."
	}
	if errors.Is(err, garmin.ErrConnection) {
		return 502, "Серверу не удалось установить соединение с Garmin. Повторите попытку позже."
	}
	if errors.Is(err, garmin.ErrTokenResponse) {
		return 502, "Garmin вернул неожиданный формат токена. Требуется проверка интеграции."
	}
	if errors.Is(err, context.Canceled) {
		return 408, "Подключение было прервано. Откройте настройки и повторите попытку."
	}
	return 500, "Не удалось сохранить подключение Garmin. Требуется проверка серверного хранилища."
}

func detailError(w http.ResponseWriter, e error) {
	if errors.Is(e, sql.ErrNoRows) {
		fail(w, 404, "Тренировка не найдена в истории G-Sign")
		return
	}
	if errors.Is(e, app.ErrSyncInProgress) {
		fail(w, 409, "Сейчас выполняется загрузка Garmin. Дождитесь её завершения и откройте график снова.")
		return
	}
	code, message := garminConnectionError(e)
	if code == 500 {
		code = 502
		message = "Не удалось получить подробные данные Garmin. Попробуйте позже."
	}
	fail(w, code, message)
}
