package model

// Profile is populated only from verified Telegram initData. PublicID is an
// opaque, shareable identifier, never an authorization credential.
type Profile struct {
	UserID   int64  `json:"-"`
	PublicID string `json:"id"`
	Username string `json:"username"`
	Name     string `json:"name"`
	Avatar   string `json:"avatar,omitempty"`
	Trainer  bool   `json:"trainer"`
}

// Restrictions default to the permissions granted by legacy invitations.
type Restrictions struct {
	HideRoutes   bool `json:"hide_routes"`
	HideFeedback bool `json:"hide_feedback"`
	HideHistory  bool `json:"hide_history"`
	HidePlans    bool `json:"hide_plans"`
}
type Relationship struct {
	Restrictions Restrictions `json:"restrictions"`
	ID           int64        `json:"id"`
	CoachID      int64        `json:"-"`
	AthleteID    int64        `json:"-"`
	Status       string       `json:"status"`
	Coach        Profile      `json:"coach"`
	Athlete      Profile      `json:"athlete"`
}
type AssignmentDelivery struct {
	QueuedAt string `json:"queued_at,omitempty"`
	Error    string `json:"error,omitempty"`
}
type Assignment struct {
	Original        *Plan              `json:"original,omitempty"`
	ClientState     string             `json:"client_state,omitempty"`
	ClientChange    string             `json:"client_change,omitempty"`
	ClientChangedAt string             `json:"client_changed_at,omitempty"`
	Completed       bool               `json:"completed,omitempty"`
	Delivery        AssignmentDelivery `json:"delivery"`
	ID              int64              `json:"id"`
	RelationID      int64              `json:"relation_id"`
	SenderID        int64              `json:"-"`
	FromCoach       bool               `json:"from_coach"`
	Status          string             `json:"status"`
	Plan            Plan               `json:"plan"`
	PlanID          int64              `json:"plan_id,omitempty"`
	ReplacesPlanID  int64              `json:"replaces_plan_id,omitempty"`
	Created         string             `json:"created"`
}
type Feedback struct {
	ActivityID string `json:"activity_id"`
	Comment    string `json:"comment"`
	Effort     int    `json:"effort"`
}
