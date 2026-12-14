package model

type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}
type Series struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Unit   string  `json:"unit"`
	Color  string  `json:"color"`
	Points []Point `json:"points"`
}
type Detail struct {
	Day       *Day     `json:"day,omitempty"`
	Kind      string   `json:"kind"`
	Title     string   `json:"title"`
	Start     int64    `json:"start"`
	Duration  float64  `json:"duration"`
	Series    []Series `json:"series"`
	Notes     []string `json:"notes"`
	FetchedAt int64    `json:"fetched_at"`
}
type Workout struct {
	Sport      string        `json:"sport"`
	PoolLength float64       `json:"pool_length,omitempty"`
	Steps      []WorkoutStep `json:"steps"`
}
type Criterion struct {
	Type  string  `json:"type"`
	Value float64 `json:"value,omitempty"`
}
type Target struct {
	Type string  `json:"type"`
	Low  float64 `json:"low,omitempty"`
	High float64 `json:"high,omitempty"`
	Zone int     `json:"zone,omitempty"`
}
type WorkoutStep struct {
	Kind      string        `json:"kind"`
	Name      string        `json:"name"`
	Duration  Criterion     `json:"duration"`
	Target    Target        `json:"target"`
	Repeat    Criterion     `json:"repeat"`
	Steps     []WorkoutStep `json:"steps,omitempty"`
	Notes     string        `json:"notes,omitempty"`
	Equipment string        `json:"equipment,omitempty"`
}
