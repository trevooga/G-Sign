// Package provider defines normalized inputs/outputs for wearable integrations.
// Adapters own authentication and upstream formats; UI/coaching consume model.*.
package provider

import (
	"context"
	"g-sign/internal/model"
	"time"
)

type Capabilities struct {
	History         bool `json:"history"`
	DaySeries       bool `json:"day_series"`
	Routes          bool `json:"routes"`
	Photos          bool `json:"photos"`
	WorkoutDelivery bool `json:"workout_delivery"`
	BrowserLogin    bool `json:"browser_login"`
}
type Reader interface {
	Fetch(context.Context, string, time.Time, time.Time) ([]model.Day, []model.Activity, error)
	ActivityDetail(context.Context, string, model.Activity) (model.Detail, error)
	SleepDetail(context.Context, string, string, *time.Location) (model.Detail, error)
	DayDetail(context.Context, string, string, *time.Location) (model.Detail, error)
}

// Credentials remain inside the account's application, never in coaching DTOs.
// A future provider supplies a Reader and its own credential/consent lifecycle.
