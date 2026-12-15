package connect

import (
	"encoding/json"
	"g-sign/internal/model"
	"testing"
	"time"
)

func TestSleepIntervalsUseUTCMeasuredStagesAndPreserveGaps(t *testing.T) {
	raw := json.RawMessage(`{"dailySleepDTO":{"sleepStartTimestampGMT":1797372000000,"sleepEndTimestampGMT":1797375600000,"sleepStartTimestampLocal":1797400800000,"sleepTimeSeconds":3000},"sleepLevels":[{"startGMT":"2026-12-15T22:30:00","endGMT":"2026-12-15T23:00:00","activityLevel":2.0},{"startGMT":"2026-12-15T22:00:00","endGMT":"2026-12-15T22:20:00","activityLevel":0.0},{"startGMT":"2026-12-15T22:20:00","endGMT":"2026-12-15T22:30:00","activityLevel":99}]}`)
	// Build numeric window from the same UTC date; local timestamps are ignored.
	var input map[string]any
	json.Unmarshal(raw, &input)
	summary := input["dailySleepDTO"].(map[string]any)
	start := time.Date(2026, 12, 15, 22, 0, 0, 0, time.UTC)
	summary["sleepStartTimestampGMT"] = start.UnixMilli()
	summary["sleepEndTimestampGMT"] = start.Add(time.Hour).UnixMilli()
	raw, _ = json.Marshal(input)
	d, e := SleepDetail(raw, "2026-12-16")
	if e != nil {
		t.Fatal(e)
	}
	if d.Start != start.Unix() || d.Duration != 3600 || len(d.Series) != 1 || !d.Series[0].Step {
		t.Fatal("wrong measured window", d)
	}
	ps := d.Series[0].Points
	want := []model.Point{{X: 0, Y: 1}, {X: 1200, Y: 1}, {X: 1200, Break: true}, {X: 1800, Y: 3}, {X: 3600, Y: 3}}
	if len(ps) != len(want) {
		t.Fatal(ps)
	}
	for i := range want {
		if ps[i] != want[i] {
			t.Fatal(i, ps[i], want[i])
		}
	}
	if d.Day.SleepSeconds == nil || *d.Day.SleepSeconds != 3000 {
		t.Fatal("summary missing")
	}
}
func TestSleepTotalsDoNotInventHypnogram(t *testing.T) {
	d, e := SleepDetail(json.RawMessage(`{"dailySleepDTO":{"sleepTimeSeconds":25000,"deepSleepSeconds":3000}}`), "2026-12-16")
	if e != nil || len(d.Series) != 0 || d.Start != 0 {
		t.Fatal("invented intervals", d, e)
	}
}
