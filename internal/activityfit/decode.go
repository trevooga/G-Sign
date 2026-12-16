package activityfit

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"g-sign/internal/model"
	"github.com/muktihari/fit/decoder"
	"github.com/muktihari/fit/profile/basetype"
	"github.com/muktihari/fit/profile/mesgdef"
	"github.com/muktihari/fit/profile/untyped/mesgnum"
	"github.com/muktihari/fit/proto"
	"io"
	"math"
	"sort"
	"strings"
	"time"
)

const maxBytes = 32 << 20
const maxRecords = 200000

type listener struct {
	series     []model.Series
	route      []model.GeoPoint
	metrics    []model.DetailMetric
	start, end time.Time
	count      int
	truncated  bool
}

func newListener() *listener {
	return &listener{series: []model.Series{{ID: "heart_rate", Name: "ЧСС", Unit: "уд/мин", Color: "#d33f3f"}, {ID: "speed", Name: "Скорость", Unit: "км/ч", Color: "#4c8f0b"}, {ID: "altitude", Name: "Высота", Unit: "м", Color: "#6b4fd8"}, {ID: "cadence", Name: "Каденс", Unit: "циклов/мин", Color: "#0d7f88"}, {ID: "power", Name: "Мощность", Unit: "Вт", Color: "#b85c00"}, {ID: "distance", Name: "Дистанция", Unit: "км", Color: "#2f5fd0"}}}
}
func (l *listener) OnMesg(m proto.Message) {
	if m.Num == mesgnum.Session {
		session := mesgdef.NewSession(&m)
		add := func(name string, v float64, unit string) {
			if !math.IsNaN(v) && !math.IsInf(v, 0) {
				l.metrics = append(l.metrics, model.DetailMetric{Name: name, Value: v, Unit: unit})
			}
		}
		add("Время движения", session.TotalTimerTimeScaled(), "с")
		add("Время с паузами", session.TotalElapsedTimeScaled(), "с")
		add("Дистанция", session.TotalDistanceScaled()/1000, "км")
		if session.AvgHeartRate != basetype.Uint8Invalid {
			add("Средняя ЧСС", float64(session.AvgHeartRate), "уд/мин")
		}
		if session.MaxHeartRate != basetype.Uint8Invalid {
			add("Максимальная ЧСС", float64(session.MaxHeartRate), "уд/мин")
		}
		if session.EnhancedAvgSpeed != basetype.Uint32Invalid {
			add("Средняя скорость", session.EnhancedAvgSpeedScaled()*3.6, "км/ч")
		} else {
			add("Средняя скорость", session.AvgSpeedScaled()*3.6, "км/ч")
		}
		if session.EnhancedMaxSpeed != basetype.Uint32Invalid {
			add("Максимальная скорость", session.EnhancedMaxSpeedScaled()*3.6, "км/ч")
		} else {
			add("Максимальная скорость", session.MaxSpeedScaled()*3.6, "км/ч")
		}
		if session.AvgCadence != basetype.Uint8Invalid {
			add("Средний каденс", float64(session.AvgCadence), "циклов/мин")
		}
		if session.AvgPower != basetype.Uint16Invalid {
			add("Средняя мощность", float64(session.AvgPower), "Вт")
		}
		if session.NormalizedPower != basetype.Uint16Invalid {
			add("Нормализованная мощность", float64(session.NormalizedPower), "Вт")
		}
		if session.TotalCalories != basetype.Uint16Invalid {
			add("Калории", float64(session.TotalCalories), "ккал")
		}
		if session.TotalAscent != basetype.Uint16Invalid {
			add("Набор высоты", float64(session.TotalAscent), "м")
		}
		if session.TotalDescent != basetype.Uint16Invalid {
			add("Спуск", float64(session.TotalDescent), "м")
		}

		if session.AvgStrokeCount != basetype.Uint32Invalid {
			add("Среднее число гребков", session.AvgStrokeCountScaled(), "гребков/длина")
		}
		if session.AvgLapTime != basetype.Uint32Invalid {
			add("Среднее время круга", session.AvgLapTimeScaled(), "с")
		}
		if session.EnhancedAvgAltitude != basetype.Uint32Invalid {
			add("Средняя высота", session.EnhancedAvgAltitudeScaled(), "м")
		}
		if session.AvgDepth != basetype.Uint32Invalid {
			add("Средняя глубина", session.AvgDepthScaled(), "м")
		}
		add("Средняя сложность маршрута", float64(session.AvgGrit), "kGrit")
		add("Средняя плавность прохождения", float64(session.AvgFlow), "Flow")
		if session.AvgStrokeDistance != basetype.Uint16Invalid {
			add("Средняя длина гребка", session.AvgStrokeDistanceScaled(), "м")
		}
		if session.AvgGrade != basetype.Sint16Invalid {
			add("Средний уклон", session.AvgGradeScaled(), "%")
		}
		if session.AvgPosGrade != basetype.Sint16Invalid {
			add("Средний уклон подъёма", session.AvgPosGradeScaled(), "%")
		}
		if session.AvgNegGrade != basetype.Sint16Invalid {
			add("Средний уклон спуска", session.AvgNegGradeScaled(), "%")
		}
		if session.AvgPosVerticalSpeed != basetype.Sint16Invalid {
			add("Средняя скорость подъёма", session.AvgPosVerticalSpeedScaled(), "м/с")
		}
		if session.AvgNegVerticalSpeed != basetype.Sint16Invalid {
			add("Средняя скорость спуска", session.AvgNegVerticalSpeedScaled(), "м/с")
		}
		if session.AvgBallSpeed != basetype.Uint16Invalid {
			add("Средняя скорость мяча", session.AvgBallSpeedScaled(), "м/с")
		}
		if session.AvgVerticalOscillation != basetype.Uint16Invalid {
			add("Среднее вертикальное колебание", session.AvgVerticalOscillationScaled(), "мм")
		}
		if session.AvgStanceTimePercent != basetype.Uint16Invalid {
			add("Среднее время контакта с землёй", session.AvgStanceTimePercentScaled(), "%")
		}
		if session.AvgStanceTime != basetype.Uint16Invalid {
			add("Среднее время контакта с землёй", session.AvgStanceTimeScaled(), "мс")
		}
		if session.AvgVerticalRatio != basetype.Uint16Invalid {
			add("Среднее вертикальное соотношение", session.AvgVerticalRatioScaled(), "%")
		}
		if session.AvgStanceTimeBalance != basetype.Uint16Invalid {
			add("Средний баланс контакта с землёй", session.AvgStanceTimeBalanceScaled(), "%")
		}
		if session.AvgStepLength != basetype.Uint16Invalid {
			add("Средняя длина шага", session.AvgStepLengthScaled(), "мм")
		}
		if session.AvgVam != basetype.Uint16Invalid {
			add("Средняя вертикальная скорость", session.AvgVamScaled(), "м/с")
		}
		if session.EnhancedAvgRespirationRate != basetype.Uint16Invalid {
			add("Средняя частота дыхания", session.EnhancedAvgRespirationRateScaled(), "дыханий/мин")
		}
		if session.AvgCoreTemperature != basetype.Uint16Invalid {
			add("Средняя температура тела", session.AvgCoreTemperatureScaled(), "°C")
		}
		if session.AvgTemperature != basetype.Sint8Invalid {
			add("Средняя температура", float64(session.AvgTemperature), "°C")
		}
		if session.AvgLeftTorqueEffectiveness != basetype.Uint8Invalid {
			add("Эффективность крутящего момента слева", session.AvgLeftTorqueEffectivenessScaled(), "%")
		}
		if session.AvgRightTorqueEffectiveness != basetype.Uint8Invalid {
			add("Эффективность крутящего момента справа", session.AvgRightTorqueEffectivenessScaled(), "%")
		}
		if session.AvgLeftPedalSmoothness != basetype.Uint8Invalid {
			add("Плавность педалирования слева", session.AvgLeftPedalSmoothnessScaled(), "%")
		}
		if session.AvgRightPedalSmoothness != basetype.Uint8Invalid {
			add("Плавность педалирования справа", session.AvgRightPedalSmoothnessScaled(), "%")
		}
		if session.AvgCombinedPedalSmoothness != basetype.Uint8Invalid {
			add("Общая плавность педалирования", session.AvgCombinedPedalSmoothnessScaled(), "%")
		}
		if session.AvgLeftPco != basetype.Sint8Invalid {
			add("Среднее смещение платформы слева", float64(session.AvgLeftPco), "мм")
		}
		if session.AvgRightPco != basetype.Sint8Invalid {
			add("Среднее смещение платформы справа", float64(session.AvgRightPco), "мм")
		}
		if session.AvgSpo2 != basetype.Uint8Invalid {
			add("Средняя сатурация", float64(session.AvgSpo2), "%")
		}
		if session.AvgStress != basetype.Uint8Invalid {
			add("Средний стресс", float64(session.AvgStress), "%")
		}
		if session.TotalTrainingEffect != basetype.Uint8Invalid {
			add("Аэробный тренировочный эффект", session.TotalTrainingEffectScaled(), "/5")
		}
		if session.TotalAnaerobicTrainingEffect != basetype.Uint8Invalid {
			add("Анаэробный тренировочный эффект", session.TotalAnaerobicTrainingEffectScaled(), "/5")
		}
		if validTime(session.StartTime) && (l.start.IsZero() || session.StartTime.Before(l.start)) {
			l.start = session.StartTime
		}
		return
	}
	if m.Num != mesgnum.Record {
		return
	}
	r := mesgdef.NewRecord(&m)
	if !validTime(r.Timestamp) {
		return
	}
	l.count++
	if l.count > maxRecords {
		l.truncated = true
		return
	}
	if l.start.IsZero() || r.Timestamp.Before(l.start) {
		l.start = r.Timestamp
	}
	if r.Timestamp.After(l.end) {
		l.end = r.Timestamp
	}
	x := float64(r.Timestamp.UnixMilli()) / 1000
	if r.PositionLat != basetype.Sint32Invalid && r.PositionLong != basetype.Sint32Invalid {
		lat, lon := r.PositionLatDegrees(), r.PositionLongDegrees()
		if lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 {
			l.route = append(l.route, model.GeoPoint{Latitude: lat, Longitude: lon, Time: x})
		}
	}
	add := func(i int, value float64) {
		if !math.IsNaN(value) && !math.IsInf(value, 0) {
			l.series[i].Points = append(l.series[i].Points, model.Point{X: x, Y: value})
		}
	}
	if r.HeartRate != basetype.Uint8Invalid && r.HeartRate > 0 {
		add(0, float64(r.HeartRate))
	}
	if r.EnhancedSpeed != basetype.Uint32Invalid {
		add(1, r.EnhancedSpeedScaled()*3.6)
	} else {
		add(1, r.SpeedScaled()*3.6)
	}
	if r.EnhancedAltitude != basetype.Uint32Invalid {
		add(2, r.EnhancedAltitudeScaled())
	} else {
		add(2, r.AltitudeScaled())
	}
	if r.Cadence != basetype.Uint8Invalid {
		add(3, float64(r.Cadence))
	}
	if r.Power != basetype.Uint16Invalid {
		add(4, float64(r.Power))
	}
	add(5, r.DistanceScaled()/1000)
}
func validTime(t time.Time) bool { return !t.IsZero() && t.Year() >= 1989 && t.Year() < 2200 }
func Decode(ctx context.Context, data []byte, title string) (model.Detail, error) {
	if len(data) > maxBytes {
		return model.Detail{}, errors.New("FIT file is too large")
	}
	l := newListener()
	decode := func(b []byte) error {
		_, e := decoder.New(bytes.NewReader(b), decoder.WithMesgListener(l), decoder.WithBroadcastOnly()).DecodeWithContext(ctx)
		if e != nil {
			return errors.New("cannot decode FIT activity")
		}
		return nil
	}
	if len(data) > 4 && bytes.Equal(data[:4], []byte{'P', 'K', 3, 4}) {
		z, e := zip.NewReader(bytes.NewReader(data), int64(len(data)))
		if e != nil {
			return model.Detail{}, errors.New("invalid Garmin activity archive")
		}
		if len(z.File) > 100 {
			return model.Detail{}, errors.New("too many files in activity archive")
		}
		found := false
		total := 0
		for _, f := range z.File {
			if !strings.HasSuffix(strings.ToLower(f.Name), ".fit") {
				continue
			}
			if f.UncompressedSize64 > maxBytes {
				return model.Detail{}, errors.New("FIT file is too large")
			}
			r, e := f.Open()
			if e != nil {
				return model.Detail{}, errors.New("cannot read FIT archive")
			}
			b, e := io.ReadAll(io.LimitReader(r, maxBytes+1))
			r.Close()
			if e != nil || len(b) > maxBytes {
				return model.Detail{}, errors.New("invalid FIT archive size")
			}
			total += len(b)
			if total > maxBytes {
				return model.Detail{}, errors.New("activity archive is too large")
			}
			if e = decode(b); e != nil {
				return model.Detail{}, e
			}
			found = true
		}
		if !found {
			return model.Detail{}, errors.New("Garmin archive contains no FIT file")
		}
	} else {
		if e := decode(data); e != nil {
			return model.Detail{}, e
		}
	}
	d := model.Detail{Kind: "activity", Title: title, Start: l.start.Unix(), Duration: l.end.Sub(l.start).Seconds(), Series: []model.Series{}, Notes: []string{"Время с начала записи, включая паузы. Пропущенные измерения не заменяются нулём."}, FetchedAt: time.Now().Unix()}
	d.Route = l.route
	d.Metrics = l.metrics
	for i := range d.Route {
		d.Route[i].Time -= float64(d.Start)
	}
	if l.start.IsZero() {
		d.Start = 0
		d.Duration = 0
		d.Notes = append(d.Notes, "В файле нет временных рядов записанной тренировки.")
	}
	for _, s := range l.series {
		if len(s.Points) == 0 {
			continue
		}
		sort.SliceStable(s.Points, func(i, j int) bool { return s.Points[i].X < s.Points[j].X })
		points := s.Points[:0]
		for _, p := range s.Points {
			p.X -= float64(d.Start)
			if len(points) > 0 && p.X == points[len(points)-1].X {
				points[len(points)-1] = p
			} else {
				points = append(points, p)
			}
		}
		s.Points = points
		d.Series = append(d.Series, s)
	}
	if l.truncated {
		d.Notes = append(d.Notes, "Запись ограничена первыми 200 000 отсчётами.")
	}
	if d.Duration < 0 {
		d.Duration = 0
	}
	return d, nil
}
