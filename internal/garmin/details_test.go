package garmin

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSleepTimelineUsesActualNightBoundsAndDescriptors(t *testing.T) {
	calls := 0
	start := time.Date(2026, 12, 12, 23, 0, 0, 0, time.UTC)
	end := start.Add(8 * time.Hour)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		switch {
		case r.URL.Path == tokenPath:
			fmt.Fprint(w, "test-token")
		case strings.HasPrefix(r.URL.Path, "/sleep-service/"):
			fmt.Fprint(w, `{"calendarDate":"2026-12-13","sleepStartTimestampGMT":"2026-12-12T23:00:00","sleepEndTimestampGMT":"2026-12-13T07:00:00","sleepTimeSeconds":28000,"deepSleepSeconds":5000,"sleepScores":{"overall":{"value":88}}}`)
		case strings.Contains(r.URL.Path, "dailyHeartRate"):
			fmt.Fprintf(w, `{"heartRateValues":[[%d,99],[%d,52],[%d,55],[%d,101]]}`, start.Add(-time.Minute).UnixMilli(), start.UnixMilli(), end.UnixMilli(), end.Add(time.Minute).UnixMilli())
		case strings.Contains(r.URL.Path, "spo2acclimation"):
			fmt.Fprintf(w, `{"spO2SingleValuesDescriptorList":[{"spo2ValueDescriptorIndex":1,"spo2ValueDescriptorKey":"timestamp"},{"spo2ValueDescriptorIndex":0,"spo2ValueDescriptorKey":"spo2Level"}],"spO2SingleValues":[[97,%d]]}`, start.Add(time.Hour).UnixMilli())
		case strings.Contains(r.URL.Path, "bodyBattery"):
			fmt.Fprintf(w, `[{"bodyBatteryValueDescriptorDTOList":[{"bodyBatteryValueDescriptorIndex":0,"bodyBatteryValueDescriptorKey":"timestamp"},{"bodyBatteryValueDescriptorIndex":2,"bodyBatteryValueDescriptorKey":"bodyBatteryLevel"}],"bodyBatteryValuesArray":[[%d,"ACTIVE",75]]}]`, start.Add(2*time.Hour).UnixMilli())
		default:
			t.Error("unexpected path", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	c := New()
	c.Base = server.URL
	c.HTTP = server.Client()
	c.Delay = 0
	d, e := c.SleepDetail(context.Background(), "key", "2026-12-13", time.UTC)
	if e != nil {
		t.Fatal(e)
	}
	if d.Start != start.Unix() || d.Duration != 28800 || len(d.Series) != 3 || calls != 7 {
		t.Fatalf("wrong night window or request count: %d %f %d %d", d.Start, d.Duration, len(d.Series), calls)
	}
	if d.Day == nil || *d.Day.SleepScore != 88 || *d.Day.DeepSeconds != 5000 {
		t.Fatal("sleep totals missing")
	}
	if len(d.Series[0].Points) != 2 || d.Series[0].Points[1].X != 28800 {
		t.Fatal("out-of-night or duplicate HR points retained")
	}
	if d.Series[1].Points[0].X != 7200 || d.Series[1].Points[0].Y != 75 || d.Series[2].Points[0].Y != 97 {
		t.Fatal("descriptor layout ignored")
	}
}
func TestSleepDoesNotInventPhaseTimelineOrNightStart(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path == tokenPath {
			fmt.Fprint(w, "token")
			return
		}
		fmt.Fprint(w, `{"sleepTimeSeconds":28000,"deepSleepSeconds":5000}`)
	}))
	defer server.Close()
	c := New()
	c.Base = server.URL
	c.HTTP = server.Client()
	c.Delay = 0
	d, e := c.SleepDetail(context.Background(), "key", "2026-12-13", time.UTC)
	if e != nil || d.Start != 0 || d.Duration != 0 || len(d.Series) != 0 || calls != 2 {
		t.Fatal("night timeline invented", e, calls)
	}
	if d.Day == nil || *d.Day.SleepSeconds != 28000 {
		t.Fatal("totals lost when time bounds missing")
	}
}
