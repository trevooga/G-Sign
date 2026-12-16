package app

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"g-sign/internal/connect"
	"g-sign/internal/model"
	"time"
)

func (a *App) SleepStages(ctx context.Context, date string) (model.Detail, error) {
	if _, e := time.Parse(time.DateOnly, date); e != nil {
		return model.Detail{}, errors.New("Некорректная дата сна")
	}
	if a.Config.Demo {
		d := a.demoDetail("sleep", date)
		d.Title = "Фазы сна · демо"
		s := model.Series{ID: "sleep_stage", Name: "Фаза сна", Step: true, ValueLabels: map[int]string{1: "Глубокий", 2: "Лёгкий", 3: "REM", 4: "Бодрств."}, Color: "#6b4fd8"}
		for i, t := range []float64{0, 1800, 4500, 6900, 8700, 12000, 15000, 17100, 19800, 22500, 25200, 27000, 28800} {
			if i == 12 {
				break
			}
			v := float64([]int{2, 1, 2, 3, 2, 1, 2, 3, 2, 4, 2, 3}[i])
			next := []float64{1800, 4500, 6900, 8700, 12000, 15000, 17100, 19800, 22500, 25200, 27000, 28800}[i]
			s.Points = append(s.Points, model.Point{X: t, Y: v}, model.Point{X: next, Y: v})
		}
		d.Series = []model.Series{s}
		return d, nil
	}
	if !a.connectMu.TryLock() {
		return model.Detail{}, errors.New("Операция Garmin Connect уже выполняется")
	}
	defer a.connectMu.Unlock()
	session, e := a.connectSession()
	if e != nil {
		return model.Detail{}, e
	}
	if session.Tokens == "" {
		return model.Detail{}, errors.New("Подключите Garmin Connect в настройках")
	}
	hash := sha256.Sum256([]byte(session.Account))
	key := fmt.Sprintf("connect_sleep:%x:%s", hash[:12], date)
	cached, e := a.Store.Get(key)
	if e != nil {
		return model.Detail{}, e
	}
	var d model.Detail
	if len(cached) > 0 && json.Unmarshal(cached, &d) == nil && time.Now().Unix()-d.FetchedAt < 1800 {
		return d, nil
	}
	result, e := a.callConnect(ctx, &session, map[string]any{"action": "sleep", "date": date})
	if e != nil {
		return d, e
	}
	d, e = connect.SleepDetail(result.Sleep, date)
	if e != nil {
		return d, e
	}
	raw, e := json.Marshal(d)
	if e != nil {
		return d, e
	}
	if e = a.Store.Put(key, raw); e != nil {
		return d, e
	}
	return d, nil
}
