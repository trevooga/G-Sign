package app

import (
	"context"
	"encoding/json"
	"errors"
	"g-sign/internal/garmin"
	"g-sign/internal/model"
	"g-sign/internal/security"
	"math"
	"strconv"
	"time"
)

// Detail requests share the Garmin transport lock with background import. Cached
// data can still be read during a sync; new upstream work never runs in parallel.
func (a *App) Detail(ctx context.Context, kind, id string, refresh bool) (model.Detail, error) {
	cacheKey := kind + "_detail:" + id
	if kind == "activity" {
		cacheKey = "activity_detail:v2:" + id
	}
	if !refresh {
		b, e := a.Store.Get(cacheKey)
		if e != nil {
			return model.Detail{}, e
		}
		if len(b) > 0 {
			var d model.Detail
			if json.Unmarshal(b, &d) == nil {
				ttl := int64(6 * 3600)
				if len(d.Series) == 0 {
					ttl = 5 * 60
				}
				if time.Now().Unix()-d.FetchedAt < ttl {
					if e := a.saveForecastMetadata(kind, id, d); e != nil {
						return d, e
					}
					return d, nil
				}
			}
		}
	}
	if a.Config.Demo {
		d := a.demoDetail(kind, id)
		if kind == "sleep" {
			days, _ := a.Store.Days(id, id)
			if len(days) > 0 {
				d.Day = &days[0]
			}
		}
		return d, nil
	}
	if !a.apiMu.TryLock() {
		return model.Detail{}, ErrSyncInProgress
	}
	defer a.apiMu.Unlock()
	a.mu.Lock()
	busy := a.busy
	a.mu.Unlock()
	if busy {
		return model.Detail{}, ErrSyncInProgress
	}
	encrypted, e := a.Store.Get("garmin_key")
	if e != nil {
		return model.Detail{}, e
	}
	if len(encrypted) == 0 {
		return model.Detail{}, errors.New("Подключите Garmin в настройках")
	}
	key, e := security.Open(a.Config.Key, encrypted)
	if e != nil {
		return model.Detail{}, errors.New("cannot decrypt Garmin key")
	}
	retry, e := a.Store.Get("garmin_retry_at")
	if e != nil {
		return model.Detail{}, e
	}
	if until, err := time.Parse(time.RFC3339, string(retry)); err == nil && until.After(time.Now()) {
		return model.Detail{}, garmin.StatusError{Code: 429, RetryAt: until}
	}
	ctx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()
	callback := a.Garmin.OnRateLimit
	a.Garmin.OnRateLimit = nil
	defer func() { a.Garmin.OnRateLimit = callback }()
	var d model.Detail
	if kind == "activity" {
		var activity model.Activity
		activity, e = a.Store.Activity(id)
		if e == nil {
			d, e = a.reader().ActivityDetail(ctx, string(key), activity)
		}
	} else {
		st, err := a.Store.Settings()
		if err != nil {
			return d, err
		}
		loc, err := time.LoadLocation(st.Timezone)
		if err != nil {
			return d, err
		}
		if kind == "day" {
			d, e = a.reader().DayDetail(ctx, string(key), id, loc)
		} else {
			d, e = a.reader().SleepDetail(ctx, string(key), id, loc)
		}
	}
	if e != nil {
		var status garmin.StatusError
		if errors.As(e, &status) && status.Code == 429 && !status.RetryAt.IsZero() {
			a.Store.Put("garmin_retry_at", []byte(status.RetryAt.UTC().Format(time.RFC3339)))
		}
		return d, e
	}
	b, e := json.Marshal(d)
	if e != nil {
		return d, e
	}
	if e = a.Store.Put(cacheKey, b); e != nil {
		return d, e
	}
	if e = a.saveForecastMetadata(kind, id, d); e != nil {
		return d, e
	}
	return d, nil
}
func (a *App) demoDetail(kind, id string) model.Detail {
	length := 7200.0
	start := time.Now().Add(-2 * time.Hour).Truncate(time.Hour)
	title := "Пробежка · пример FIT"
	names := []model.Series{{ID: "heart_rate", Name: "ЧСС", Unit: "уд/мин", Color: "#d33f3f"}, {ID: "speed", Name: "Скорость", Unit: "км/ч", Color: "#4c8f0b"}, {ID: "altitude", Name: "Высота", Unit: "м", Color: "#6b4fd8"}}
	if kind == "activity" {
		if activity, e := a.Store.Activity(id); e == nil {
			if activity.Seconds > 0 {
				length = activity.Seconds
			}
			title = activity.Name
			day, _ := time.ParseInLocation(time.DateOnly, activity.Date, mustLocation("Europe/Moscow"))
			start = day.Add(8 * time.Hour)
		}
	}
	if kind == "day" {
		length = 24 * 3600
		date, _ := time.ParseInLocation(time.DateOnly, id, mustLocation("Europe/Moscow"))
		start = date
		title = "ЧСС за день · " + id
		names = names[:1]
	}
	if kind == "sleep" {
		length = 8 * 3600
		date, _ := time.ParseInLocation(time.DateOnly, id, mustLocation("Europe/Moscow"))
		start = date.Add(-time.Hour)
		title = "Ночь · " + id
		names = []model.Series{{ID: "heart_rate", Name: "ЧСС", Unit: "уд/мин", Color: "#d33f3f"}, {ID: "body_battery", Name: "Body Battery", Unit: "/100", Color: "#4c8f0b"}, {ID: "spo2", Name: "SpO₂", Unit: "%", Color: "#0d7f88"}}
	}
	for t := 0.0; t <= length; t += 10 {
		for i := range names {
			v := 140 + 12*math.Sin(t/200)
			if kind == "sleep" {
				if i == 0 {
					v = 53 + 5*math.Sin(t/700)
				}
				if i == 1 {
					v = 25 + 60*t/length
				}
				if i == 2 {
					v = 97 + math.Sin(t/300)
				}
			} else {
				if i == 1 {
					v = 10 + 2*math.Sin(t/300)
				}
				if i == 2 {
					v = 150 + 40*math.Sin(t/600)
				}
			}
			names[i].Points = append(names[i].Points, model.Point{X: t, Y: v})
		}
	}
	notes := []string{"Демонстрационные данные, не измерения Garmin."}
	if kind == "sleep" {
		notes = append(notes, "Интервалы фаз Personal API не предоставляет.")
	}
	d := model.Detail{Kind: kind, Title: title, Start: start.Unix(), Duration: length, Series: names, Notes: notes, FetchedAt: time.Now().Unix()}
	if kind == "activity" {
		for t := 0.0; t <= length; t += 30 {
			angle := 2 * math.Pi * t / length
			d.Route = append(d.Route, model.GeoPoint{Latitude: 55.75 + .005*math.Sin(angle), Longitude: 37.61 + .01*math.Cos(angle), Time: t})
		}
		d.Notes = append(d.Notes, "Маршрут демонстрационный и не связан с местоположением пользователя.")
	}
	return d
}

// Forecasts never read/decode full-resolution activity FIT series while typing.
func (a *App) saveForecastMetadata(kind, id string, d model.Detail) error {
	if kind == "activity" && d.Start > 0 {
		if e := a.Store.Put("activity_start:"+id, []byte(strconv.FormatInt(d.Start, 10))); e != nil {
			return e
		}
	}
	if kind == "sleep" {
		meta := model.Detail{Start: d.Start, Series: []model.Series{}}
		for _, s := range d.Series {
			if s.ID == "body_battery" {
				meta.Series = append(meta.Series, s)
			}
		}
		b, e := json.Marshal(meta)
		if e != nil {
			return e
		}
		if e = a.Store.Put("forecast_sleep:"+id, b); e != nil {
			return e
		}
	}
	a.InvalidateForecast()
	return nil
}
