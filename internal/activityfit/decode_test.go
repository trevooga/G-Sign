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
