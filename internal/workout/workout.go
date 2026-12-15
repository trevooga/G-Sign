// Package workout validates structured plans and encodes Garmin FIT workouts.
package workout

import (
	"bytes"
	"errors"
	"fmt"
	"g-sign/internal/model"
	"github.com/muktihari/fit/encoder"
	"github.com/muktihari/fit/profile/filedef"
	"github.com/muktihari/fit/profile/mesgdef"
	"github.com/muktihari/fit/profile/typedef"
	"hash/crc32"
	"math"
	"strings"
	"time"
	"unicode/utf8"
)

func validNumber(v float64, min, max float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v >= min && v <= max
}
func ValidatePlan(p model.Plan) error {
	if p.Kind != "" && p.Kind != "workout" && p.Kind != "race" {
		return errors.New("Неизвестный тип события")
	}
	if _, e := time.Parse(time.DateOnly, p.Date); e != nil {
		return errors.New("Укажите дату тренировки")
	}
	if p.Time != "" {
		if _, e := time.Parse("15:04", p.Time); e != nil {
			return errors.New("Время тренировки должно быть в формате ЧЧ:ММ")
		}
	}
	if strings.TrimSpace(p.Title) == "" || utf8.RuneCountInString(p.Title) > 120 || utf8.RuneCountInString(p.Notes) > 2000 {
		return errors.New("Название: 1–120 символов; заметки: до 2000 символов")
	}
	if p.Workout == nil {
		if p.Minutes < 1 || p.Minutes > 1440 {
			return errors.New("Укажите длительность 1–1440 минут")
		}
		return nil
	}
	if p.Minutes < 0 || p.Minutes > 1440 {
		return errors.New("Длительность плана: 0–1440 минут")
	}
	w := p.Workout
	switch w.Sport {
	case "running", "cycling", "swimming", "training", "walking", "generic":
	default:
		return errors.New("Неизвестный вид спорта")
	}
	if w.PoolLength != 0 && !validNumber(w.PoolLength, 1, 150) {
		return errors.New("Длина бассейна: 1–150 м")
	}
	count := 0
	var walk func([]model.WorkoutStep, int) (int, error)
	walk = func(steps []model.WorkoutStep, depth int) (int, error) {
		if len(steps) == 0 || depth > 4 {
			return 0, errors.New("Добавьте шаги; глубина повторений не более 4")
		}
		executed := 0
		for _, s := range steps {
			count++
			if count > 100 {
				return 0, errors.New("В тренировке допускается не более 100 шагов, включая блоки повторений")
			}
			if utf8.RuneCountInString(s.Name) > 80 || utf8.RuneCountInString(s.Notes) > 500 {
				return 0, errors.New("Название шага: до 80 символов; заметки: до 500")
			}
			if !validNumber(s.WeightKG, 0, 1000) || s.Effort < 0 || s.Effort > 10 || utf8.RuneCountInString(s.Tempo) > 40 || strings.ContainsAny(s.Tempo, "\r\n") {
				return 0, errors.New("Вес: 0–1000 кг; усилие RPE: 1–10; темп повторения: до 40 символов в одну строку")
			}
			if s.Kind == "repeat" {
				if !criterion(s.Repeat, true) {
					return 0, errors.New("Проверьте условие повторения")
				}
				n, e := walk(s.Steps, depth+1)
				if e != nil {
					return 0, e
				}
				if s.Repeat.Type == "count" {
					n *= int(s.Repeat.Value)
				}
				executed += n
			} else {
				switch s.Kind {
				case "active", "warmup", "cooldown", "recovery", "rest", "interval":
				default:
					return 0, errors.New("Неизвестный тип шага")
				}
				if len(s.Steps) > 0 {
					return 0, errors.New("Вложенные шаги разрешены только внутри повторения")
				}
				if !criterion(s.Duration, false) {
					return 0, errors.New("Проверьте условие окончания шага")
				}
				if !targetValid(s.Target) {
					return 0, errors.New("Проверьте диапазон или зону цели шага")
				}
				if s.Target.Type == "swim_stroke" && w.Sport != "swimming" {
					return 0, errors.New("Стиль плавания допустим только в тренировке плавания")
				}
				if s.Equipment != "" && s.Equipment != "none" && (w.Sport != "swimming" || typedef.WorkoutEquipmentFromString(s.Equipment) == typedef.WorkoutEquipmentInvalid) {
					return 0, errors.New("Неизвестное или неподходящее оборудование")
				}
				executed++
			}
			if executed > 10000 {
				return 0, errors.New("Слишком много повторений: не более 10 000 исполняемых шагов")
			}
		}
		return executed, nil
	}
	_, e := walk(w.Steps, 0)
	return e
}
func criterion(c model.Criterion, repeat bool) bool {
	switch c.Type {
	case "count":
		return repeat && validNumber(c.Value, 1, 99) && c.Value == math.Trunc(c.Value)
	case "time":
		return validNumber(c.Value, 1, 86400)
	case "distance":
		return validNumber(c.Value, 1, 500000)
	case "calories":
		return validNumber(c.Value, 1, 10000)
	case "hr_below", "hr_above":
		return validNumber(c.Value, 30, 250)
	case "power_below", "power_above":
		return validNumber(c.Value, 1, 3000)
	case "lap":
		return !repeat
	case "reps":
		return !repeat && validNumber(c.Value, 1, 1000) && c.Value == math.Trunc(c.Value)
	default:
		return false
	}
}
func targetValid(t model.Target) bool {
	if t.Type == "open" || t.Type == "" {
		return true
	}
	switch t.Type {
	case "hr_zone":
		return t.Zone >= 1 && t.Zone <= 5
	case "power_zone":
		return t.Zone >= 1 && t.Zone <= 7
	case "swim_stroke":
		return t.Zone >= 0 && t.Zone <= 6
	}
	limits := map[string][2]float64{"hr_bpm": {30, 250}, "hr_percent": {1, 100}, "speed": {0.1, 150}, "pace": {60, 3600}, "cadence": {1, 250}, "power_watts": {1, 3000}, "power_percent": {1, 1000}}
	bound, ok := limits[t.Type]
	return ok && validNumber(t.Low, bound[0], bound[1]) && validNumber(t.High, bound[0], bound[1]) && t.Low <= t.High
}
func raw(v float64) uint32 { return uint32(math.Round(v)) }
func condition(c model.Criterion) (typedef.WktStepDuration, uint32) {
	switch c.Type {
	case "time":
		return typedef.WktStepDurationTime, raw(c.Value * 1000)
	case "distance":
		return typedef.WktStepDurationDistance, raw(c.Value * 100)
	case "calories":
		return typedef.WktStepDurationCalories, raw(c.Value)
	case "hr_below":
		return typedef.WktStepDurationHrLessThan, raw(c.Value + 100)
	case "hr_above":
		return typedef.WktStepDurationHrGreaterThan, raw(c.Value + 100)
	case "power_below":
		return typedef.WktStepDurationPowerLessThan, raw(c.Value + 1000)
	case "power_above":
		return typedef.WktStepDurationPowerGreaterThan, raw(c.Value + 1000)
	case "reps":
		return typedef.WktStepDurationReps, raw(c.Value)
	default:
		return typedef.WktStepDurationOpen, 0
	}
}
func target(t model.Target) (typedef.WktStepTarget, uint32, uint32, uint32) {
	switch t.Type {
	case "hr_zone":
		return typedef.WktStepTargetHeartRate, uint32(t.Zone), 0, 0
	case "hr_bpm":
		return typedef.WktStepTargetHeartRate, 0, raw(t.Low + 100), raw(t.High + 100)
	case "hr_percent":
		return typedef.WktStepTargetHeartRate, 0, raw(t.Low), raw(t.High)
	case "power_zone":
		return typedef.WktStepTargetPower, uint32(t.Zone), 0, 0
	case "power_watts":
		return typedef.WktStepTargetPower, 0, raw(t.Low + 1000), raw(t.High + 1000)
	case "power_percent":
		return typedef.WktStepTargetPower, 0, raw(t.Low), raw(t.High)
	case "speed":
		return typedef.WktStepTargetSpeed, 0, raw(t.Low / 3.6 * 1000), raw(t.High / 3.6 * 1000)
	case "pace":
		return typedef.WktStepTargetSpeed, 0, raw(1000000 / t.High), raw(1000000 / t.Low)
	case "cadence":
		return typedef.WktStepTargetCadence, 0, raw(t.Low), raw(t.High)
	case "swim_stroke":
		return typedef.WktStepTargetSwimStroke, uint32(t.Zone), 0, 0
	default:
		return typedef.WktStepTargetOpen, 0, 0, 0
	}
}

// StepNotes adapts app-specific coaching cues to portable instructions. They
// remain separate structured fields locally; devices display them as text.
func StepNotes(s model.WorkoutStep) string {
	parts := []string{}
	if s.WeightKG > 0 {
		parts = append(parts, fmt.Sprintf("Вес: %g кг", s.WeightKG))
	}
	if s.Effort > 0 {
		parts = append(parts, fmt.Sprintf("RPE: %d/10", s.Effort))
	}
	if strings.TrimSpace(s.Tempo) != "" {
		parts = append(parts, "Темп повторения: "+s.Tempo)
	}
	if s.Notes != "" {
		parts = append(parts, s.Notes)
	}
	return strings.Join(parts, " · ")
}

func short(s string, n int) string {
	for len(s) > n {
		_, size := utf8.DecodeLastRuneInString(s)
		s = s[:len(s)-size]
	}
	return s
}
func Encode(p model.Plan) ([]byte, error) {
	if e := ValidatePlan(p); e != nil {
		return nil, e
	}
	if p.Workout == nil {
		return nil, errors.New("Добавьте структурированные шаги перед экспортом FIT")
	}
	f := filedef.NewWorkout()
	f.FileId.Manufacturer = typedef.ManufacturerDevelopment
	f.FileId.Product = 1
	f.FileId.ProductName = "G-Sign"
	f.FileId.SerialNumber = crc32.ChecksumIEEE([]byte(fmt.Sprintf("g-sign:%d:%s", p.ID, p.Date)))
	if f.FileId.SerialNumber == 0 {
		f.FileId.SerialNumber = 1
	}
	f.FileId.TimeCreated = time.Now().UTC()
	f.Workout = mesgdef.NewWorkout(nil)
	f.Workout.Sport = typedef.SportFromString(p.Workout.Sport)
	if p.Workout.Sport == "swimming" {
		f.Workout.SubSport = typedef.SubSportLapSwimming
	}
	f.Workout.WktName = short(p.Title, 64)
	f.Workout.WktDescription = short(p.Notes, 500)
	if p.Workout.PoolLength > 0 {
		f.Workout.PoolLength = uint16(math.Round(p.Workout.PoolLength * 100))
		f.Workout.PoolLengthUnit = typedef.DisplayMeasureMetric
	}
	var add func([]model.WorkoutStep)
	add = func(steps []model.WorkoutStep) {
		for _, s := range steps {
			if s.Kind == "repeat" {
				start := len(f.WorkoutSteps)
				add(s.Steps)
				m := mesgdef.NewWorkoutStep(nil)
				m.MessageIndex = typedef.MessageIndex(len(f.WorkoutSteps))
				m.WktStepName = short(s.Name, 64)
				m.DurationValue = uint32(start)
				m.TargetType = typedef.WktStepTargetOpen
				switch s.Repeat.Type {
				case "count":
					m.DurationType = typedef.WktStepDurationRepeatUntilStepsCmplt
					m.TargetValue = raw(s.Repeat.Value)
				case "time":
					m.DurationType = typedef.WktStepDurationRepeatUntilTime
					m.TargetValue = raw(s.Repeat.Value * 1000)
				case "distance":
					m.DurationType = typedef.WktStepDurationRepeatUntilDistance
					m.TargetValue = raw(s.Repeat.Value * 100)
				case "calories":
					m.DurationType = typedef.WktStepDurationRepeatUntilCalories
					m.TargetValue = raw(s.Repeat.Value)
				case "hr_below":
					m.DurationType = typedef.WktStepDurationRepeatUntilHrLessThan
					m.TargetValue = raw(s.Repeat.Value + 100)
				case "hr_above":
					m.DurationType = typedef.WktStepDurationRepeatUntilHrGreaterThan
					m.TargetValue = raw(s.Repeat.Value + 100)
				case "power_below":
					m.DurationType = typedef.WktStepDurationRepeatUntilPowerLessThan
					m.TargetValue = raw(s.Repeat.Value + 1000)
				case "power_above":
					m.DurationType = typedef.WktStepDurationRepeatUntilPowerGreaterThan
					m.TargetValue = raw(s.Repeat.Value + 1000)
				}
				f.WorkoutSteps = append(f.WorkoutSteps, m)
				continue
			}
			m := mesgdef.NewWorkoutStep(nil)
			m.MessageIndex = typedef.MessageIndex(len(f.WorkoutSteps))
			m.WktStepName = short(s.Name, 64)
			m.Notes = short(StepNotes(s), 500)
			m.DurationType, m.DurationValue = condition(s.Duration)
			m.TargetType, m.TargetValue, m.CustomTargetValueLow, m.CustomTargetValueHigh = target(s.Target)
			m.Intensity = map[string]typedef.Intensity{"active": 0, "rest": 1, "warmup": 2, "cooldown": 3, "recovery": 4, "interval": 5}[s.Kind]
			m.Equipment = typedef.WorkoutEquipmentNone
			if s.Equipment != "" {
				m.Equipment = typedef.WorkoutEquipmentFromString(s.Equipment)
			}
			f.WorkoutSteps = append(f.WorkoutSteps, m)
		}
	}
	add(p.Workout.Steps)
	f.Workout.NumValidSteps = uint16(len(f.WorkoutSteps))
	fit := f.ToFIT(nil)
	var b bytes.Buffer
	if e := encoder.New(&b).Encode(&fit); e != nil {
		return nil, errors.New("Не удалось сформировать FIT-тренировку")
	}
	return b.Bytes(), nil
}
