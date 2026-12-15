package activityfit

import (
	"archive/zip"
	"bytes"
	"context"
	"github.com/muktihari/fit/encoder"
	"github.com/muktihari/fit/profile/mesgdef"
	"github.com/muktihari/fit/profile/typedef"
	"github.com/muktihari/fit/proto"
	"math"
	"testing"
	"time"
)

func TestFITActivityUsesActualElapsedTimeAndInvalidValues(t *testing.T) {
	start := time.Date(2026, 12, 13, 8, 0, 0, 0, time.UTC)
	file := mesgdef.NewFileId(nil)
	file.Type = typedef.FileActivity
	file.Manufacturer = typedef.ManufacturerDevelopment
	file.Product = 1
	file.SerialNumber = 7
	file.TimeCreated = start
	messages := []proto.Message{file.ToMesg(nil)}
	for _, offset := range []int{0, 6000, 7200} {
		r := mesgdef.NewRecord(nil)
		r.Timestamp = start.Add(time.Duration(offset) * time.Second)
		r.HeartRate = uint8(130 + offset/120)
		r.EnhancedSpeed = 3000
		r.EnhancedAltitude = uint32((150 + 500) * 5)
		r.Distance = uint32(offset * 300)
		messages = append(messages, r.ToMesg(nil))
	}
	f := proto.FIT{Messages: messages}
	var raw bytes.Buffer
	if e := encoder.New(&raw).Encode(&f); e != nil {
		t.Fatal(e)
	}
	var archive bytes.Buffer
	z := zip.NewWriter(&archive)
	entry, _ := z.Create("recording/activity.fit")
	entry.Write(raw.Bytes())
	z.Close()
	d, e := Decode(context.Background(), archive.Bytes(), "Run")
	if e != nil {
		t.Fatal(e)
	}
	if d.Duration != 7200 || d.Start != start.Unix() {
		t.Fatal("elapsed timestamps changed")
	}
	series := map[string][]float64{}
	for _, s := range d.Series {
		for _, p := range s.Points {
			if math.IsNaN(p.Y) {
				t.Fatal("invalid FIT value leaked")
			}
			series[s.ID] = append(series[s.ID], p.Y)
		}
	}
	if math.Abs(series["speed"][0]-10.8) > .0001 || series["altitude"][0] != 150 || series["heart_rate"][1] != 180 {
		t.Fatal("FIT scaling incorrect", series)
	}
	if _, ok := series["power"]; ok {
		t.Fatal("missing power converted to zero")
	}
	if d.Series[0].Points[1].X != 6000 {
		t.Fatal("1h40 marker lost")
	}
}
func TestMalformedAndEmptyArchives(t *testing.T) {
	if _, e := Decode(context.Background(), []byte("not fit"), "bad"); e == nil {
		t.Fatal("invalid file accepted")
	}
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	f, _ := z.Create("file.txt")
	f.Write([]byte("x"))
	z.Close()
	if _, e := Decode(context.Background(), b.Bytes(), "empty"); e == nil {
		t.Fatal("archive without FIT accepted")
	}
}

func TestGPSAndSessionMetricsPreserveUnitsAndMissingValues(t *testing.T) {
	start := time.Date(2026, 12, 15, 8, 0, 0, 0, time.UTC)
	session := mesgdef.NewSession(nil)
	session.StartTime = start
	session.Timestamp = start.Add(time.Hour)
	session.AvgHeartRate = 140
	session.TotalTimerTime = 3600000
	session.TotalDistance = 1000000
	session.AvgVerticalOscillation = 85
	valid := mesgdef.NewRecord(nil)
	valid.Timestamp = start
	lat, lon := 55.75, 37.61
	valid.PositionLat = int32(lat / 180 * 2147483648)
	valid.PositionLong = int32(lon / 180 * 2147483648)
	missing := mesgdef.NewRecord(nil)
	missing.Timestamp = start.Add(time.Hour)
	file := mesgdef.NewFileId(nil)
	file.Type = typedef.FileActivity
	file.TimeCreated = start
	fit := proto.FIT{Messages: []proto.Message{file.ToMesg(nil), session.ToMesg(nil), valid.ToMesg(nil), missing.ToMesg(nil)}}
	var raw bytes.Buffer
	if e := encoder.New(&raw).Encode(&fit); e != nil {
		t.Fatal(e)
	}
	d, e := Decode(context.Background(), raw.Bytes(), "Run")
	if e != nil {
		t.Fatal(e)
	}
	if len(d.Route) != 1 || math.Abs(d.Route[0].Latitude-55.75) > 0.00001 || math.Abs(d.Route[0].Longitude-37.61) > 0.00001 || d.Route[0].Time != 0 {
		t.Fatalf("invalid route: %+v", d.Route)
	}
	values := map[string]float64{}
	for _, m := range d.Metrics {
		if math.IsNaN(m.Value) || math.IsInf(m.Value, 0) {
			t.Fatal("invalid summary metric")
		}
		values[m.Name] = m.Value
	}
	if values["Средняя ЧСС"] != 140 || values["Дистанция"] != 10 || values["Среднее вертикальное колебание"] != 8.5 {
		t.Fatal("session scaling lost", values)
	}
	if _, ok := values["Средняя мощность"]; ok {
		t.Fatal("missing power became a summary value")
	}
}
