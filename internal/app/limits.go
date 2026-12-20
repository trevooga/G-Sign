package app

import (
	"sync"
	"time"
)

// The keys are registered ServeMux patterns, never user-supplied paths.
var perMinute = map[string]int{
	"POST /api/connect/publications/{ref}/verify": 12,
	"POST /api/connect/login":                     10, "PUT /api/garmin-key": 10,
	"POST /api/sync": 12, "POST /api/history": 8,
	"POST /api/plans/{id}/send": 20, "POST /api/plans/{id}/fit-message": 20,
	"POST /api/coaching/invitations": 20, "POST /api/coaching/relationships/{id}/assignments": 60,
	"GET /api/coaching/relationships/{id}/activities/{activity}/detail": 60,
	"GET /api/activities/{id}/detail":                                   60,
}

type requestLimits struct {
	mu   sync.Mutex
	hits map[string][]time.Time
}

func (a *App) AllowRequest(pattern string, now time.Time) bool {
	limit := perMinute[pattern]
	if limit == 0 {
		return true
	}
	l := &a.limits
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.hits == nil {
		l.hits = make(map[string][]time.Time)
	}
	hits := l.hits[pattern]
	for len(hits) > 0 && now.Sub(hits[0]) >= time.Minute {
		hits = hits[1:]
	}
	if len(hits) >= limit {
		return false
	}
	l.hits[pattern] = append(hits, now)
	return true
}
