package store

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"g-sign/internal/model"
	"time"
)

func (s *Store) initCoaching() error {
	_, e := s.db.Exec(`CREATE TABLE IF NOT EXISTS profiles(user_id INTEGER PRIMARY KEY, public_id TEXT NOT NULL UNIQUE, username TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', avatar TEXT NOT NULL DEFAULT '', trainer INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS relationships(id INTEGER PRIMARY KEY,coach_id INTEGER NOT NULL,athlete_id INTEGER NOT NULL,status TEXT NOT NULL,UNIQUE(coach_id,athlete_id),CHECK(coach_id<>athlete_id));
 CREATE TABLE IF NOT EXISTS assignments(id INTEGER PRIMARY KEY,relation_id INTEGER NOT NULL REFERENCES relationships(id),sender_id INTEGER NOT NULL,status TEXT NOT NULL,data BLOB NOT NULL,plan_id INTEGER NOT NULL DEFAULT 0,replaces_plan_id INTEGER NOT NULL DEFAULT 0,created TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS private_notes(owner_id INTEGER NOT NULL,subject_id INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(owner_id,subject_id));
 CREATE TABLE IF NOT EXISTS feedback(owner_id INTEGER NOT NULL,activity_id TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(owner_id,activity_id));
 CREATE TABLE IF NOT EXISTS assignment_imports(assignment_id INTEGER PRIMARY KEY,plan_id INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS assignment_changes(assignment_id INTEGER PRIMARY KEY,kind TEXT NOT NULL,changed_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS assignment_delivery(assignment_id INTEGER PRIMARY KEY REFERENCES assignments(id),queued_at TEXT NOT NULL DEFAULT '',error TEXT NOT NULL DEFAULT '');`)
	return e
}
func (s *Store) EnsureProfile(id int64) (model.Profile, error) {
	b := make([]byte, 8)
	if _, e := rand.Read(b); e != nil {
		return model.Profile{}, e
	}
	_, e := s.db.Exec("INSERT OR IGNORE INTO profiles(user_id,public_id) VALUES(?,?)", id, hex.EncodeToString(b))
	if e != nil {
		return model.Profile{}, e
	}
	return s.Profile(id)
}
func (s *Store) Profile(id int64) (model.Profile, error) {
	var p model.Profile
	e := s.db.QueryRow("SELECT user_id,public_id,username,name,avatar,trainer FROM profiles WHERE user_id=?", id).Scan(&p.UserID, &p.PublicID, &p.Username, &p.Name, &p.Avatar, &p.Trainer)
	return p, e
}
func (s *Store) ProfileByPublic(id string) (model.Profile, error) {
	var uid int64
	e := s.db.QueryRow("SELECT user_id FROM profiles WHERE public_id=?", id).Scan(&uid)
	if e != nil {
		return model.Profile{}, e
	}
	return s.Profile(uid)
}
func (s *Store) UpdateIdentity(p model.Profile) error {
	_, e := s.db.Exec("UPDATE profiles SET username=?,name=?,avatar=? WHERE user_id=?", p.Username, p.Name, p.Avatar, p.UserID)
	return e
}
func (s *Store) SetTrainer(id int64, value bool) error {
	_, e := s.db.Exec("UPDATE profiles SET trainer=? WHERE user_id=?", value, id)
	return e
}
func (s *Store) Invite(coach, athlete int64) (int64, error) {
	_, e := s.db.Exec(`INSERT INTO relationships(coach_id,athlete_id,status) VALUES(?,?,'pending') ON CONFLICT(coach_id,athlete_id) DO UPDATE SET status='pending' WHERE relationships.status='revoked'`, coach, athlete)
	if e != nil {
		return 0, e
	}
	var id int64
	e = s.db.QueryRow("SELECT id FROM relationships WHERE coach_id=? AND athlete_id=?", coach, athlete).Scan(&id)
	return id, e
}
func (s *Store) Relationship(id int64) (model.Relationship, error) {
	var r model.Relationship
	e := s.db.QueryRow("SELECT id,coach_id,athlete_id,status FROM relationships WHERE id=?", id).Scan(&r.ID, &r.CoachID, &r.AthleteID, &r.Status)
	return r, e
}
func (s *Store) Relationships(uid int64) ([]model.Relationship, error) {
	rows, e := s.db.Query("SELECT id,coach_id,athlete_id,status FROM relationships WHERE (coach_id=? OR athlete_id=?) AND status<>'revoked' ORDER BY id", uid, uid)
	if e != nil {
		return nil, e
	}
	out := []model.Relationship{}
	for rows.Next() {
		var r model.Relationship
		if e = rows.Scan(&r.ID, &r.CoachID, &r.AthleteID, &r.Status); e != nil {
			rows.Close()
			return nil, e
		}
		out = append(out, r)
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return nil, e
	}
	for i := range out {
		out[i].Coach, e = s.Profile(out[i].CoachID)
		if e != nil {
			return nil, e
		}
		out[i].Athlete, e = s.Profile(out[i].AthleteID)
		if e != nil {
			return nil, e
		}
	}
	return out, nil
}
func (s *Store) ChangeRelationship(id, uid int64, accept bool) error {
	tx, e := s.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	query := "UPDATE relationships SET status='revoked' WHERE id=? AND (coach_id=? OR athlete_id=?)"
	args := []any{id, uid, uid}
	if accept {
		query = "UPDATE relationships SET status='active' WHERE id=? AND athlete_id=? AND status='pending'"
		args = []any{id, uid}
	}
	r, e := tx.Exec(query, args...)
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
	if !accept {
		if _, e = tx.Exec("UPDATE assignments SET status='cancelled' WHERE relation_id=? AND status='pending'", id); e != nil {
			return e
		}
	}
	return tx.Commit()
}
func (s *Store) ActiveRelation(coach, athlete int64) bool {
	var n int
	e := s.db.QueryRow("SELECT count(*) FROM relationships WHERE coach_id=? AND athlete_id=? AND status='active'", coach, athlete).Scan(&n)
	return e == nil && n > 0
}
func (s *Store) AddAssignment(a model.Assignment) (int64, error) {
	b, e := json.Marshal(a.Plan)
	if e != nil {
		return 0, e
	}
	r, e := s.db.Exec("INSERT INTO assignments(relation_id,sender_id,status,data,replaces_plan_id,created) VALUES(?,?,'pending',?,?,?)", a.RelationID, a.SenderID, b, a.ReplacesPlanID, time.Now().UTC().Format(time.RFC3339))
	if e != nil {
		return 0, e
	}
	return r.LastInsertId()
}
func (s *Store) Assignment(id int64) (model.Assignment, error) {
	var a model.Assignment
	var b []byte
	e := s.db.QueryRow("SELECT id,relation_id,sender_id,status,data,plan_id,replaces_plan_id,created FROM assignments WHERE id=?", id).Scan(&a.ID, &a.RelationID, &a.SenderID, &a.Status, &b, &a.PlanID, &a.ReplacesPlanID, &a.Created)
	if e == nil {
		e = json.Unmarshal(b, &a.Plan)
	}
	return a, e
}
func (s *Store) Assignments(uid int64) ([]model.Assignment, error) {
	rows, e := s.db.Query("SELECT a.id FROM assignments a JOIN relationships r ON r.id=a.relation_id WHERE (r.coach_id=? OR r.athlete_id=?) AND r.status='active' ORDER BY a.created,a.id", uid, uid)
	if e != nil {
		return nil, e
	}
	ids := []int64{}
	for rows.Next() {
		var id int64
		if e = rows.Scan(&id); e != nil {
			rows.Close()
			return nil, e
		}
		ids = append(ids, id)
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return nil, e
	}
	out := []model.Assignment{}
	for _, id := range ids {
		a, e := s.Assignment(id)
		if e != nil {
			return nil, e
		}
		r, e := s.Relationship(a.RelationID)
		if e != nil {
			return nil, e
		}
		a.FromCoach = a.SenderID == r.CoachID
		out = append(out, a)
	}
	return out, nil
}
func (s *Store) DecideAssignment(id int64, status string, planID int64) error {
	_, e := s.db.Exec("UPDATE assignments SET status=?,plan_id=? WHERE id=? AND status='pending'", status, planID, id)
	return e
}

// ImportAssignment makes retries safe even if updating the shared inbox fails.
// A replacement updates the existing plan only after athlete approval.
func (s *Store) ImportAssignment(id int64, p model.Plan, replaces int64) (int64, error) {
	tx, e := s.db.Begin()
	if e != nil {
		return 0, e
	}
	defer tx.Rollback()
	var pid int64
	e = tx.QueryRow("SELECT plan_id FROM assignment_imports WHERE assignment_id=?", id).Scan(&pid)
	if e == nil {
		return pid, nil
	}
	if !errors.Is(e, sql.ErrNoRows) {
		return 0, e
	}
	p.ID = 0
	p.Completed = false
	p.CompletedActivityID = ""
	b, e := json.Marshal(p)
	if e != nil {
		return 0, e
	}
	if replaces > 0 {
		r, e := tx.Exec("UPDATE plans SET date=?,title=?,minutes=?,notes=?,details=? WHERE id=?", p.Date, p.Title, p.Minutes, p.Notes, b, replaces)
		if e != nil {
			return 0, e
		}
		n, e := r.RowsAffected()
		if e != nil {
			return 0, e
		}
		if n != 1 {
			return 0, sql.ErrNoRows
		}
		pid = replaces
	} else {
		r, e := tx.Exec("INSERT INTO plans(date,title,minutes,notes,details) VALUES(?,?,?,?,?)", p.Date, p.Title, p.Minutes, p.Notes, b)
		if e != nil {
			return 0, e
		}
		pid, e = r.LastInsertId()
		if e != nil {
			return 0, e
		}
	}
	if _, e = tx.Exec("INSERT INTO assignment_imports VALUES(?,?)", id, pid); e != nil {
		return 0, e
	}
	return pid, tx.Commit()
}
func (s *Store) Note(owner, subject int64) (string, error) {
	var body string
	e := s.db.QueryRow("SELECT body FROM private_notes WHERE owner_id=? AND subject_id=?", owner, subject).Scan(&body)
	if errors.Is(e, sql.ErrNoRows) {
		e = nil
	}
	return body, e
}
func (s *Store) SaveNote(owner, subject int64, body string) error {
	_, e := s.db.Exec("INSERT INTO private_notes VALUES(?,?,?) ON CONFLICT(owner_id,subject_id) DO UPDATE SET body=excluded.body", owner, subject, body)
	return e
}
func (s *Store) SaveFeedback(uid int64, f model.Feedback) error {
	b, e := json.Marshal(f)
	if e != nil {
		return e
	}
	_, e = s.db.Exec("INSERT INTO feedback VALUES(?,?,?) ON CONFLICT(owner_id,activity_id) DO UPDATE SET data=excluded.data", uid, f.ActivityID, b)
	return e
}
func (s *Store) Feedback(uid int64) ([]model.Feedback, error) {
	return read[model.Feedback](s.db, "SELECT data FROM feedback WHERE owner_id=? ORDER BY activity_id", uid)
}

// EndorseProposal commits both inbox entries in the shared database atomically.
func (s *Store) EndorseProposal(item model.Assignment, coach int64) (int64, error) {
	tx, e := s.db.Begin()
	if e != nil {
		return 0, e
	}
	defer tx.Rollback()
	r, e := tx.Exec("UPDATE assignments SET status='accepted' WHERE id=? AND status='pending'", item.ID)
	if e != nil {
		return 0, e
	}
	n, e := r.RowsAffected()
	if e != nil {
		return 0, e
	}
	if n == 0 {
		return 0, nil
	}
	b, e := json.Marshal(item.Plan)
	if e != nil {
		return 0, e
	}
	created, e := tx.Exec("INSERT INTO assignments(relation_id,sender_id,status,data,replaces_plan_id,created) VALUES(?,?,'pending',?,?,?)", item.RelationID, coach, b, item.ReplacesPlanID, time.Now().UTC().Format(time.RFC3339))
	if e != nil {
		return 0, e
	}
	id, e := created.LastInsertId()
	if e != nil {
		return 0, e
	}
	return id, tx.Commit()
}

func (s *Store) AssignPlan(id, pid int64) error {
	_, e := s.db.Exec("UPDATE assignments SET plan_id=?,status='assigned' WHERE id=? AND status IN ('pending','accepted','assigned')", pid, id)
	return e
}
func (s *Store) RecordAssignmentDelivery(id int64, queuedAt, message string) error {
	_, e := s.db.Exec(`INSERT INTO assignment_delivery(assignment_id,queued_at,error) VALUES(?,?,?) ON CONFLICT(assignment_id) DO UPDATE SET queued_at=CASE WHEN excluded.queued_at<>'' THEN excluded.queued_at ELSE assignment_delivery.queued_at END,error=excluded.error`, id, queuedAt, message)
	return e
}
func (s *Store) AssignmentDelivery(id int64) (model.AssignmentDelivery, error) {
	var d model.AssignmentDelivery
	e := s.db.QueryRow("SELECT queued_at,error FROM assignment_delivery WHERE assignment_id=?", id).Scan(&d.QueuedAt, &d.Error)
	if errors.Is(e, sql.ErrNoRows) {
		e = nil
	}
	return d, e
}
func (s *Store) AssignmentPlan(id int64) (int64, error) {
	var pid int64
	e := s.db.QueryRow("SELECT plan_id FROM assignment_imports WHERE assignment_id=?", id).Scan(&pid)
	if errors.Is(e, sql.ErrNoRows) {
		e = nil
	}
	return pid, e
}
func (s *Store) AssignmentChange(id int64) (string, string, error) {
	var kind, at string
	e := s.db.QueryRow("SELECT kind,changed_at FROM assignment_changes WHERE assignment_id=?", id).Scan(&kind, &at)
	if errors.Is(e, sql.ErrNoRows) {
		e = nil
	}
	return kind, at, e
}

// Restore is only called by an explicit coach action, never by reads or sync.
// A deleted plan is recreated; another assignment's replacement is not overwritten.
func (s *Store) RestoreAssignment(id int64, p model.Plan) (int64, error) {
	tx, e := s.db.Begin()
	if e != nil {
		return 0, e
	}
	defer tx.Rollback()
	var pid int64
	e = tx.QueryRow("SELECT plan_id FROM assignment_imports WHERE assignment_id=?", id).Scan(&pid)
	if e != nil && !errors.Is(e, sql.ErrNoRows) {
		return 0, e
	}
	if pid > 0 {
		old, e := planInTx(tx, pid)
		if e != nil && !errors.Is(e, sql.ErrNoRows) {
			return 0, e
		}
		if e == nil && old.AssignmentID == id {
			if old.Completed {
				return 0, errors.New("Тренировка уже выполнена. Создайте новое назначение")
			}
		} else {
			pid = 0
		}
	}
	p.ID = 0
	p.Completed = false
	p.CompletedActivityID = ""
	b, e := json.Marshal(p)
	if e != nil {
		return 0, e
	}
	if pid > 0 {
		_, e = tx.Exec("UPDATE plans SET date=?,title=?,minutes=?,notes=?,details=? WHERE id=?", p.Date, p.Title, p.Minutes, p.Notes, b, pid)
	} else {
		var r sql.Result
		r, e = tx.Exec("INSERT INTO plans(date,title,minutes,notes,details) VALUES(?,?,?,?,?)", p.Date, p.Title, p.Minutes, p.Notes, b)
		if e == nil {
			pid, e = r.LastInsertId()
		}
	}
	if e != nil {
		return 0, e
	}
	if _, e = tx.Exec("INSERT INTO assignment_imports(assignment_id,plan_id) VALUES(?,?) ON CONFLICT(assignment_id) DO UPDATE SET plan_id=excluded.plan_id", id, pid); e != nil {
		return 0, e
	}
	return pid, tx.Commit()
}
