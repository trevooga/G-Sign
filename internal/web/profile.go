package web

import (
	"g-sign/internal/app"
	"g-sign/internal/model"
	"g-sign/internal/provider"
	"net/http"
	"strconv"
	"strings"
	"time"
)

func profileRoutes(api *http.ServeMux, a *app.App) {
	api.HandleFunc("POST /api/history", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Start string `json:"start_date"`
		}
		if !decode(w, r, &in) {
			return
		}
		if e := a.StartHistory(in.Start); e != nil {
			fail(w, 409, e.Error())
			return
		}
		reply(w, 202, map[string]string{"status": "started"})
	})
	api.HandleFunc("GET /api/profile", func(w http.ResponseWriter, r *http.Request) {
		p, e := socialStore(a).EnsureProfile(a.Config.Owner)
		if e != nil {
			internal(w, e)
			return
		}
		days, e := a.Store.Days("0001-01-01", "9999-12-31")
		if e != nil {
			internal(w, e)
			return
		}
		activities, e := a.Store.Activities("0001-01-01", "9999-12-31")
		if e != nil {
			internal(w, e)
			return
		}
		var steps *float64
		walking := 0.0
		longest := model.Activity{}
		since := ""
		for _, d := range days {
			if since == "" || d.Date < since {
				since = d.Date
			}
			if d.Steps != nil {
				if steps == nil {
					steps = model.Ptr(0)
				}
				*steps += *d.Steps
			}
		}
		for _, v := range activities {
			if since == "" || v.Date < since {
				since = v.Date
			}
			t := strings.ToLower(v.Type)
			if strings.Contains(t, "walking") || strings.Contains(t, "hiking") {
				walking += v.Meters
			}
			if v.Seconds > longest.Seconds {
				longest = v
			}
		}
		year := time.Now().Year()
		if raw := r.URL.Query().Get("year"); raw != "" {
			year, e = strconv.Atoi(raw)
			if e != nil || year < 2000 || year > time.Now().Year() {
				fail(w, 400, "Проверьте год")
				return
			}
		}
		heat := []model.Day{}
		prefix := strconv.Itoa(year) + "-"
		for _, d := range days {
			if strings.HasPrefix(d.Date, prefix) {
				heat = append(heat, model.Day{Date: d.Date, Steps: d.Steps})
			}
		}
		reply(w, 200, map[string]any{"profile": p, "steps": steps, "walking_meters": walking, "activities": len(activities), "longest": longest, "since": since, "coverage": "stored_history", "year": year, "days": heat, "source": "garmin", "capabilities": provider.Capabilities{History: true, DaySeries: true, Routes: true}})
	})
	api.HandleFunc("GET /api/calendar", func(w http.ResponseWriter, r *http.Request) {
		from, to := r.URL.Query().Get("from"), r.URL.Query().Get("to")
		start, e1 := time.Parse(time.DateOnly, from)
		end, e2 := time.Parse(time.DateOnly, to)
		if e1 != nil || e2 != nil || end.Before(start) || end.Sub(start) > 366*24*time.Hour {
			fail(w, 400, "Выберите период календаря до года")
			return
		}
		activities, e := a.Store.Activities(from, to)
		if e != nil {
			internal(w, e)
			return
		}
		plans, e := a.Store.Plans()
		if e != nil {
			internal(w, e)
			return
		}
		filtered := []model.Plan{}
		for _, p := range plans {
			if p.Date >= from && p.Date <= to {
				filtered = append(filtered, p)
			}
		}
		reply(w, 200, map[string]any{"activities": activities, "plans": filtered})
	})
	api.HandleFunc("GET /api/days/{date}/detail", func(w http.ResponseWriter, r *http.Request) {
		date := r.PathValue("date")
		if _, e := time.Parse(time.DateOnly, date); e != nil {
			fail(w, 400, "Некорректная дата")
			return
		}
		d, e := a.Detail(r.Context(), "day", date, r.URL.Query().Get("refresh") == "1")
		if e != nil {
			detailError(w, e)
			return
		}
		reply(w, 200, d)
	})
	api.HandleFunc("GET /api/training-summary", func(w http.ResponseWriter, r *http.Request) {
		as, e := a.Store.Activities("0001-01-01", "9999-12-31")
		if e != nil {
			internal(w, e)
			return
		}
		if len(as) > 20 {
			as = as[:20]
		}
		reply(w, 200, model.Aggregate(nil, as, 0))
	})
}
