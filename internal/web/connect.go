package web

import (
	"g-sign/internal/app"
	"net/http"
	"strconv"
	"strings"
	"time"
)

func connectRoutes(api *http.ServeMux, a *app.App) {
	api.HandleFunc("GET /api/sleep/{date}/stages", func(w http.ResponseWriter, r *http.Request) {
		date := r.PathValue("date")
		if _, e := time.Parse(time.DateOnly, date); e != nil {
			fail(w, 400, "Некорректная дата сна")
			return
		}
		d, e := a.SleepStages(r.Context(), date)
		if e != nil {
			fail(w, 400, e.Error())
			return
		}
		reply(w, 200, d)
	})
	api.HandleFunc("GET /api/connect/publications", func(w http.ResponseWriter, r *http.Request) {
		items, e := a.Publications()
		if e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, items)
	})
	api.HandleFunc("POST /api/connect/publications/{ref}/verify", func(w http.ResponseWriter, r *http.Request) {
		err := a.VerifyPublication(r.Context(), r.PathValue("ref"))
		if err == app.ErrNotConfirmed {
			reply(w, 200, map[string]string{"message": err.Error()})
			return
		}
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		reply(w, 200, map[string]string{"message": "Публикация найдена в библиотеке Garmin. Наличие на часах проверяется после синхронизации."})
	})
	api.HandleFunc("DELETE /api/connect/publications/{ref}", func(w http.ResponseWriter, r *http.Request) {
		if e := a.DeletePublication(r.Context(), r.PathValue("ref")); e != nil {
			fail(w, 400, e.Error())
			return
		}
		reply(w, 200, map[string]string{"message": "Публикация удалена из Garmin. Копия на часах может потребовать ручного удаления."})
	})

	api.HandleFunc("GET /api/connect/status", func(w http.ResponseWriter, r *http.Request) { reply(w, 200, a.ConnectStatus()) })
	api.HandleFunc("POST /api/connect/login", func(w http.ResponseWriter, r *http.Request) {
		var v struct {
			Email    string `json:"email"`
			Password string `json:"password"`
			Code     string `json:"code"`
		}
		if !decode(w, r, &v) {
			return
		}
		v.Email = strings.TrimSpace(v.Email)
		v.Code = strings.TrimSpace(v.Code)
		if v.Code != "" {
			if len(v.Code) > 12 || len(v.Code) < 4 || strings.Trim(v.Code, "0123456789") != "" {
				fail(w, 400, "Введите код Garmin из 4–12 цифр")
				return
			}
		} else if len(v.Email) < 3 || len(v.Email) > 320 || !strings.Contains(v.Email, "@") || len(v.Password) < 1 || len(v.Password) > 1024 {
			fail(w, 400, "Введите email и пароль Garmin Connect")
			return
		}
		s, e := a.LoginConnect(r.Context(), v.Email, v.Password, v.Code)
		if e != nil {
			fail(w, 400, e.Error())
			return
		}
		reply(w, 200, s)
	})
	api.HandleFunc("DELETE /api/connect/session", func(w http.ResponseWriter, r *http.Request) {
		if e := a.DisconnectConnect(); e != nil {
			fail(w, 409, e.Error())
			return
		}
		reply(w, 200, a.ConnectStatus())
	})
	api.HandleFunc("GET /api/connect/devices", func(w http.ResponseWriter, r *http.Request) {
		d, e := a.ConnectDevices(r.Context())
		if e != nil {
			fail(w, 400, e.Error())
			return
		}
		reply(w, 200, d)
	})
	api.HandleFunc("POST /api/plans/{id}/send", planWrite(a, func(w http.ResponseWriter, r *http.Request) {
		id, e := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if e != nil || id < 1 {
			fail(w, 400, "Некорректный ID тренировки")
			return
		}
		var v struct {
			DeviceID string `json:"device_id"`
		}
		if !decode(w, r, &v) {
			return
		}
		d, e := a.DeliverPlan(r.Context(), id, v.DeviceID)
		if e != nil {
			fail(w, 400, e.Error())
			return
		}
		reply(w, 200, map[string]any{"queued": d.Queued, "workout_id": d.WorkoutID, "date": d.Date, "queued_at": d.UpdatedAt, "message": "Тренировка сохранена в Garmin Connect, добавлена в календарь и поставлена в очередь устройства. Синхронизируйте часы и проверьте список тренировок"})
	}))
}
