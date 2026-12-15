package app

import (
	"context"
	"errors"
	"g-sign/internal/model"
	"g-sign/internal/security"
	"testing"
	"time"
)

type historyReader struct {
	from   []string
	failAt int
}

func (f *historyReader) Fetch(_ context.Context, _ string, from, to time.Time) ([]model.Day, []model.Activity, error) {
	f.from = append(f.from, model.Date(from))
	if len(f.from) == f.failAt {
		return nil, nil, errors.New("offline import interruption")
	}
	if to.Sub(from) > 30*24*time.Hour {
		return nil, nil, errors.New("unbounded chunk")
	}
	return []model.Day{{Date: model.Date(from), Steps: model.Ptr(1000)}}, nil, nil
}
func (f *historyReader) ActivityDetail(context.Context, string, model.Activity) (model.Detail, error) {
	return model.Detail{}, nil
}
func (f *historyReader) SleepDetail(context.Context, string, string, *time.Location) (model.Detail, error) {
	return model.Detail{}, nil
}
func (f *historyReader) DayDetail(context.Context, string, string, *time.Location) (model.Detail, error) {
	return model.Detail{}, nil
}
func TestExtendedHistoryResumesAfterLastCommittedChunk(t *testing.T) {
	a, e := New(context.Background(), Config{DataDir: t.TempDir(), Key: make([]byte, 32)})
	if e != nil {
		t.Fatal(e)
	}
	defer a.Close()
	sealed, _ := security.Seal(a.Config.Key, []byte("offline-fixture"))
	if e = a.Store.ReplaceGarmin(sealed); e != nil {
		t.Fatal(e)
	}
	st, _ := a.Store.Settings()
	loc, _ := time.LoadLocation(st.Timezone)
	today := time.Now().In(loc)
	first := time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, loc).AddDate(0, 0, -120)
	if e = a.Store.ResetHistory(model.Date(first)); e != nil {
		t.Fatal(e)
	}
	fake := &historyReader{failAt: 2}
	a.Reader = fake
	if e = a.sync(context.Background()); e == nil {
		t.Fatal("interrupted import reported success")
	}
	checkpoint, _ := a.Store.Get("backfill_next")
	want := model.Date(first.AddDate(0, 0, 30))
	if string(checkpoint) != want {
		t.Fatal("wrong checkpoint", string(checkpoint), want)
	}
	fake.failAt = 0
	if e = a.sync(context.Background()); e != nil {
		t.Fatal(e)
	}
	if fake.from[2] != want {
		t.Fatal("resumed import restarted already committed history", fake.from)
	}
	done, _ := a.Store.Get("backfill_done")
	if string(done) != "1" {
		t.Fatal("backfill completion missing")
	}
	before := len(fake.from)
	if e = a.sync(context.Background()); e != nil {
		t.Fatal(e)
	}
	if len(fake.from) != before+1 || fake.from[before] != model.Date(today.AddDate(0, 0, -2)) {
		t.Fatal("normal sync did not return to recent days")
	}
	if e = a.Store.ReplaceGarmin(nil); e != nil {
		t.Fatal(e)
	}
	from, _ := a.Store.Get("history_start")
	if len(from) != 0 {
		t.Fatal("previous account history date survived disconnect")
	}
}
