package forecast

import (
	"g-sign/internal/model"
	"math"
	"testing"
	"time"
)

func fixture() (model.Plan, time.Time, *time.Location) {
	loc := time.FixedZone("Moscow", 10800)
	now := time.Date(2026, 12, 14, 9, 0, 0, 0, loc)
	p := model.Plan{Date: "2026-12-14", Time: "10:00", Title: "run", Workout: &model.Workout{Sport: "running", Steps: []model.WorkoutStep{{Kind: "warmup", Duration: model.Criterion{Type: "time", Value: 600}}, {Kind: "active", Duration: model.Criterion{Type: "distance", Value: 5000}, Target: model.Target{Type: "pace", Low: 300, High: 360}}}}}
	return p, now, loc
}
func TestTargetUnitsFinishAndCompletedSuppression(t *testing.T) {
	p, now, loc := fixture()
	r := Estimate(p, History{}, now, loc)
	if !r.Available || r.MinSeconds != 2100 || r.MaxSeconds != 2400 || r.FinishMin != "2026-12-14T10:35:00+03:00" {
		t.Fatal(r)
	}
	p.Completed = true
	if Estimate(p, History{}, now, loc).Available {
		t.Fatal("completed plan forecasted")
	}
	p.Completed = false
	p.Date = "2026-12-13"
	if Estimate(p, History{}, now, loc).Available {
		t.Fatal("past plan forecasted")
	}
}
func TestOwnHistoryAndMatchedPlans(t *testing.T) {
	p, now, loc := fixture()
	p.ID = 10
	p.Workout.Steps[1].Target = model.Target{Type: "hr_zone", Zone: 2}
	old := p
	old.ID = 9
	old.Date = "2026-12-10"
	old.Completed = true
	old.CompletedActivityID = "x"
	h := History{Activities: []model.Activity{{ID: "x", Date: old.Date, Type: "running", Meters: 5000, Seconds: 2400}}, Plans: []model.Plan{old}}
	r := Estimate(p, h, now, loc)
	if !r.Available || r.Samples != 1 || r.MinSeconds != 1920 || r.MaxSeconds != 2880 {
		t.Fatal(r)
	}
	h.Activities[0].Type = "cycling"
	r = Estimate(p, h, now, loc)
	if r.Available {
		t.Fatal("different sport used as run history")
	}
}
func TestBatteryRequiresPreStartDataAndEnoughEvidence(t *testing.T) {
	p, now, loc := fixture()
	h := History{Today: &model.Day{BodyBattery: model.Ptr(15)}}
	r := Estimate(p, h, now, loc)
	if r.BatteryFactor != 0 || r.BatterySamples != 0 || r.MinSeconds != 2100 {
		t.Fatal("made up BB penalty", r)
	}
	if _, ok := batteryFactor([][2]float64{{20, math.Log(500)}, {80, math.Log(300)}}, 50); ok {
		t.Fatal("tiny sample used")
	}
	samples := [][2]float64{}
	for x := 20.0; x <= 90; x += 10 {
		samples = append(samples, [2]float64{x, math.Log(400) - x*.003})
	}
	f, ok := batteryFactor(samples, 80)
	if !ok || f < .9 || f >= 1 {
		t.Fatal(f, ok)
	}
	a := model.Activity{ID: "a"}
	h.Details = map[string]model.Detail{"a": {Start: 100000}}
	h.Sleeps = map[string]model.Detail{"n": {Start: 99900, Series: []model.Series{{ID: "body_battery", Points: []model.Point{{X: 200, Y: 10}, {X: 0, Y: 60}}}}}}
	if v := preBattery(a, h); v == nil || *v != 60 {
		t.Fatal("post-start reading leaked into forecast")
	}
}
