package connect

import (
	"g-sign/internal/model"
	"math"
	"testing"
)

func TestConnectUnitsAndNestedIntervals(t *testing.T) {
	p := model.Plan{Date: "2026-12-15", Title: "Intervals", Workout: &model.Workout{Sport: "running", Steps: []model.WorkoutStep{{Kind: "repeat", Repeat: model.Criterion{Type: "count", Value: 6}, Steps: []model.WorkoutStep{{Kind: "active", Duration: model.Criterion{Type: "distance", Value: 200}, Target: model.Target{Type: "hr_zone", Zone: 2}}, {Kind: "interval", Duration: model.Criterion{Type: "distance", Value: 400}, Target: model.Target{Type: "pace", Low: 240, High: 270}}}}}}}
	x, e := Payload(p, "marker")
	if e != nil {
		t.Fatal(e)
	}
	seg := x["workoutSegments"].([]any)[0].(map[string]any)
	repeat := seg["workoutSteps"].([]any)[0].(map[string]any)
	if repeat["numberOfIterations"] != float64(6) {
		t.Fatal("repeat lost")
	}
	ss := repeat["workoutSteps"].([]any)
	easy := ss[0].(map[string]any)
	fast := ss[1].(map[string]any)
	if easy["endConditionValue"] != float64(200) || easy["zoneNumber"] != 2 {
		t.Fatal("distance/zone changed")
	}
	if math.Abs(fast["targetValueOne"].(float64)-1000.0/270) > 1e-8 || math.Abs(fast["targetValueTwo"].(float64)-1000.0/240) > 1e-8 {
		t.Fatal("pace range inversion or FIT units used")
	}
	p.Workout.Steps[0].Steps[0].Target.Type = "hr_percent"
	if _, e = Payload(p, "marker"); e == nil {
		t.Fatal("unsupported target silently changed")
	}
}

func TestCoachingCuesArePortableConnectInstructions(t *testing.T) {
	p := model.Plan{Date: "2026-12-16", Title: "Ride", Workout: &model.Workout{Sport: "cycling", Steps: []model.WorkoutStep{{Kind: "active", Duration: model.Criterion{Type: "time", Value: 600}, Target: model.Target{Type: "power_watts", Low: 180, High: 200}, Effort: 6, Notes: "Ровный темп"}}}}
	payload, e := Payload(p, "marker")
	if e != nil {
		t.Fatal(e)
	}
	s := payload["workoutSegments"].([]any)[0].(map[string]any)["workoutSteps"].([]any)[0].(map[string]any)
	if s["description"] != " RPE: 6/10 · Ровный темп" || s["targetValueOne"] != float64(180) {
		t.Fatalf("instructions or native power target lost: %#v", s)
	}
}
