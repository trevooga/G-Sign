package model

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
)

// PlanDigest excludes local identity, provenance and completion bookkeeping.
func PlanDigest(p Plan) (string, error) {
	p.ID = 0
	p.Version = 0
	p.CoachID = ""
	p.AssignmentID = 0
	p.Completed = false
	p.CompletedActivityID = ""
	b, e := json.Marshal(p)
	if e != nil {
		return "", e
	}
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:]), nil
}
