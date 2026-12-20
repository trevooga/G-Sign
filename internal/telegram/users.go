package telegram

import (
	"context"
	"log/slog"
	"sync"
	"time"
)

// Run each due tenant once per scan. Workers immediately take the next ready
// tenant instead of leaving free slots idle until the next 30-second tick.
func (b *Bot) scheduleUsers(ctx context.Context) {
	queue := b.Hub.Root.Store
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	jobs := make(chan int64)
	var workers sync.WaitGroup
	defer func() { close(jobs); workers.Wait() }()
	var running sync.Map
	for i := 0; i < b.Hub.Workers(); i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for id := range jobs {
				if ctx.Err() == nil {
					b.runReport(ctx, id)
				}
				running.Delete(id)
			}
		}()
	}
	for ctx.Err() == nil {
		ids, err := queue.DueReports(time.Now())
		if err != nil {
			slog.Error("cannot read report queue")
		}
		for _, id := range ids {
			if _, busy := running.LoadOrStore(id, true); busy {
				continue
			}
			select {
			case <-ctx.Done():
				return
			case jobs <- id:
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (b *Bot) runReport(ctx context.Context, id int64) {
	a, release, e := b.Hub.Acquire(id)
	if e != nil {
		slog.Warn("scheduled tenant unavailable")
		return
	}
	defer release()
	worker := *b
	worker.App = a
	worker.Hub = nil
	var after time.Time
	worker.scheduled(ctx, &after)
	if ctx.Err() != nil {
		return
	}
	retry := !after.IsZero()
	if !retry {
		after = time.Now().Add(30 * time.Second)
		if settings, err := a.Store.Settings(); err == nil {
			if loc, err := time.LoadLocation(settings.Timezone); err == nil {
				now := time.Now().In(loc)
				slot, _ := Due(now)
				sent, err := a.Store.Delivered(slot)
				if err == nil && (sent || slot == "") {
					after = nextReport(now)
				}
			}
		}
	}
	if err := b.Hub.Root.Store.ScheduleReport(id, after, retry); err != nil {
		slog.Error("cannot persist report deadline")
	}
}
func nextReport(now time.Time) time.Time {
	year, month, day := now.Date()
	hour := 10
	if now.Hour() >= 23 {
		day++
	} else if now.Hour() >= 10 {
		hour = 23
	}
	return time.Date(year, month, day, hour, 0, 0, 0, now.Location())
}
