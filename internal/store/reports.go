package store

import "time"

// One durable scheduler entry per tenant. A single scheduler owns dispatch,
// so a crash leaves unfinished work due and the delivery ledger deduplicates it.
func (s *Store) SeedReports() error {
	_, e := s.db.Exec("INSERT OR IGNORE INTO report_jobs(user_id,due) SELECT id,0 FROM users")
	return e
}
func (s *Store) DueReports(now time.Time) ([]int64, error) {
	rows, e := s.db.Query("SELECT user_id FROM report_jobs WHERE due<=? ORDER BY due,user_id", now.Unix())
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if e = rows.Scan(&id); e != nil {
			return nil, e
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}
func (s *Store) ScheduleReport(id int64, next time.Time, retry bool) error {
	_, e := s.db.Exec(`INSERT INTO report_jobs(user_id,due,attempts) VALUES(?,?,?)
 ON CONFLICT(user_id) DO UPDATE SET due=excluded.due, attempts=CASE WHEN excluded.attempts THEN report_jobs.attempts+1 ELSE 0 END`, id, next.Unix(), retry)
	return e
}
