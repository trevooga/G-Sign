// Package forecast estimates future workout duration from the user's own history.
package forecast

import (
	"g-sign/internal/model"
	"math"
	"sort"
	"strings"
	"time"
)

type History struct {
	Activities []model.Activity
	Plans      []model.Plan
	Today      *model.Day
	Details    map[string]model.Detail
	Sleeps     map[string]model.Detail
}
type Result struct {
	Available      bool     `json:"available"`
	MinSeconds     float64  `json:"min_seconds,omitempty"`
	MaxSeconds     float64  `json:"max_seconds,omitempty"`
	FinishMin      string   `json:"finish_min,omitempty"`
	FinishMax      string   `json:"finish_max,omitempty"`
	Source         string   `json:"source"`
	Samples        int      `json:"samples"`
	Battery        *float64 `json:"battery,omitempty"`
	BatteryFactor  float64  `json:"battery_factor,omitempty"`
	BatterySamples int      `json:"battery_samples"`
	BatteryNote    string   `json:"battery_note"`
	Notes          []string `json:"notes"`
}

func sportMatch(sport, activity string) bool {
	switch sport {
	case "running":
		return strings.Contains(activity, "running")
	case "cycling":
		return strings.Contains(activity, "cycling") || strings.Contains(activity, "biking")
	case "walking":
		return strings.Contains(activity, "walking")
	case "swimming":
		return strings.Contains(activity, "swimming")
	}
	return false
}
func median(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	v = append([]float64{}, v...)
	sort.Float64s(v)
	n := len(v)
	if n%2 == 1 {
		return v[n/2]
	}
	return (v[n/2-1] + v[n/2]) / 2
}
func sumDistance(ss []model.WorkoutStep) float64 {
	n := 0.0
	for _, s := range ss {
		if s.Kind == "repeat" {
			if s.Repeat.Type == "count" {
				n += sumDistance(s.Steps) * s.Repeat.Value
			}
		} else if s.Duration.Type == "distance" {
			n += s.Duration.Value
		}
	}
	return n
}

type duration struct {
	fixed, low, high float64
	ok               bool
	usedHistory      bool
}

func stepDuration(ss []model.WorkoutStep, pace, spread float64) duration {
	r := duration{ok: true}
	for _, s := range ss {
		if s.Kind == "repeat" {
			if s.Repeat.Type != "count" {
				r.ok = false
				continue
			}
			q := stepDuration(s.Steps, pace, spread)
			r.fixed += q.fixed * s.Repeat.Value
			r.low += q.low * s.Repeat.Value
			r.high += q.high * s.Repeat.Value
			r.ok = r.ok && q.ok
			r.usedHistory = r.usedHistory || q.usedHistory
			continue
		}
		switch s.Duration.Type {
		case "time":
			r.fixed += s.Duration.Value
		case "distance":
			low, high := 0.0, 0.0
			switch s.Target.Type {
			case "pace":
				low = s.Target.Low
				high = s.Target.High
			case "speed":
				low = 3600 / s.Target.High
				high = 3600 / s.Target.Low
			default:
				if pace > 0 {
					low = pace * (1 - spread)
					high = pace * (1 + spread)
					r.usedHistory = true
				}
			}
			if low <= 0 || high <= 0 {
				r.ok = false
			} else {
				r.low += s.Duration.Value / 1000 * low
				r.high += s.Duration.Value / 1000 * high
			}
		default:
			r.ok = false
		}
	}
	return r
}

// Similar plans preserve phase/target/condition order and repeat counts, while
// permitting a modest change in distance or time. Names and notes are irrelevant.
func similar(a, b []model.WorkoutStep) bool {
	if len(a) != len(b) {
		return false
	}
	for i, x := range a {
		y := b[i]
		if x.Kind != y.Kind || x.Target.Type != y.Target.Type || x.Target.Zone != y.Target.Zone {
			return false
		}
		if x.Kind == "repeat" {
			if x.Repeat.Type != "count" || y.Repeat.Type != "count" || x.Repeat.Value != y.Repeat.Value || !similar(x.Steps, y.Steps) {
				return false
			}
			continue
		}
		if x.Duration.Type != y.Duration.Type || x.Duration.Value <= 0 || y.Duration.Value/x.Duration.Value < .75 || y.Duration.Value/x.Duration.Value > 1.25 {
			return false
		}
		if x.Target.Low > 0 && (y.Target.Low/x.Target.Low < .85 || y.Target.Low/x.Target.Low > 1.15) {
			return false
		}
		if x.Target.High > 0 && (y.Target.High/x.Target.High < .85 || y.Target.High/x.Target.High > 1.15) {
			return false
		}
	}
	return true
}
func preBattery(a model.Activity, h History) *float64 {
	d, ok := h.Details[a.ID]
	if !ok || d.Start <= 0 {
		return nil
	}
	var value *float64
	latest := int64(0)
	for _, sleep := range h.Sleeps {
		for _, s := range sleep.Series {
			if s.ID != "body_battery" {
				continue
			}
			for _, p := range s.Points {
				stamp := sleep.Start + int64(p.X)
				if stamp <= d.Start && d.Start-stamp <= 6*3600 && stamp > latest && p.Y >= 0 && p.Y <= 100 {
					latest = stamp
					value = model.Ptr(p.Y)
				}
			}
		}
	}
	return value
}

// Battery adjustment is learned only from paired *pre-start* observations. Daily
// end values are never used as historical starting values (would leak the outcome).
func batteryFactor(samples [][2]float64, current float64) (float64, bool) {
	if len(samples) < 8 {
		return 1, false
	}
	mx, my := 0.0, 0.0
	for _, s := range samples {
		mx += s[0]
		my += s[1]
	}
	mx /= float64(len(samples))
	my /= float64(len(samples))
	xx, yy, xy := 0.0, 0.0, 0.0
	min, max := 100.0, 0.0
	for _, s := range samples {
		x, y := s[0]-mx, s[1]-my
		xx += x * x
		yy += y * y
		xy += x * y
		min = math.Min(min, s[0])
		max = math.Max(max, s[0])
	}
	if xx/float64(len(samples)) < 100 || yy <= 0 || xy >= 0 || xy*xy/(xx*yy) < .25 || current < min || current > max {
		return 1, false
	}
	f := math.Exp(xy / xx * (current - mx))
	return math.Max(.9, math.Min(1.1, f)), true
}
func Estimate(p model.Plan, h History, now time.Time, loc *time.Location) Result {
	r := Result{Notes: []string{"Оценка не учитывает остановки, рельеф, погоду и изменение самочувствия."}, BatteryNote: "Для поправки нужны минимум 8 сопоставимых тренировок с измерением Body Battery перед стартом."}
	today := model.Date(now.In(loc))
	if p.Completed || p.Date < today {
		r.Source = "Выполненный или прошедший план: прогноз не показывается"
		return r
	}
	var start time.Time
	if p.Time != "" {
		start, _ = time.ParseInLocation("2006-01-02 15:04", p.Date+" "+p.Time, loc)
		if !start.After(now) {
			r.Source = "Время старта уже прошло: прогноз не показывается"
			return r
		}
	}
	if p.Workout == nil {
		if p.Minutes > 0 {
			r.Available = true
			r.MinSeconds = float64(p.Minutes * 60)
			r.MaxSeconds = r.MinSeconds
			r.Source = "Указанная вами длительность"
		}
		return finish(r, start)
	}
	distance := sumDistance(p.Workout.Steps)
	activities := []model.Activity{}
	paces := []float64{}
	for _, a := range h.Activities {
		if a.Date > today || !sportMatch(p.Workout.Sport, a.Type) || a.Meters < 500 || a.Seconds < 180 {
			continue
		}
		if distance > 0 && math.Abs(a.Meters/distance-1) > .35 {
			continue
		}
		pace := a.Seconds / a.Meters * 1000
		if pace < 30 || pace > 1800 {
			continue
		}
		activities = append(activities, a)
		paces = append(paces, pace)
	}
	if len(paces) == 0 {
		for _, a := range h.Activities {
			if a.Date <= today && sportMatch(p.Workout.Sport, a.Type) && a.Meters >= 500 && a.Seconds >= 180 {
				pace := a.Seconds / a.Meters * 1000
				if pace >= 30 && pace <= 1800 {
					activities = append(activities, a)
					paces = append(paces, pace)
				}
			}
		}
	}
	pace := median(paces)
	spread := .2
	if len(paces) >= 3 {
		deviations := []float64{}
		for _, v := range paces {
			deviations = append(deviations, math.Abs(v/pace-1))
		}
		spread = math.Max(.1, math.Min(.4, median(deviations)*1.5))
	}
	d := stepDuration(p.Workout.Steps, pace, spread)
	if !d.ok {
		r.Source = "Не хватает истории темпа или у шага нет заранее известной длительности"
		if p.Minutes > 0 {
			r.Available = true
			r.MinSeconds = float64(p.Minutes*60) * .85
			r.MaxSeconds = float64(p.Minutes*60) * 1.15
			r.Source = "Приближение по вашей ожидаемой длительности"
		}
		return finish(r, start)
	}
	r.Available = true
	r.MinSeconds = d.fixed + d.low
	r.MaxSeconds = d.fixed + d.high
	r.Source = "По заданным времени и темпу отрезков"
	if d.usedHistory {
		r.Source = "По вашей истории этого вида спорта; не точный прогноз каждого интервала"
		r.Samples = len(paces)
	}
	linked := []float64{}
	matchedActivities := []model.Activity{}
	byID := map[string]model.Activity{}
	for _, a := range h.Activities {
		byID[a.ID] = a
	}
	seen := map[string]bool{}
	for _, old := range h.Plans {
		a, ok := byID[old.CompletedActivityID]
		if old.ID == p.ID || !old.Completed || !ok || seen[a.ID] || old.Workout == nil || old.Workout.Sport != p.Workout.Sport || !similar(p.Workout.Steps, old.Workout.Steps) || a.Seconds <= 0 || a.Date > today || !sportMatch(p.Workout.Sport, a.Type) {
			continue
		}
		od := stepDuration(old.Workout.Steps, pace, spread)
		oldSize := od.fixed + (od.low+od.high)/2
		newSize := d.fixed + (d.low+d.high)/2
		if !od.ok || oldSize <= 0 {
			continue
		}
		linked = append(linked, a.Seconds*newSize/oldSize)
		matchedActivities = append(matchedActivities, a)
		seen[a.ID] = true
	}
	if len(linked) > 0 && d.high > 0 {
		m := median(linked)
		r.MinSeconds = m * (1 - spread)
		r.MaxSeconds = m * (1 + spread)
		r.Source = "По выполненным планам похожей структуры, связанным с записями Garmin"
		r.Samples = len(linked)
		activities = matchedActivities
	}
	if p.Date == today && (start.IsZero() || start.Sub(now) <= 6*time.Hour) && h.Today != nil && h.Today.BodyBattery != nil {
		r.Battery = h.Today.BodyBattery
		pairs := [][2]float64{}
		for _, a := range activities {
			bb := preBattery(a, h)
			if bb != nil && a.Meters > 0 {
				pairs = append(pairs, [2]float64{*bb, math.Log(a.Seconds / a.Meters)})
			}
		}
		r.BatterySamples = len(pairs)
		if d.high == 0 {
			r.BatteryNote = "Все отрезки заданы по времени: Body Battery не меняет заданную длительность."
		} else if f, ok := batteryFactor(pairs, *r.Battery); ok {
			r.BatteryFactor = f
			r.MinSeconds = d.fixed + math.Max(0, r.MinSeconds-d.fixed)*f
			r.MaxSeconds = d.fixed + math.Max(0, r.MaxSeconds-d.fixed)*f
			r.BatteryNote = "Учтена наблюдаемая связь в вашей истории (поправка ограничена ±10%). Это корреляция, не причинный прогноз."
		}
	} else {
		r.BatteryNote = "Для другой даты или далёкого старта Body Battery заранее неизвестен; поправка не применяется."
	}
	return finish(r, start)
}
func finish(r Result, start time.Time) Result {
	if r.Available && (r.MinSeconds <= 0 || r.MaxSeconds > 30*86400 || math.IsNaN(r.MaxSeconds) || math.IsInf(r.MaxSeconds, 0)) {
		r.Available = false
		r.Source = "Проверьте длительности и количество повторений"
		r.FinishMin = ""
		r.FinishMax = ""
		return r
	}
	if r.Available && !start.IsZero() {
		r.FinishMin = start.Add(time.Duration(r.MinSeconds) * time.Second).Format(time.RFC3339)
		r.FinishMax = start.Add(time.Duration(r.MaxSeconds) * time.Second).Format(time.RFC3339)
	}
	return r
}
