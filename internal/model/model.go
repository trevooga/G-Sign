package model

import "time"

type Day struct {
	Date         string   `json:"date"`
	Steps        *float64 `json:"steps"`
	RestingHR    *float64 `json:"resting_hr"`
	AverageHR    *float64 `json:"average_hr"`
	SleepSeconds *float64 `json:"sleep_seconds"`
	DeepSeconds  *float64 `json:"deep_seconds"`
	LightSeconds *float64 `json:"light_seconds"`
	REMSeconds   *float64 `json:"rem_seconds"`
	AwakeSeconds *float64 `json:"awake_seconds"`
	SleepScore   *float64 `json:"sleep_score"`
	HRV          *float64 `json:"hrv"`
	Stress       *float64 `json:"stress"`
	BodyBattery  *float64 `json:"body_battery"`
	Calories     *float64 `json:"calories"`
}
type Activity struct {
	ID        string   `json:"id"`
	Date      string   `json:"date"`
	Name      string   `json:"name"`
	Type      string   `json:"type"`
	Seconds   float64  `json:"seconds"`
	Meters    float64  `json:"meters"`
	AverageHR *float64 `json:"average_hr"`
	MaxHR     *float64 `json:"max_hr"`
}
type Plan struct {
	Version             int64    `json:"version"`
	Kind                string   `json:"kind,omitempty"`
	CoachID             string   `json:"coach_id,omitempty"`
	AssignmentID        int64    `json:"assignment_id,omitempty"`
	Completed           bool     `json:"completed,omitempty"`
	CompletedActivityID string   `json:"completed_activity_id,omitempty"`
	Time                string   `json:"time,omitempty"`
	Workout             *Workout `json:"workout,omitempty"`
	ID                  int64    `json:"id"`
	Date                string   `json:"date"`
	Title               string   `json:"title"`
	Minutes             int      `json:"minutes"`
	Notes               string   `json:"notes"`
}
type Settings struct {
	Timezone      string `json:"timezone"`
	Notifications bool   `json:"notifications"`
}
type Summary struct {
	Calories        *float64 `json:"calories"`
	Days            int      `json:"days"`
	MeasuredDays    int      `json:"measured_days"`
	Steps           *float64 `json:"steps"`
	RestingHR       *float64 `json:"resting_hr"`
	AverageHR       *float64 `json:"average_hr"`
	TrainingHR      *float64 `json:"training_hr"`
	SleepSeconds    *float64 `json:"sleep_seconds"`
	HRV             *float64 `json:"hrv"`
	Stress          *float64 `json:"stress"`
	Activities      int      `json:"activities"`
	TrainingSeconds float64  `json:"training_seconds"`
	Distance        float64  `json:"distance"`
}

func Ptr(v float64) *float64 { return &v }
func Mean(values []*float64) *float64 {
	var sum float64
	n := 0
	for _, v := range values {
		if v != nil {
			sum += *v
			n++
		}
	}
	if n == 0 {
		return nil
	}
	return Ptr(sum / float64(n))
}
func Aggregate(days []Day, activities []Activity, period int) Summary {
	s := Summary{Days: period, MeasuredDays: len(days), Activities: len(activities)}
	var rest, hr, sleep, hrv, stress []*float64
	for _, d := range days {
		if d.Steps != nil {
			if s.Steps == nil {
				s.Steps = Ptr(0)
			}
			*s.Steps += *d.Steps
		}
		if d.Calories != nil {
			if s.Calories == nil {
				s.Calories = Ptr(0)
			}
			*s.Calories += *d.Calories
		}
		rest = append(rest, d.RestingHR)
		hr = append(hr, d.AverageHR)
		sleep = append(sleep, d.SleepSeconds)
		hrv = append(hrv, d.HRV)
		stress = append(stress, d.Stress)
	}
	s.RestingHR = Mean(rest)
	s.AverageHR = Mean(hr)
	s.SleepSeconds = Mean(sleep)
	s.HRV = Mean(hrv)
	s.Stress = Mean(stress)
	var weighted, seconds float64
	for _, a := range activities {
		s.TrainingSeconds += a.Seconds
		s.Distance += a.Meters
		if a.AverageHR != nil && a.Seconds > 0 {
			weighted += *a.AverageHR * a.Seconds
			seconds += a.Seconds
		}
	}
	if seconds > 0 {
		s.TrainingHR = Ptr(weighted / seconds)
	}
	return s
}
func Date(t time.Time) string { return t.Format(time.DateOnly) }
