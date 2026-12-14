package model

import "testing"

func TestAggregationMissingAndDurationWeights(t *testing.T) {
	s := Aggregate([]Day{{RestingHR: Ptr(50), SleepSeconds: Ptr(27000), Steps: Ptr(0)}, {RestingHR: nil, Steps: Ptr(8000)}}, []Activity{{AverageHR: Ptr(100), Seconds: 600, Meters: 1000}, {AverageHR: Ptr(160), Seconds: 1800, Meters: 4000}, {AverageHR: nil, Seconds: 900}}, 7)
	if s.RestingHR == nil || *s.RestingHR != 50 || s.SleepSeconds == nil || *s.SleepSeconds != 27000 {
		t.Fatal("missing data treated as zero")
	}
	if s.TrainingHR == nil || *s.TrainingHR != 145 {
		t.Fatalf("incorrect weighted HR: %v", s.TrainingHR)
	}
	if s.Steps == nil || *s.Steps != 8000 || s.Distance != 5000 || s.TrainingSeconds != 3300 || s.Activities != 3 || s.MeasuredDays != 2 {
		t.Fatalf("unexpected summary: %+v", s)
	}
	empty := Aggregate(nil, nil, 30)
	if empty.Steps != nil || empty.Calories != nil || empty.AverageHR != nil || empty.TrainingHR != nil || empty.SleepSeconds != nil {
		t.Fatal("missing readings invented")
	}
}
