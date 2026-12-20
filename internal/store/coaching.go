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
 CREATE TABLE IF NOT EXISTS assignment_notices(assignment_id INTEGER PRIMARY KEY REFERENCES assignments(id) ON DELETE CASCADE, attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0);
 CREATE TRIGGER IF NOT EXISTS notify_coach_offer AFTER INSERT ON assignments
 WHEN NEW.status='pending' AND EXISTS(SELECT 1 FROM relationships WHERE id=NEW.relation_id AND coach_id=NEW.sender_id AND status='active')
 BEGIN INSERT INTO assignment_notices(assignment_id) VALUES(NEW.id); END;
 CREATE TRIGGER IF NOT EXISTS cancel_coach_notice AFTER UPDATE OF status ON assignments
 WHEN NEW.status<>'pending'
 BEGIN DELETE FROM assignment_notices WHERE assignment_id=NEW.id; END;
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
	var b []byte
	e := s.db.QueryRow("SELECT id,coach_id,athlete_id,status,coalesce((SELECT data FROM sharing WHERE relation_id=relationships.id),'{}') FROM relationships WHERE id=?", id).Scan(&r.ID, &r.CoachID, &r.AthleteID, &r.Status, &b)
	if e == nil {
		e = json.Unmarshal(b, &r.Restrictions)
	}
	return r, e
}
func (s *Store) Relationships(uid int64) ([]model.Relationship, error) {
	rows, e := s.db.Query(`SELECT r.id,r.coach_id,r.athlete_id,r.status,
 c.public_id,c.username,c.name,c.avatar,c.trainer,p.public_id,p.username,p.name,p.avatar,p.trainer,coalesce((SELECT data FROM sharing WHERE relation_id=r.id),'{}')
 FROM relationships r JOIN profiles c ON c.user_id=r.coach_id JOIN profiles p ON p.user_id=r.athlete_id
 WHERE (r.coach_id=? OR r.athlete_id=?) AND r.status<>'revoked' ORDER BY r.id`, uid, uid)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []model.Relationship{}
	for rows.Next() {
		var r model.Relationship
		var b []byte
		c, p := &r.Coach, &r.Athlete
		if e = rows.Scan(&r.ID, &r.CoachID, &r.AthleteID, &r.Status, &c.PublicID, &c.Username, &c.Name, &c.Avatar, &c.Trainer, &p.PublicID, &p.Username, &p.Name, &p.Avatar, &p.Trainer, &b); e != nil {
			return nil, e
		}
		if e = json.Unmarshal(b, &r.Restrictions); e != nil {
			return nil, e
		}
		c.UserID = r.CoachID
		p.UserID = r.AthleteID
		out = append(out, r)
	}
	return out, rows.Err()
}
func (s *Store) ChangeRelationship(id, uid int64, accept bool) error {
	return s.DecideAccess(id, uid, accept, model.Restrictions{})
}
func (s *Store) DecideAccess(id, uid int64, accept bool, restrictions model.Restrictions) error {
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
	if accept {
		b, err := json.Marshal(restrictions)
		if err != nil {
			return err
		}
		if _, e = tx.Exec("INSERT OR REPLACE INTO sharing(relation_id,data) VALUES(?,?)", id, b); e != nil {
			return e
		}
	} else {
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

// Embedded Plan keeps the on-disk JSON readable by older versions.
type offerData struct {
	model.Plan
	Original *model.Plan `json:"original,omitempty"`
}

var ErrPlanConflict = errors.New("План изменён, удалён или уже выполнен. Можно сохранить предложение отдельно")

func (s *Store) AddAssignment(a model.Assignment) (int64, error) {
	b, e := json.Marshal(offerData{a.Plan, a.Original})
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
		var data offerData
		e = json.Unmarshal(b, &data)
		a.Plan = data.Plan
		a.Original = data.Original
	}
	return a, e
}
func (s *Store) Assignments(uid int64) ([]model.Assignment, error) {
	rows, e := s.db.Query(`SELECT a.id,a.relation_id,a.sender_id,a.status,a.data,a.plan_id,a.replaces_plan_id,a.created,
 a.sender_id=r.coach_id,coalesce(d.queued_at,''),coalesce(d.error,'')
 FROM assignments a JOIN relationships r ON r.id=a.relation_id LEFT JOIN assignment_delivery d ON d.assignment_id=a.id
 WHERE (r.coach_id=? OR r.athlete_id=?) AND r.status='active' ORDER BY a.created,a.id`, uid, uid)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []model.Assignment{}
	for rows.Next() {
		var a model.Assignment
		var b []byte
		if e = rows.Scan(&a.ID, &a.RelationID, &a.SenderID, &a.Status, &b, &a.PlanID, &a.ReplacesPlanID, &a.Created, &a.FromCoach, &a.Delivery.QueuedAt, &a.Delivery.Error); e != nil {
			return nil, e
		}
		var data offerData
		if e = json.Unmarshal(b, &data); e != nil {
			return nil, e
		}
		a.Plan = data.Plan
		if a.Status == "pending" {
			a.Original = data.Original
		}
		out = append(out, a)
	}
	return out, rows.Err()
}
func (s *Store) DecideAssignment(id int64, status string, planID int64) error {
	r, e := s.db.Exec("UPDATE assignments SET status=?,plan_id=? WHERE id=? AND status='pending'", status, planID, id)
	if e == nil {
		n, err := r.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return sql.ErrNoRows
		}
	}
	return e
}

// ImportAssignment makes retries safe even if updating the shared inbox fails.
// A replacement updates the existing plan only after athlete approval.
func (s *Store) ImportAssignment(id int64, p model.Plan, replaces int64, original *model.Plan) (int64, error) {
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
	p.Version = 0
	if replaces > 0 {
		old, err := planInTx(tx, replaces)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrPlanConflict
		}
		if err != nil {
			return 0, err
		}
		if original == nil || original.ID != replaces || old.Completed || old.CompletedActivityID != "" || original.Version != old.Version || original.AssignmentID != old.AssignmentID {
			return 0, ErrPlanConflict
		}
		before, err := model.PlanDigest(*original)
		if err != nil {
			return 0, err
		}
		now, err := model.PlanDigest(old)
		if err != nil {
			return 0, err
		}
		if before != now {
			return 0, ErrPlanConflict
		}
		p.Version = old.Version + 1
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
	b, e := json.Marshal(offerData{item.Plan, item.Original})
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

// Both direct offers and endorsed changes enter this queue in the same
// transaction as the assignment. A decision or revocation removes the notice.
func (s *Store) NextAssignmentNotice() (id, athlete int64, err error) {
	err = s.db.QueryRow(`SELECT a.id,r.athlete_id FROM assignment_notices n
 JOIN assignments a ON a.id=n.assignment_id JOIN relationships r ON r.id=a.relation_id
 WHERE a.status='pending' AND r.status='active' AND a.sender_id=r.coach_id AND n.retry_at<=?
 ORDER BY n.retry_at,a.id LIMIT 1`, time.Now().Unix()).Scan(&id, &athlete)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return
}

func (s *Store) FinishAssignmentNotice(id int64, sent bool) error {
	if sent {
		_, err := s.db.Exec("DELETE FROM assignment_notices WHERE assignment_id=?", id)
		return err
	}
	_, err := s.db.Exec("UPDATE assignment_notices SET retry_at=?+min(3600,30*(1<<min(attempts,7))), attempts=attempts+1 WHERE assignment_id=?", time.Now().Unix(), id)
	return err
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

func (s *Store) PendingImports(relation int64) (map[int64][]int64, error) {
	rows, e := s.db.Query(`SELECT r.athlete_id,a.id FROM assignments a JOIN relationships r ON r.id=a.relation_id
 WHERE a.status='pending' AND a.sender_id=r.coach_id AND r.status='active' AND (?=0 OR r.id=?)`, relation, relation)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	result := map[int64][]int64{}
	for rows.Next() {
		var athlete, id int64
		if e = rows.Scan(&athlete, &id); e != nil {
			return nil, e
		}
		result[athlete] = append(result[athlete], id)
	}
	return result, rows.Err()
}

// Fetch all receipts, edits and local plans in one read per athlete.
func (s *Store) AssignmentStates(items []*model.Assignment) error {
	ids := make([][2]int64, len(items))
	for i, a := range items {
		ids[i] = [2]int64{a.ID, a.PlanID}
	}
	raw, e := json.Marshal(ids)
	if e != nil {
		return e
	}
	rows, e := s.db.Query(`WITH requested AS (SELECT key AS idx,json_extract(value,'$[0]') AS aid,json_extract(value,'$[1]') AS pid FROM json_each(?))
 SELECT q.idx,coalesce(i.plan_id,q.pid),coalesce(c.kind,''),coalesce(c.changed_at,''),p.details,p.id
 FROM requested q LEFT JOIN assignment_imports i ON i.assignment_id=q.aid
 LEFT JOIN assignment_changes c ON c.assignment_id=q.aid LEFT JOIN plans p ON p.id=coalesce(i.plan_id,q.pid)`, string(raw))
	if e != nil {
		return e
	}
	defer rows.Close()
	for rows.Next() {
		var idx int
		var pid int64
		var change, at string
		var content []byte
		var found sql.NullInt64
		if e = rows.Scan(&idx, &pid, &change, &at, &content, &found); e != nil {
			return e
		}
		item := items[idx]
		item.PlanID = pid
		item.ClientChange = change
		item.ClientChangedAt = at
		if pid == 0 {
			continue
		}
		if !found.Valid {
			item.ClientState = "deleted"
			continue
		}
		var p model.Plan
		if len(content) > 0 {
			if e = json.Unmarshal(content, &p); e != nil {
				return e
			}
		}
		if p.AssignmentID != item.ID {
			item.ClientState = "replaced"
			continue
		}
		item.Completed = p.Completed
		before, e := model.PlanDigest(item.Plan)
		if e != nil {
			return e
		}
		after, e := model.PlanDigest(p)
		if e != nil {
			return e
		}
		item.ClientState = "original"
		if before != after {
			item.ClientState = "modified"
		}
	}
	return rows.Err()
}

func (s *Store) SetRestrictions(id, athlete int64, v model.Restrictions) error {
	b, e := json.Marshal(v)
	if e != nil {
		return e
	}
	r, e := s.db.Exec("INSERT OR REPLACE INTO sharing(relation_id,data) SELECT id,? FROM relationships WHERE id=? AND athlete_id=? AND status='active'", b, id, athlete)
	if e != nil {
		return e
	}
	n, e := r.RowsAffected()
	if e == nil && n != 1 {
		return sql.ErrNoRows
	}
	return e
}
