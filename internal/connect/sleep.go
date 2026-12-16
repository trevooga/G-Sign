package connect

import (
	"encoding/json"
	"errors"
	"g-sign/internal/model"
	"math"
	"sort"
	"time"
)

func sleepTime(raw json.RawMessage) time.Time {
	var n float64
	if json.Unmarshal(raw, &n) == nil && n > 0 {
		if n > 1e11 {
			n /= 1000
		}
		if n > 6e8 && n < 8e9 {
			return time.UnixMilli(int64(n * 1000))
		}
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05.999999999", "2006-01-02 15:04:05.999999999"} {
			if t, e := time.ParseInLocation(layout, s, time.UTC); e == nil {
				return t
			}
		}
	}
	return time.Time{}
}

// SleepDetail accepts only measured UTC stage intervals. Totals never become
// synthetic intervals, and unknown/missing periods stay disconnected.
func SleepDetail(raw json.RawMessage, date string) (model.Detail, error) {
	d := model.Detail{Kind: "sleep", Title: "Фазы сна", Series: []model.Series{}, Notes: []string{}, FetchedAt: time.Now().Unix()}
	var input struct {
		Summary map[string]json.RawMessage `json:"dailySleepDTO"`
		Levels  []struct {
			Start json.RawMessage `json:"startGMT"`
			End   json.RawMessage `json:"endGMT"`
			Level *float64        `json:"activityLevel"`
		} `json:"sleepLevels"`
	}
	if e := json.Unmarshal(raw, &input); e != nil {
		return d, errors.New("Некорректные данные сна Garmin Connect")
	}
	if len(input.Levels) > 10000 {
		return d, errors.New("Слишком много интервалов сна")
	}
	start, end := sleepTime(input.Summary["sleepStartTimestampGMT"]), sleepTime(input.Summary["sleepEndTimestampGMT"])
	d.Day = &model.Day{Date: date}
	for key, dst := range map[string]**float64{"sleepTimeSeconds": &d.Day.SleepSeconds, "deepSleepSeconds": &d.Day.DeepSeconds, "lightSleepSeconds": &d.Day.LightSeconds, "remSleepSeconds": &d.Day.REMSeconds, "awakeSleepSeconds": &d.Day.AwakeSeconds} {
		var n float64
		if json.Unmarshal(input.Summary[key], &n) == nil && string(input.Summary[key]) != "null" && n >= 0 && n <= 48*3600 {
			*dst = model.Ptr(n)
		}
	}
	var scores map[string]struct {
		Value *float64 `json:"value"`
	}
	if json.Unmarshal(input.Summary["sleepScores"], &scores) == nil {
		d.Day.SleepScore = scores["overall"].Value
	}
	if start.IsZero() || end.IsZero() || !end.After(start) || end.Sub(start) > 48*time.Hour {
		return d, nil
	}
	d.Start = start.Unix()
	d.Duration = end.Sub(start).Seconds()
	type span struct {
		a, b time.Time
		v    float64
	}
	spans := []span{}
	for _, row := range input.Levels {
		if row.Level == nil || *row.Level < 0 || *row.Level > 3 || math.Trunc(*row.Level) != *row.Level {
			continue
		}
		a, b := sleepTime(row.Start), sleepTime(row.End)
		if a.IsZero() || b.IsZero() || !b.After(a) || !b.After(start) || !a.Before(end) {
			continue
		}
		if a.Before(start) {
			a = start
		}
		if b.After(end) {
			b = end
		}
		spans = append(spans, span{a, b, *row.Level + 1})
	}
	sort.SliceStable(spans, func(i, j int) bool { return spans[i].a.Before(spans[j].a) })
	series := model.Series{ID: "sleep_stage", Name: "Фаза сна", Unit: "", Color: "#6b4fd8", Step: true, ValueLabels: map[int]string{1: "Глубокий", 2: "Лёгкий", 3: "REM", 4: "Бодрств."}}
	previous := start
	for _, s := range spans {
		if s.a.Before(previous) {
			s.a = previous
		}
		if !s.b.After(s.a) {
			continue
		}
		if s.a.After(previous) {
			series.Points = append(series.Points, model.Point{X: previous.Sub(start).Seconds(), Break: true})
		}
		series.Points = append(series.Points, model.Point{X: s.a.Sub(start).Seconds(), Y: s.v}, model.Point{X: s.b.Sub(start).Seconds(), Y: s.v})
		previous = s.b
	}
	if len(series.Points) > 0 {
		if previous.Before(end) {
			series.Points = append(series.Points, model.Point{X: previous.Sub(start).Seconds(), Break: true})
		}
		d.Series = append(d.Series, series)
	}
	return d, nil
}
