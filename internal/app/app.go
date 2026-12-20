package app

import (
	"context"
	"errors"
	"fmt"
	"g-sign/internal/connect"
	"g-sign/internal/forecast"
	"g-sign/internal/garmin"
	"g-sign/internal/model"
	"g-sign/internal/provider"
	"g-sign/internal/security"
	"g-sign/internal/store"
	"log/slog"
	"path/filepath"
	"sync"
	"time"
)

var ErrSyncInProgress = errors.New("synchronization in progress")
var ErrDemoCredentials = errors.New("demo mode cannot store Garmin credentials")

type Status struct {
	Demo      bool   `json:"demo"`
	Connected bool   `json:"connected"`
	Running   bool   `json:"running"`
	Progress  string `json:"progress"`
	LastSync  string `json:"last_sync"`
	Error     string `json:"error"`
}
type App struct {
	limits              requestLimits
	PlanMu              sync.Mutex
	identityMu          sync.Mutex
	identity            model.Profile
	Hub                 *Hub
	Reader              provider.Reader
	forecastMu          sync.Mutex
	forecastCache       *forecast.History
	forecastUntil       time.Time
	Config              Config
	Store               *store.Store
	Garmin              *garmin.Client
	Connect             connect.Runner
	connectMu           sync.Mutex
	connectAttempt      time.Time
	ctx                 context.Context
	mu                  sync.Mutex
	apiMu               sync.Mutex
	busy                bool
	progress, lastError string
	lastErr             error
	wg                  sync.WaitGroup
	syncSlots           chan struct{}
}

func New(ctx context.Context, c Config) (*App, error) {
	name := "g-sign.db"
	if c.Demo {
		name = "demo.db"
	}
	s, e := store.Open(filepath.Join(c.DataDir, name))
	if e != nil {
		return nil, e
	}
	a := &App{Config: c, Store: s, Garmin: garmin.New(), Connect: connect.Python{Path: c.Python}, ctx: ctx}
	if c.Demo {
		if e = a.seed(); e != nil {
			s.Close()
			return nil, e
		}
	}
	return a, nil
}
func (a *App) Close() error { a.wg.Wait(); return a.Store.Close() }
func (a *App) Status() (Status, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	key, e := a.Store.Get("garmin_key")
	if e != nil {
		return Status{}, e
	}
	last, e := a.Store.Get("last_sync")
	return Status{Demo: a.Config.Demo, Connected: len(key) > 0, Running: a.busy, Progress: a.progress, LastSync: string(last), Error: a.lastError}, e
}
func (a *App) SetKey(ctx context.Context, key string) error {
	if a.Config.Demo {
		return ErrDemoCredentials
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.busy {
		return ErrSyncInProgress
	}
	if !a.apiMu.TryLock() {
		return ErrSyncInProgress
	}
	defer a.apiMu.Unlock()
	client := a.Garmin.Fresh()
	if key != "" {
		if e := client.Authorize(ctx, key); e != nil {
			return e
		}
	}
	var encrypted []byte
	var e error
	if key != "" {
		encrypted, e = security.Seal(a.Config.Key, []byte(key))
		if e != nil {
			return e
		}
	}
	if e = a.Store.ReplaceGarmin(encrypted); e != nil {
		return e
	}
	a.InvalidateForecast()
	a.Garmin = client
	a.lastError = ""
	a.lastErr = nil
	a.progress = ""
	return nil
}
func (a *App) StartSync() bool {
	a.mu.Lock()
	if a.busy || a.ctx.Err() != nil {
		a.mu.Unlock()
		return false
	}
	a.busy = true
	a.lastError = ""
	a.lastErr = nil
	a.progress = "Подготовка синхронизации"
	a.wg.Add(1)
	a.mu.Unlock()
	go func() {
		defer a.wg.Done()
		ctx, cancel := context.WithTimeout(a.ctx, 30*time.Minute)
		defer cancel()
		var e error
		if a.syncSlots != nil {
			a.mu.Lock()
			a.progress = "Ожидаем свободное окно загрузки"
			a.mu.Unlock()
			select {
			case a.syncSlots <- struct{}{}:
				defer func() { <-a.syncSlots }()
			case <-ctx.Done():
				e = ctx.Err()
			}
		}
		if e == nil {
			e = a.sync(ctx)
		}
		a.InvalidateForecast()
		a.mu.Lock()
		a.busy = false
		a.progress = ""
		if e != nil {
			a.lastError = e.Error()
			a.lastErr = e
			slog.Warn("synchronization failed", "error", e)
		}
		a.mu.Unlock()
	}()
	return true
}
func (a *App) SyncAndWait(ctx context.Context) error {
	started := a.StartSync()
	if !started {
		a.mu.Lock()
		busy := a.busy
		a.mu.Unlock()
		if !busy {
			return ErrCapacity
		}
	}
	timer := time.NewTicker(500 * time.Millisecond)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
			a.mu.Lock()
			done, err := !a.busy, a.lastErr
			a.mu.Unlock()
			if done {
				return err
			}
		}
	}
}
func (a *App) sync(ctx context.Context) error {
	a.apiMu.Lock()
	defer a.apiMu.Unlock()
	if a.Config.Demo {
		return a.seed()
	}
	encrypted, e := a.Store.Get("garmin_key")
	if e != nil {
		return e
	}
	if len(encrypted) == 0 {
		return errors.New("Сначала подключите Garmin в настройках")
	}
	plain, e := security.Open(a.Config.Key, encrypted)
	if e != nil {
		return errors.New("cannot decrypt Garmin key")
	}
	retryValue, e := a.Store.Get("garmin_retry_at")
	if e != nil {
		return e
	}
	if len(retryValue) > 0 {
		if until, err := time.Parse(time.RFC3339, string(retryValue)); err == nil && until.After(time.Now()) {
			return garmin.StatusError{Code: 429, RetryAt: until}
		}
	}
	settings, e := a.Store.Settings()
	if e != nil {
		return e
	}
	loc, e := time.LoadLocation(settings.Timezone)
	if e != nil {
		return e
	}
	now := time.Now().In(loc)
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	done, e := a.Store.Get("backfill_done")
	if e != nil {
		return e
	}
	start := today.AddDate(0, 0, -2)
	if len(done) == 0 {
		start = today.AddDate(0, 0, -89)
		history, e := a.Store.Get("history_start")
		if e != nil {
			return e
		}
		if len(history) > 0 {
			if first, err := time.ParseInLocation(time.DateOnly, string(history), loc); err == nil && first.Before(start) {
				start = first
			}
		}
		next, e := a.Store.Get("backfill_next")
		if e != nil {
			return e
		}
		if len(next) > 0 {
			d, e := time.ParseInLocation(time.DateOnly, string(next), loc)
			if e == nil && d.After(start) && !d.After(today) {
				start = d
			}
		}
	}
	for from := start; !from.After(today); from = from.AddDate(0, 0, 30) {
		to := from.AddDate(0, 0, 29)
		if to.After(today) {
			to = today
		}
		progress := fmt.Sprintf("Загрузка %s — %s", model.Date(from), model.Date(to))
		a.mu.Lock()
		a.progress = progress
		a.mu.Unlock()
		a.Garmin.OnRateLimit = func(delay time.Duration) {
			a.mu.Lock()
			defer a.mu.Unlock()
			if delay > 0 {
				a.progress = "Пауза по лимиту Garmin. Продолжим после " + time.Now().Add(delay).In(loc).Format("15:04:05")
			} else {
				a.progress = progress
			}
		}
		days, activities, e := a.reader().Fetch(ctx, string(plain), from, to)
		if e != nil {
			var status garmin.StatusError
			if errors.As(e, &status) && status.Code == 429 && !status.RetryAt.IsZero() {
				if saveErr := a.Store.Put("garmin_retry_at", []byte(status.RetryAt.UTC().Format(time.RFC3339))); saveErr != nil {
					return saveErr
				}
			}
			return e
		}
		if e = a.Store.Delete("garmin_retry_at"); e != nil {
			return e
		}
		if e = a.Store.Save(days, activities); e != nil {
			return e
		}
		if len(done) == 0 {
			if e = a.Store.Put("backfill_next", []byte(model.Date(to.AddDate(0, 0, 1)))); e != nil {
				return e
			}
		}
	}
	if e = a.Store.Put("backfill_done", []byte("1")); e != nil {
		return e
	}
	return a.Store.Put("last_sync", []byte(time.Now().UTC().Format(time.RFC3339)))
}
func (a *App) Range(days int) ([]model.Day, []model.Activity, error) {
	st, e := a.Store.Settings()
	if e != nil {
		return nil, nil, e
	}
	loc, e := time.LoadLocation(st.Timezone)
	if e != nil {
		return nil, nil, e
	}
	now := time.Now().In(loc)
	from, to := model.Date(now.AddDate(0, 0, 1-days)), model.Date(now)
	ds, e := a.Store.Days(from, to)
	if e != nil {
		return nil, nil, e
	}
	as, e := a.Store.Activities(from, to)
	return ds, as, e
}
func (a *App) seed() error {
	now := time.Now().In(mustLocation("Europe/Moscow"))
	days := []model.Day{}
	as := []model.Activity{}
	for i := 89; i >= 0; i-- {
		date := model.Date(now.AddDate(0, 0, -i))
		d := model.Day{Date: date, Steps: model.Ptr(float64(6200 + (i*877)%6500)), RestingHR: model.Ptr(float64(51 + i%7)), AverageHR: model.Ptr(float64(69 + i%13)), SleepSeconds: model.Ptr(float64(24500 + (i*311)%6000)), DeepSeconds: model.Ptr(5100), LightSeconds: model.Ptr(14500), REMSeconds: model.Ptr(6800), AwakeSeconds: model.Ptr(900), SleepScore: model.Ptr(float64(75 + i%20)), HRV: model.Ptr(float64(47 + i%20)), Stress: model.Ptr(float64(20 + i%25)), BodyBattery: model.Ptr(float64(45 + i%40)), Calories: model.Ptr(float64(2100 + i%5*150))}
		days = append(days, d)
		if i%3 == 0 {
			as = append(as, model.Activity{ID: "demo-" + date, Date: date, Name: "Утренний бег", Type: "running", Seconds: 2700, Meters: 6500, AverageHR: model.Ptr(143), MaxHR: model.Ptr(168)})
		}
	}
	if e := a.Store.Save(days, as); e != nil {
		return e
	}
	return a.Store.Put("last_sync", []byte(time.Now().UTC().Format(time.RFC3339)))
}
func mustLocation(name string) *time.Location {
	l, e := time.LoadLocation(name)
	if e != nil {
		panic(e)
	}
	return l
}
func (a *App) SaveSettings(st model.Settings) error {
	if _, e := time.LoadLocation(st.Timezone); e != nil {
		return errors.New("Неизвестный часовой пояс IANA")
	}
	if a.Config.Demo && st.Timezone != "Europe/Moscow" {
		return errors.New("В деморежиме используется Europe/Moscow")
	}
	if e := a.Store.SaveSettings(st); e != nil {
		return e
	}
	if a.Hub != nil {
		if err := a.Hub.Root.Store.ScheduleReport(a.Config.Owner, time.Now(), false); err != nil {
			return err
		}
	}
	a.InvalidateForecast()
	return nil
}

// JSON is used here to keep report construction independent from HTTP handlers.
func (a *App) Snapshot(days int) (map[string]any, error) {
	ds, as, e := a.Range(days)
	if e != nil {
		return nil, e
	}
	plans, e := a.Store.Plans()
	if e != nil {
		return nil, e
	}
	st, e := a.Store.Settings()
	if e != nil {
		return nil, e
	}
	status, e := a.Status()
	if e != nil {
		return nil, e
	}
	loc, e := time.LoadLocation(st.Timezone)
	if e != nil {
		return nil, e
	}
	todayDate := model.Date(time.Now().In(loc))
	recent, e := a.Store.Days(model.Date(time.Now().In(loc).AddDate(0, 0, -89)), todayDate)
	if e != nil {
		return nil, e
	}
	var today, lastSleep *model.Day
	for i := range recent {
		if recent[i].Date == todayDate {
			today = &recent[i]
		}
		if recent[i].SleepSeconds != nil {
			lastSleep = &recent[i]
		}
	}
	upcoming := []model.Plan{}
	nextDate := ""
	for _, p := range plans {
		if p.Date < todayDate || p.Completed {
			continue
		}
		if nextDate == "" {
			nextDate = p.Date
		}
		if p.Date == nextDate {
			upcoming = append(upcoming, p)
		}
	}
	published, states, e := a.PublicationStates(plans)
	if e != nil {
		return nil, e
	}
	coachLabels := map[string]string{}
	registry := a.Store
	if a.Hub != nil {
		registry = a.Hub.Root.Store
	}
	for _, p := range plans {
		if p.CoachID != "" && coachLabels[p.CoachID] == "" {
			coach, e := registry.ProfileByPublic(p.CoachID)
			if e == nil {
				label := coach.Name
				if coach.Username != "" {
					label = "@" + coach.Username
				}
				if label != "" {
					coachLabels[p.CoachID] = label
				}
			}
		}
	}
	return map[string]any{"coaches": coachLabels, "publication_states": states, "published_plans": published, "days": ds, "activities": as, "plans": plans, "summary": model.Aggregate(ds, as, days), "settings": st, "status": status, "today": today, "today_date": todayDate, "last_sleep": lastSleep, "upcoming_plans": upcoming, "watch_delivery": a.ConnectStatus()}, nil
}
