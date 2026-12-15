package workout

import (
	"bytes"
	"g-sign/internal/model"
	"github.com/muktihari/fit/decoder"
	"github.com/muktihari/fit/profile/filedef"
	"github.com/muktihari/fit/profile/typedef"
	"testing"
)

func samplePlan() model.Plan {
	return model.Plan{ID: 7, Date: "2026-12-14", Title: "200 легко, 400 с ускорением", Workout: &model.Workout{Sport: "running", Steps: []model.WorkoutStep{{Kind: "repeat", Name: "Интервалы", Repeat: model.Criterion{Type: "count", Value: 6}, Steps: []model.WorkoutStep{{Kind: "active", Duration: model.Criterion{Type: "distance", Value: 200}, Target: model.Target{Type: "hr_zone", Zone: 2}}, {Kind: "interval", Duration: model.Criterion{Type: "distance", Value: 400}, Target: model.Target{Type: "pace", Low: 240, High: 270}}}}, {Kind: "cooldown", Duration: model.Criterion{Type: "time", Value: 300}, Target: model.Target{Type: "hr_bpm", Low: 120, High: 140}}}}}
}
func TestFITWorkoutEncodesDistanceZonesPaceAndRepeat(t *testing.T) {
	b, e := Encode(samplePlan())
	if e != nil {
		t.Fatal(e)
	}
	dec := decoder.New(bytes.NewReader(b))
	if _, e = dec.CheckIntegrity(); e != nil {
		t.Fatal("FIT CRC invalid", e)
	}
	fit, e := decoder.New(bytes.NewReader(b)).Decode()
	if e != nil {
		t.Fatal(e)
	}
	w := filedef.NewWorkout(fit.Messages...)
	if w.FileId.Type != typedef.FileWorkout || w.Workout.NumValidSteps != 4 || len(w.WorkoutSteps) != 4 {
		t.Fatal("invalid workout file structure")
	}
	steps := w.WorkoutSteps
	if steps[0].DurationValue != 20000 || steps[0].TargetType != typedef.WktStepTargetHeartRate || steps[0].TargetValue != 2 {
		t.Fatal("200m HR zone step invalid")
	}
	if steps[1].DurationValue != 40000 || steps[1].CustomTargetValueLow != 3704 || steps[1].CustomTargetValueHigh != 4167 {
		t.Fatal("pace unit conversion invalid")
	}
	if steps[2].DurationType != typedef.WktStepDurationRepeatUntilStepsCmplt || steps[2].DurationValue != 0 || steps[2].TargetValue != 6 {
		t.Fatal("repeat block index invalid")
	}
	if steps[3].DurationValue != 300000 || steps[3].CustomTargetValueLow != 220 || steps[3].CustomTargetValueHigh != 240 {
		t.Fatal("time/absolute HR offset invalid")
	}
}
func TestInvalidWorkoutTargetsAndNestingAreRejected(t *testing.T) {
	p := samplePlan()
	p.Workout.Steps[0].Steps[0].Target.Zone = 9
	if ValidatePlan(p) == nil {
		t.Fatal("invalid HR zone accepted")
	}
	p = samplePlan()
	p.Workout.Steps[0].Steps[1].Target.Low = 500
	p.Workout.Steps[0].Steps[1].Target.High = 200
	if ValidatePlan(p) == nil {
		t.Fatal("reversed pace accepted")
	}
	p = samplePlan()
	p.Workout.Steps[0].Repeat.Value = 100
	if ValidatePlan(p) == nil {
		t.Fatal("repeat limit ignored")
	}
}
func TestConditionalRepeatsAndNestedIndices(t *testing.T) {
	p := samplePlan()
	p.Workout.Steps = []model.WorkoutStep{{Kind: "repeat", Repeat: model.Criterion{Type: "time", Value: 1800}, Steps: p.Workout.Steps[:1]}}
	b, e := Encode(p)
	if e != nil {
		t.Fatal(e)
	}
	fit, e := decoder.New(bytes.NewReader(b)).Decode()
	if e != nil {
		t.Fatal(e)
	}
	w := filedef.NewWorkout(fit.Messages...)
	last := w.WorkoutSteps[len(w.WorkoutSteps)-1]
	if last.DurationType != typedef.WktStepDurationRepeatUntilTime || last.DurationValue != 0 || last.TargetValue != 1800000 {
		t.Fatal("nested repeat-until time invalid")
	}
}

func TestStrengthRepetitionsAndCoachingCuesRoundTripFIT(t *testing.T) {
	p := model.Plan{Date: "2026-12-16", Title: "Силовая", Workout: &model.Workout{Sport: "training", Steps: []model.WorkoutStep{{Kind: "active", Name: "Приседания", Duration: model.Criterion{Type: "reps", Value: 12}, Target: model.Target{Type: "open"}, WeightKG: 42.5, Effort: 7, Tempo: "3–1–1", Notes: "Контроль техники"}, {Kind: "rest", Duration: model.Criterion{Type: "time", Value: 90}}}}}
	b, e := Encode(p)
	if e != nil {
		t.Fatal(e)
	}
	fit, e := decoder.New(bytes.NewReader(b)).Decode()
	if e != nil {
		t.Fatal(e)
	}
	w := filedef.NewWorkout(fit.Messages...)
	if w.Workout.Sport != typedef.SportTraining || w.WorkoutSteps[0].DurationType != typedef.WktStepDurationReps || w.WorkoutSteps[0].DurationValue != 12 {
		t.Fatal("strength sport/reps lost")
	}
	if got := w.WorkoutSteps[0].Notes; got != "Вес: 42.5 кг · RPE: 7/10 · Темп повторения: 3–1–1 · Контроль техники" {
		t.Fatalf("coaching cues lost: %q", got)
	}
	if w.WorkoutSteps[1].DurationValue != 90000 {
		t.Fatal("rest duration changed")
	}
	for _, edit := range []func(*model.WorkoutStep){func(s *model.WorkoutStep) { s.WeightKG = -1 }, func(s *model.WorkoutStep) { s.Effort = 11 }, func(s *model.WorkoutStep) { s.Tempo = "3\n1" }} {
		s := p.Workout.Steps[0]
		edit(&s)
		q := p
		q.Workout = &model.Workout{Sport: "training", Steps: []model.WorkoutStep{s}}
		if ValidatePlan(q) == nil {
			t.Fatal("invalid coaching cue accepted")
		}
	}
}
