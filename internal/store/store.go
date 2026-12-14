package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"g-sign/internal/model"
	_ "github.com/mattn/go-sqlite3"
	"os"
	"path/filepath"
)

type Store struct{ db *sql.DB }

func Open(path string) (*Store, error) {
	if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
		return nil, e
	}
	f, e := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if e != nil {
		return nil, e
	}
	f.Close()
	if e = os.Chmod(path, 0600); e != nil {
		return nil, e
	}
	db, e := sql.Open("sqlite3", path+"?_journal_mode=WAL&_busy_timeout=5000&_foreign_keys=on")
	if e != nil {
		return nil, e
	}
	db.SetMaxOpenConns(1)
	_, e = db.Exec(`CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY,value BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS days (date TEXT PRIMARY KEY,data BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS activities (id TEXT PRIMARY KEY,date TEXT NOT NULL,data BLOB NOT NULL);
 CREATE INDEX IF NOT EXISTS activity_date ON activities(date);
 CREATE TABLE IF NOT EXISTS plans (id INTEGER PRIMARY KEY AUTOINCREMENT,date TEXT NOT NULL,title TEXT NOT NULL,minutes INTEGER NOT NULL,notes TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS deliveries (slot TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY);`)
	if e != nil {
		db.Close()
		return nil, e
	}
	rows, err := db.Query("PRAGMA table_info(plans)")
	if err != nil {
		db.Close()
		return nil, err
	}
	hasDetails := false
	for rows.Next() {
		var cid, notnull, pk int
		var name, kind string
		var defaultValue any
		if err = rows.Scan(&cid, &name, &kind, &notnull, &defaultValue, &pk); err != nil {
			rows.Close()
			db.Close()
			return nil, err
		}
		if name == "details" {
			hasDetails = true
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		db.Close()
		return nil, err
	}
	if !hasDetails {
		if _, err = db.Exec("ALTER TABLE plans ADD COLUMN details BLOB"); err != nil {
			db.Close()
			return nil, err
		}
	}
	return &Store{db}, nil
}
func (s *Store) Close() error { return s.db.Close() }
func (s *Store) Get(k string) ([]byte, error) {
	var v []byte
	e := s.db.QueryRow("SELECT value FROM kv WHERE key=?", k).Scan(&v)
	if errors.Is(e, sql.ErrNoRows) {
		return nil, nil
	}
	return v, e
}
func (s *Store) Put(k string, v []byte) error {
	_, e := s.db.Exec("INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", k, v)
	return e
}
func (s *Store) Delete(k string) error { _, e := s.db.Exec("DELETE FROM kv WHERE key=?", k); return e }
func (s *Store) Settings() (model.Settings, error) {
	v, e := s.Get("settings")
	if e != nil {
		return model.Settings{}, e
	}
	st := model.Settings{Timezone: "Europe/Moscow", Notifications: true}
	if len(v) > 0 {
		e = json.Unmarshal(v, &st)
	}
	return st, e
}
func (s *Store) SaveSettings(st model.Settings) error {
	v, e := json.Marshal(st)
	if e != nil {
		return e
	}
	return s.Put("settings", v)
}
func (s *Store) Save(days []model.Day, as []model.Activity) error {
	tx, e := s.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	for _, d := range days {
		if _, err := tx.Exec("DELETE FROM kv WHERE key=?", "sleep_detail:"+d.Date); err != nil {
			return err
		}
		v, e := json.Marshal(d)
		if e != nil {
			return e
		}
		if _, e = tx.Exec("INSERT INTO days VALUES(?,?) ON CONFLICT(date) DO UPDATE SET data=excluded.data", d.Date, v); e != nil {
			return e
		}
	}
	for _, a := range as {
		v, e := json.Marshal(a)
		if e != nil {
			return e
		}
		if _, e = tx.Exec("INSERT INTO activities VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET date=excluded.date,data=excluded.data", a.ID, a.Date, v); e != nil {
			return e
		}
	}
	return tx.Commit()
}
func read[T any](db *sql.DB, q string, args ...any) ([]T, error) {
	rows, e := db.Query(q, args...)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []T{}
	for rows.Next() {
		var v []byte
		if e = rows.Scan(&v); e != nil {
			return nil, e
		}
		var item T
		if e = json.Unmarshal(v, &item); e != nil {
			return nil, e
		}
		out = append(out, item)
	}
	return out, rows.Err()
}
func (s *Store) Days(start, end string) ([]model.Day, error) {
	return read[model.Day](s.db, "SELECT data FROM days WHERE date BETWEEN ? AND ? ORDER BY date", start, end)
}
func (s *Store) Activities(start, end string) ([]model.Activity, error) {
	return read[model.Activity](s.db, "SELECT data FROM activities WHERE date BETWEEN ? AND ? ORDER BY date DESC,id DESC", start, end)
}
func (s *Store) Plans() ([]model.Plan, error) {
	rows, e := s.db.Query("SELECT id,date,title,minutes,notes,details FROM plans ORDER BY date,id")
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []model.Plan{}
	for rows.Next() {
		var p model.Plan
		var extra []byte
		if e = rows.Scan(&p.ID, &p.Date, &p.Title, &p.Minutes, &p.Notes, &extra); e != nil {
			return nil, e
		}
		if len(extra) > 0 {
			var detail struct {
				Completed           bool           `json:"completed"`
				CompletedActivityID string         `json:"completed_activity_id"`
				Time                string         `json:"time"`
				Workout             *model.Workout `json:"workout"`
			}
			if e = json.Unmarshal(extra, &detail); e != nil {
				return nil, e
			}
			p.Completed = detail.Completed
			p.CompletedActivityID = detail.CompletedActivityID
			p.Time = detail.Time
			p.Workout = detail.Workout
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
func (s *Store) AddPlan(p model.Plan) (int64, error) {
	data, e := json.Marshal(p)
	if e != nil {
		return 0, e
	}
	r, e := s.db.Exec("INSERT INTO plans(date,title,minutes,notes,details) VALUES(?,?,?,?,?)", p.Date, p.Title, p.Minutes, p.Notes, data)
	if e != nil {
		return 0, e
	}
	return r.LastInsertId()
}
func (s *Store) DeletePlan(id int64) error {
	_, e := s.db.Exec("DELETE FROM plans WHERE id=?", id)
	return e
}
func (s *Store) Delivered(slot string) (bool, error) {
	var n int
	e := s.db.QueryRow("SELECT count(*) FROM deliveries WHERE slot=?", slot).Scan(&n)
	return n > 0, e
}
func (s *Store) MarkDelivered(slot string) error {
	_, e := s.db.Exec("INSERT OR IGNORE INTO deliveries VALUES(?)", slot)
	return e
}

// ReplaceGarmin atomically disconnects the previous account and resets its history.
func (s *Store) ReplaceGarmin(ciphertext []byte) error {
	tx, e := s.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	for _, q := range []string{"DELETE FROM kv WHERE key LIKE 'activity_detail:%' OR key LIKE 'sleep_detail:%' OR key LIKE 'activity_start:%' OR key LIKE 'forecast_sleep:%'", "DELETE FROM days", "DELETE FROM activities", "DELETE FROM kv WHERE key IN ('garmin_key','backfill_next','backfill_done','last_sync','garmin_retry_at')"} {
		if _, e = tx.Exec(q); e != nil {
			return e
		}
	}
	if len(ciphertext) > 0 {
		if _, e = tx.Exec("INSERT INTO kv VALUES('garmin_key',?)", ciphertext); e != nil {
			return e
		}
	}
	return tx.Commit()
}

func (s *Store) Activity(id string) (model.Activity, error) {
	var b []byte
	e := s.db.QueryRow("SELECT data FROM activities WHERE id=?", id).Scan(&b)
	var a model.Activity
	if e == nil {
		e = json.Unmarshal(b, &a)
	}
	return a, e
}
func (s *Store) Plan(id int64) (model.Plan, error) {
	plans, e := s.Plans()
	if e != nil {
		return model.Plan{}, e
	}
	for _, p := range plans {
		if p.ID == id {
			return p, nil
		}
	}
	return model.Plan{}, sql.ErrNoRows
}
func (s *Store) UpdatePlan(p model.Plan) error {
	b, e := json.Marshal(p)
	if e != nil {
		return e
	}
	r, e := s.db.Exec("UPDATE plans SET date=?,title=?,minutes=?,notes=?,details=? WHERE id=?", p.Date, p.Title, p.Minutes, p.Notes, b, p.ID)
	if e != nil {
		return e
	}
	n, e := r.RowsAffected()
	if e != nil {
		return e
	}
	if n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func (s *Store) RegisterUser(id int64) error {
	_, e := s.db.Exec("INSERT OR IGNORE INTO users(id) VALUES(?)", id)
	return e
}
func (s *Store) UserIDs() ([]int64, error) {
	rows, e := s.db.Query("SELECT id FROM users ORDER BY id")
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []int64{}
	for rows.Next() {
		var id int64
		if e = rows.Scan(&id); e != nil {
			return nil, e
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// ValuesWithPrefix is internal; never expose arbitrary KV access through HTTP.
func (s *Store) ValuesWithPrefix(prefix string) (map[string][]byte, error) {
	rows, e := s.db.Query("SELECT key,value FROM kv WHERE substr(key,1,?)=?", len(prefix), prefix)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := map[string][]byte{}
	for rows.Next() {
		var key string
		var value []byte
		if e = rows.Scan(&key, &value); e != nil {
			return nil, e
		}
		out[key] = value
	}
	return out, rows.Err()
}
