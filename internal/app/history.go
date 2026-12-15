package app

import (
	"errors"
	"g-sign/internal/model"
	"time"
)

// StartHistory reuses the bounded, resumable import job and its Garmin lock.
// A date is explicit: we do not guess the account's first day or request decades
// of daily health data automatically. Completed months survive rate limits.
func (a *App) StartHistory(date string) error {
	if a.Config.Demo {
		return errors.New("В деморежиме загрузка Garmin отключена")
	}
	st, e := a.Store.Settings()
	if e != nil {
		return e
	}
	loc, e := time.LoadLocation(st.Timezone)
	if e != nil {
		return e
	}
	start, e := time.Parse(time.DateOnly, date)
	if e != nil || start.Year() < 2000 || date > model.Date(time.Now().In(loc)) {
		return errors.New("Выберите дату с 2000 года до сегодняшнего дня")
	}
	if !a.apiMu.TryLock() {
		return ErrSyncInProgress
	}
	a.mu.Lock()
	if a.busy {
		a.mu.Unlock()
		a.apiMu.Unlock()
		return ErrSyncInProgress
	}
	key, e := a.Store.Get("garmin_key")
	if e == nil && len(key) == 0 {
		e = errors.New("Сначала подключите Garmin")
	}
	if e == nil {
		e = a.Store.ResetHistory(date)
	}
	a.mu.Unlock()
	a.apiMu.Unlock()
	if e != nil {
		return e
	}
	if !a.StartSync() {
		return ErrSyncInProgress
	}
	return nil
}
