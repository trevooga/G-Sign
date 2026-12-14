package telegram

import (
	"context"
	"sync"
	"time"
)

// A slow Garmin account cannot block the other users' scheduled reports.
func (b *Bot) scheduleUsers(ctx context.Context) {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	slots := make(chan struct{}, 2)
	running := map[int64]bool{}
	retry := map[int64]time.Time{}
	var mu sync.Mutex
	var jobs sync.WaitGroup
	defer jobs.Wait()
	cursor := 0
	scan := func() {
		ids, e := b.Hub.UserIDs()
		if e != nil {
			return
		}
		for n := 0; n < len(ids); n++ {
			idx := cursor % len(ids)
			id := ids[idx]
			mu.Lock()
			skip := running[id] || time.Now().Before(retry[id])
			mu.Unlock()
			if skip {
				cursor = (idx + 1) % len(ids)
				continue
			}
			select {
			case slots <- struct{}{}:
			default:
				return
			}
			mu.Lock()
			cursor = (idx + 1) % len(ids)
			running[id] = true
			after := retry[id]
			mu.Unlock()
			jobs.Add(1)
			go func(uid int64, after time.Time) {
				defer jobs.Done()
				defer func() { <-slots; mu.Lock(); running[uid] = false; retry[uid] = after; mu.Unlock() }()
				a, release, e := b.Hub.Acquire(uid)
				if e != nil {
					return
				}
				defer release()
				copy := *b
				copy.App = a
				copy.Hub = nil
				copy.scheduled(ctx, &after)
			}(id, after)
		}
	}
	for {
		scan()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
