package store

import (
	"database/sql"
	"g-sign/internal/model"
	"path/filepath"
	"testing"
	"time"
)

func TestDurabilityUpsertAndDisconnect(t *testing.T) {
	path := filepath.Join(t.TempDir(), "db.sqlite")
	s, e := Open(path)
	if e != nil {
		t.Fatal(e)
	}
	if e = s.ReplaceGarmin([]byte("encrypted-key")); e != nil {
		t.Fatal(e)
	}
	for i := 1; i <= 2; i++ {
		if e = s.Save([]model.Day{{Date: "2026-12-13", Steps: model.Ptr(float64(i * 100))}}, []model.Activity{{ID: "100", Date: "2026-12-13", Seconds: float64(i * 60)}}); e != nil {
			t.Fatal(e)
		}
	}
	if _, e = s.AddPlan(model.Plan{Date: "2026-12-14", Title: "Run", Minutes: 40}); e != nil {
		t.Fatal(e)
	}
	if e = s.MarkDelivered("2026-12-13/10"); e != nil {
		t.Fatal(e)
	}
	s.Close()
	s, e = Open(path)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	days, e := s.Days("2026-12-01", "2026-12-31")
	if e != nil || len(days) != 1 || *days[0].Steps != 200 {
		t.Fatal("upsert/durability failed", e, days)
	}
	as, e := s.Activities("2026-12-01", "2026-12-31")
	if e != nil || len(as) != 1 || as[0].Seconds != 120 {
		t.Fatal("activity duplicate")
	}
	if ok, e := s.Delivered("2026-12-13/10"); e != nil || !ok {
		t.Fatal("delivery persistence failed")
	}
	if e = s.ReplaceGarmin(nil); e != nil {
		t.Fatal(e)
	}
	days, _ = s.Days("2026-01-01", "2026-12-31")
	plans, _ := s.Plans()
	key, _ := s.Get("garmin_key")
	if len(days) != 0 || len(plans) != 1 || len(key) != 0 {
		t.Fatal("disconnect did not clear only Garmin account data")
	}
}

func TestLegacyPlanMigrationAndStructuredPlanRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, e := sql.Open("sqlite3", path)
	if e != nil {
		t.Fatal(e)
	}
	_, e = db.Exec("CREATE TABLE plans (id INTEGER PRIMARY KEY AUTOINCREMENT,date TEXT NOT NULL,title TEXT NOT NULL,minutes INTEGER NOT NULL,notes TEXT NOT NULL); INSERT INTO plans(date,title,minutes,notes) VALUES('2026-12-15','Existing',45,'original')")
	db.Close()
	if e != nil {
		t.Fatal(e)
	}
	s, e := Open(path)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	plans, e := s.Plans()
	if e != nil || len(plans) != 1 || plans[0].Title != "Existing" || plans[0].Minutes != 45 || plans[0].Workout != nil {
		t.Fatal("legacy plan lost", e)
	}
	p := plans[0]
	p.Time = "19:30"
	p.Workout = &model.Workout{Sport: "running", Steps: []model.WorkoutStep{{Kind: "active", Duration: model.Criterion{Type: "distance", Value: 200}, Target: model.Target{Type: "hr_zone", Zone: 2}}}}
	if e = s.UpdatePlan(p); e != nil {
		t.Fatal(e)
	}
	read, e := s.Plan(p.ID)
	if e != nil || read.Workout == nil || read.Time != "19:30" || read.Workout.Steps[0].Duration.Value != 200 {
		t.Fatal("structured plan not preserved", e)
	}
	if e = s.Put("sleep_detail:2026-12-13", []byte("old account cache")); e != nil {
		t.Fatal(e)
	}
	if e = s.ReplaceGarmin(nil); e != nil {
		t.Fatal(e)
	}
	cache, e := s.Get("sleep_detail:2026-12-13")
	if e != nil || len(cache) != 0 {
		t.Fatal("previous Garmin account's detail cache retained")
	}
	read, e = s.Plan(p.ID)
	if e != nil || read.Workout == nil {
		t.Fatal("Garmin disconnect deleted plan")
	}
}

func TestActivityCursorAndFeedbackIsolation(t *testing.T) {
	s, e := Open(filepath.Join(t.TempDir(), "history.db"))
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	if e = s.Save(nil, []model.Activity{{ID: "a", Date: "2026-01-01"}, {ID: "b", Date: "2026-01-01"}, {ID: "c", Date: "2026-01-02"}}); e != nil {
		t.Fatal(e)
	}
	first, e := s.ActivityPage("", "", 2)
	if e != nil || len(first) != 2 || first[1].ID != "b" {
		t.Fatal(first, e)
	}
	next, e := s.ActivityPage(first[1].Date, first[1].ID, 2)
	if e != nil || len(next) != 1 || next[0].ID != "a" {
		t.Fatal(next, e)
	}
	for _, owner := range []int64{1, 2} {
		for _, id := range []string{"a", "c"} {
			if e = s.SaveFeedback(owner, model.Feedback{ActivityID: id, Effort: int(owner)}); e != nil {
				t.Fatal(e)
			}
		}
	}
	f, e := s.PageFeedback(1, next)
	if e != nil || len(f) != 1 || f[0].ActivityID != "a" || f[0].Effort != 1 {
		t.Fatal(f, e)
	}
}

func TestReportQueueSurvivesReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "jobs.db")
	s, e := Open(path)
	if e != nil {
		t.Fatal(e)
	}
	if e = s.RegisterUser(7); e != nil {
		t.Fatal(e)
	}
	next := time.Unix(500, 0)
	if e = s.ScheduleReport(7, next, true); e != nil {
		t.Fatal(e)
	}
	s.Close()
	s, e = Open(path)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	if e = s.SeedReports(); e != nil {
		t.Fatal(e)
	}
	if ids, e := s.DueReports(next.Add(-time.Second)); e != nil || len(ids) != 0 {
		t.Fatal(ids, e)
	}
	if ids, e := s.DueReports(next); e != nil || len(ids) != 1 || ids[0] != 7 {
		t.Fatal(ids, e)
	}
}
