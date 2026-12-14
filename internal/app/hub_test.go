package app

import (
	"errors"
	"g-sign/internal/model"
	"testing"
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
