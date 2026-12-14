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
	start, end time.Time
	count      int
	truncated  bool
}

func newListener() *listener {
	return &listener{series: []model.Series{{ID: "heart_rate", Name: "ЧСС", Unit: "уд/мин", Color: "#ff958d"}, {ID: "speed", Name: "Скорость", Unit: "км/ч", Color: "#d5fa66"}, {ID: "altitude", Name: "Высота", Unit: "м", Color: "#c3b4ff"}, {ID: "cadence", Name: "Каденс", Unit: "циклов/мин", Color: "#83d9db"}, {ID: "power", Name: "Мощность", Unit: "Вт", Color: "#ffca80"}, {ID: "distance", Name: "Дистанция", Unit: "км", Color: "#87afff"}}}
}
func (l *listener) OnMesg(m proto.Message) {
	if m.Num == mesgnum.Session {
		session := mesgdef.NewSession(&m)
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
