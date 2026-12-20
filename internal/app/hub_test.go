package app

import (
	"errors"
	"g-sign/internal/model"
	"testing"
	"time"
)

func TestTenantEvictionPreservesDataAndActiveLeases(t *testing.T) {
	root := connectApp(t)
	root.Config.Public = true
	root.Config.Owner = 42
	h, e := NewHub(root)
	if e != nil {
		t.Fatal(e)
	}
	defer h.Close()
	h.max = 2
	a, done, e := h.Acquire(11)
	if e != nil {
		t.Fatal(e)
	}
	a.Store.AddPlan(model.Plan{Date: "2026-12-20", Title: "kept", Minutes: 20})
	done()
	done()
	_, doneB, e := h.Acquire(12)
	if e != nil {
		t.Fatal(e)
	}
	if _, _, e = h.Acquire(11); !errors.Is(e, ErrCapacity) {
		t.Fatal("active tenant was evicted", e)
	}
	doneB()
	a, done, e = h.Acquire(11)
	if e != nil {
		t.Fatal(e)
	}
	defer done()
	plans, e := a.Store.Plans()
	if e != nil || len(plans) != 1 || plans[0].Title != "kept" {
		t.Fatal("eviction lost data", e)
	}
	root.Config.Public = false
	if _, _, e = h.Acquire(13); !errors.Is(e, ErrAccess) {
		t.Fatal("private mode bypass")
	}
}

func TestRecoverAcceptedPlanAfterInboxFailure(t *testing.T) {
	root := connectApp(t)
	root.Config.Public = true
	root.Config.Owner = 42
	h, e := NewHub(root)
	if e != nil {
		t.Fatal(e)
	}
	defer h.Close()
	rid, e := root.Store.Invite(42, 99)
	if e != nil {
		t.Fatal(e)
	}
	if e = root.Store.ChangeRelationship(rid, 99, true); e != nil {
		t.Fatal(e)
	}
	id, e := root.Store.AddAssignment(model.Assignment{RelationID: rid, SenderID: 42})
	if e != nil {
		t.Fatal(e)
	}
	a, done, e := h.Acquire(99)
	if e != nil {
		t.Fatal(e)
	}
	pid, e := a.Store.ImportAssignment(id, model.Plan{AssignmentID: id}, 0, nil)
	done()
	if e != nil {
		t.Fatal(e)
	}
	if e = h.Close(); e != nil {
		t.Fatal(e)
	}
	restarted, e := NewHub(root)
	if e != nil {
		t.Fatal(e)
	}
	defer restarted.Close()
	item, e := root.Store.Assignment(id)
	if e != nil || item.Status != "accepted" || item.PlanID != pid {
		t.Fatal(item, e)
	}
	if e = restarted.RecoverImports(rid); e != nil {
		t.Fatal(e)
	}
	if e = root.Store.DecideAssignment(id, "declined", 0); e == nil {
		t.Fatal("overwrote a committed decision")
	}
}

func TestLimitsArePerTenantAndExpire(t *testing.T) {
	a, b := &App{}, &App{}
	now := time.Now()
	for i := 0; i < 10; i++ {
		if !a.AllowRequest("POST /api/connect/login", now) {
			t.Fatal(i)
		}
	}
	if a.AllowRequest("POST /api/connect/login", now) || !b.AllowRequest("POST /api/connect/login", now) || !a.AllowRequest("POST /api/connect/login", now.Add(time.Minute)) {
		t.Fatal("request limits")
	}
}
