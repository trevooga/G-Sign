package connect

import (
	"errors"
	"fmt"
	"g-sign/internal/model"
	"g-sign/internal/workout"
)

// Payload uses Connect DTO units, which differ from FIT raw units.
// Unsupported conditions are rejected before any remote mutation.
func Payload(p model.Plan, marker string) (map[string]any, error) {
	if e := workout.ValidatePlan(p); e != nil {
		return nil, e
	}
	if p.Workout == nil {
		return nil, errors.New("Добавьте шаги тренировки перед отправкой")
	}
	sports := map[string]struct {
		ID  int
		Key string
	}{"running": {1, "running"}, "cycling": {2, "cycling"}, "generic": {3, "other"}}
	sport, ok := sports[p.Workout.Sport]
	if !ok {
		return nil, errors.New("Отправка Connect пока поддерживает бег, велосипед и «Другая». Для остальных видов доступен FIT")
	}
	st := map[string]any{"sportTypeId": sport.ID, "sportTypeKey": sport.Key}
	order := 0
	var steps func([]model.WorkoutStep) ([]any, error)
	steps = func(ss []model.WorkoutStep) ([]any, error) {
		out := []any{}
		for _, s := range ss {
			order++
			n := order
			if s.Kind == "repeat" {
				if s.Repeat.Type != "count" {
					return nil, errors.New("Для отправки Connect используйте повторение по количеству; другие условия доступны в FIT")
				}
				child, e := steps(s.Steps)
				if e != nil {
					return nil, e
				}
				out = append(out, map[string]any{"type": "RepeatGroupDTO", "stepOrder": n, "stepType": map[string]any{"stepTypeId": 6, "stepTypeKey": "repeat"}, "numberOfIterations": s.Repeat.Value, "workoutSteps": child, "endCondition": map[string]any{"conditionTypeId": 7, "conditionTypeKey": "iterations"}, "endConditionValue": s.Repeat.Value, "smartRepeat": false})
				continue
			}
			kinds := map[string]int{"warmup": 1, "cooldown": 2, "active": 3, "interval": 3, "recovery": 4, "rest": 5}
			kind := s.Kind
			if kind == "active" {
				kind = "interval"
			}
			conditions := map[string]struct {
				ID  int
				Key string
			}{"lap": {1, "lap.button"}, "time": {2, "time"}, "distance": {3, "distance"}, "calories": {4, "calories"}, "reps": {10, "reps"}}
			c, ok := conditions[s.Duration.Type]
			if !ok {
				return nil, errors.New("Для отправки Connect выберите окончание по времени, расстоянию, калориям, повторениям или LAP. Пороговые условия доступны в FIT")
			}
			d := map[string]any{"type": "ExecutableStepDTO", "stepOrder": n, "stepType": map[string]any{"stepTypeId": kinds[s.Kind], "stepTypeKey": kind}, "endCondition": map[string]any{"conditionTypeId": c.ID, "conditionTypeKey": c.Key}, "endConditionValue": s.Duration.Value, "description": s.Name + " " + workout.StepNotes(s), "targetType": map[string]any{"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target"}}
			t := s.Target
			id := 1
			key := "no.target"
			lo, hi := t.Low, t.High
			switch t.Type {
			case "", "open":
			case "hr_zone", "hr_bpm":
				id = 4
				key = "heart.rate.zone"
			case "power_zone", "power_watts":
				id = 2
				key = "power.zone"
			case "pace":
				id = 6
				key = "pace.zone"
				lo, hi = 1000/t.High, 1000/t.Low
			case "speed":
				id = 5
				key = "speed.zone"
				lo, hi = lo/3.6, hi/3.6
			case "cadence":
				id = 3
				key = "cadence"
			default:
				return nil, fmt.Errorf("Цель %s пока доступна только в FIT; для Connect выберите абсолютный диапазон или зону", t.Type)
			}
			d["targetType"] = map[string]any{"workoutTargetTypeId": id, "workoutTargetTypeKey": key}
			if t.Type == "hr_zone" || t.Type == "power_zone" {
				d["zoneNumber"] = t.Zone
			} else if id != 1 {
				d["targetValueOne"] = lo
				d["targetValueTwo"] = hi
			}
			out = append(out, d)
		}
		return out, nil
	}
	ss, e := steps(p.Workout.Steps)
	if e != nil {
		return nil, e
	}
	return map[string]any{"workoutName": p.Title, "description": marker + "\n" + p.Notes, "sportType": st, "estimatedDurationInSecs": p.Minutes * 60, "workoutSegments": []any{map[string]any{"segmentOrder": 1, "sportType": st, "workoutSteps": ss}}}, nil
}
