package web

import (
	"database/sql"
	"errors"
	"g-sign/internal/app"
	"g-sign/internal/model"
	"g-sign/internal/store"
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
func prepareAssignment(s *store.Store, athlete *app.App, item model.Assignment, coach model.Profile, restore bool) (int64, error) {
	if e := assignmentState(athlete, &item); e != nil {
		return 0, e
	}
	if item.Completed {
		return 0, errors.New("Тренировка уже выполнена. Создайте новое назначение")
	}
	p := item.Plan
	p.CoachID = coach.PublicID
	p.AssignmentID = item.ID
	var id int64
	var e error
	if restore {
		id, e = athlete.Store.RestoreAssignment(item.ID, p)
	} else if item.PlanID > 0 {
		id = item.PlanID
	} else {
		id, e = athlete.Store.ImportAssignment(item.ID, p, item.ReplacesPlanID)
	}
	if e != nil {
		return 0, e
	}
	if e = s.AssignPlan(item.ID, id); e != nil {
		return 0, e
	}
	athlete.InvalidateForecast()
	return id, nil
}

// Plan writes and explicit sends share the relationship lock. A client edit
// cannot race the coach's state check and silently change the payload in flight.
func planWrite(a *app.App, fn http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if a.Hub != nil {
			a.Hub.CoachingMu.Lock()
			defer a.Hub.CoachingMu.Unlock()
		}
		fn(w, r)
	}
}
