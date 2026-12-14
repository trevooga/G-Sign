package app

import (
	"encoding/json"
	"g-sign/internal/forecast"
	"g-sign/internal/model"
	"strconv"
	"time"
)

// Forecast reads only this user's local history. Editing never triggers Garmin requests.
func (a *App) Forecast(p model.Plan) (forecast.Result, error) {
	st, e := a.Store.Settings()
	if e != nil {
		return forecast.Result{}, e
	}
	loc, e := time.LoadLocation(st.Timezone)
	if e != nil {
		return forecast.Result{}, e
	}
	now := time.Now()
	today := model.Date(now.In(loc))
	from := model.Date(now.In(loc).AddDate(0, 0, -89))
	a.forecastMu.Lock()
	defer a.forecastMu.Unlock()
	if a.forecastCache != nil && now.Before(a.forecastUntil) {
		return forecast.Estimate(p, *a.forecastCache, now, loc), nil
	}
	as, e := a.Store.Activities(from, today)
	if e != nil {
		return forecast.Result{}, e
	}
	days, e := a.Store.Days(from, today)
	if e != nil {
		return forecast.Result{}, e
	}
	plans, e := a.Store.Plans()
	if e != nil {
		return forecast.Result{}, e
	}
	if len(as) > 500 {
		as = as[:500]
	}
	h := forecast.History{Activities: as, Plans: plans, Details: map[string]model.Detail{}, Sleeps: map[string]model.Detail{}}
	for i := range days {
		if days[i].Date == today {
			h.Today = &days[i]
		}
		b, e := a.Store.Get("forecast_sleep:" + days[i].Date)
		if e != nil {
			return forecast.Result{}, e
		}
		var d model.Detail
		if len(b) > 0 && json.Unmarshal(b, &d) == nil {
			h.Sleeps[days[i].Date] = d
		}
	}
	for i, v := range as {
		if i >= 64 {
			break
		}
		b, e := a.Store.Get("activity_start:" + v.ID)
		if e != nil {
			return forecast.Result{}, e
		}
		if start, err := strconv.ParseInt(string(b), 10, 64); err == nil {
			h.Details[v.ID] = model.Detail{Start: start}
		}
	}
	a.forecastCache = &h
	a.forecastUntil = now.Add(30 * time.Second)
	return forecast.Estimate(p, h, now, loc), nil
}

func (a *App) InvalidateForecast() { a.forecastMu.Lock(); a.forecastCache = nil; a.forecastMu.Unlock() }
