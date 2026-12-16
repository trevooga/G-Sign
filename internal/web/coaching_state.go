package web

import (
	"database/sql"
	"errors"
	"g-sign/internal/app"
	"g-sign/internal/model"
	"net/http"
)

// Only the relationship participants call this after the shared ACL check.
// Local plan changes are durable events; a digest also recognizes old edits.
func assignmentState(athlete *app.App, item *model.Assignment) error {
	id, e := athlete.Store.AssignmentPlan(item.ID)
	if e != nil {
		return e
	}
	if id == 0 {
		id = item.PlanID
	}
	item.PlanID = id
	item.ClientChange, item.ClientChangedAt, e = athlete.Store.AssignmentChange(item.ID)
	if e != nil {
		return e
	}
	if id == 0 {
		return nil
	}
	p, e := athlete.Store.Plan(id)
	if errors.Is(e, sql.ErrNoRows) {
		item.ClientState = "deleted"
		return nil
	}
	if e != nil {
		return e
	}
	item.Completed = p.Completed
	if p.AssignmentID != item.ID {
		item.ClientState = "replaced"
		return nil
	}
	before, e := model.PlanDigest(item.Plan)
	if e != nil {
		return e
	}
	after, e := model.PlanDigest(p)
	if e != nil {
		return e
	}
	item.ClientState = "original"
	if before != after {
		item.ClientState = "modified"
	}
	return nil
}

// Serialize local edits with athlete acceptance of a replacement.
func planWrite(a *app.App, fn http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if a.Hub != nil {
			a.Hub.CoachingMu.Lock()
			defer a.Hub.CoachingMu.Unlock()
		}
		fn(w, r)
	}
}
