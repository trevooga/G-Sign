package store

import (
	"g-sign/internal/model"
	"path/filepath"
	"testing"
)

func TestAssignmentChangesSurviveReopenAndIgnoreCompletion(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.db")
	s, e := Open(path)
	if e != nil {
		t.Fatal(e)
	}
	p := model.Plan{Date: "2026-12-20", Title: "Coach plan", Minutes: 30, AssignmentID: 77, CoachID: "coach"}
	id, e := s.ImportAssignment(77, p, 0)
	if e != nil {
		t.Fatal(e)
	}
	p, e = s.Plan(id)
	if e != nil {
		t.Fatal(e)
	}
	p.Completed = true
	p.CompletedActivityID = "100"
	if e = s.UpdatePlan(p); e != nil {
		t.Fatal(e)
	}
	kind, _, e := s.AssignmentChange(77)
	if e != nil || kind != "" {
		t.Fatal("completion counted as content change", kind, e)
	}
	p.Title = "Athlete edit"
	if e = s.UpdatePlan(p); e != nil {
		t.Fatal(e)
	}
	s.Close()
	s, e = Open(path)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	kind, at, e := s.AssignmentChange(77)
	if e != nil || kind != "modified" || at == "" {
		t.Fatal("edit event lost", kind, at, e)
	}
	if e = s.DeletePlan(id); e != nil {
		t.Fatal(e)
	}
	kind, at, e = s.AssignmentChange(77)
	if e != nil || kind != "deleted" || at == "" {
		t.Fatal("deletion tombstone missing", kind, at, e)
	}
}
