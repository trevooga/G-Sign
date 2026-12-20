package web

import (
	"g-sign/internal/app"
	"g-sign/internal/model"
	"g-sign/internal/workout"
	"net/http"
	"strconv"
)

func planRoutes(api *http.ServeMux, a *app.App) {
	api.HandleFunc("POST /api/plans/forecast", func(w http.ResponseWriter, r *http.Request) {
		var p model.Plan
		if !decode(w, r, &p) {
			return
		}
		if p.Title == "" {
			p.Title = "Черновик"
		}
		if e := workout.ValidatePlan(p); e != nil {
			fail(w, 400, e.Error())
			return
		}
		v, e := a.Forecast(p)
		if e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, v)
	})
	api.HandleFunc("PUT /api/plans/{id}/completion", planWrite(a, func(w http.ResponseWriter, r *http.Request) {
		id, e := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if e != nil || id < 1 {
			fail(w, 400, "Некорректный план")
			return
		}
		var v struct {
			Completed  bool   `json:"completed"`
			ActivityID string `json:"activity_id"`
		}
		if !decode(w, r, &v) {
			return
		}
		p, e := a.Store.Plan(id)
		if e != nil {
			fail(w, 404, "План не найден")
			return
		}
		if v.ActivityID != "" {
			if _, e = a.Store.Activity(v.ActivityID); e != nil {
				fail(w, 400, "Выберите собственную записанную активность Garmin")
				return
			}
			if !v.Completed {
				fail(w, 400, "Связать запись можно только с выполненным планом")
				return
			}
		}
		p.Completed = v.Completed
		p.CompletedActivityID = v.ActivityID
		if e = a.Store.UpdatePlan(p); e != nil {
			internal(w, e)
			return
		}
		p.Version++
		a.InvalidateForecast()
		reply(w, 200, p)
	}))
	api.HandleFunc("DELETE /api/plans/{id}/garmin", func(w http.ResponseWriter, r *http.Request) {
		id, e := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if e != nil || id < 1 {
			fail(w, 400, "Некорректный план")
			return
		}
		if e = a.DeleteGarminPlan(r.Context(), id); e != nil {
			fail(w, 400, e.Error())
			return
		}
		reply(w, 200, map[string]string{"message": "План удалён из библиотеки и календаря Garmin. Локальный план сохранён. Уже загруженная копия на часах может потребовать ручного удаления."})
	})
}
