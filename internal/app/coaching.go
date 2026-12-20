package app

import "g-sign/internal/model"

// The tenant lives as long as its cached verified identity.
func (a *App) SyncIdentity(p model.Profile) error {
	a.identityMu.Lock()
	defer a.identityMu.Unlock()
	if a.identity == p {
		return nil
	}
	s := a.Store
	if a.Hub != nil {
		s = a.Hub.Root.Store
	}
	current, e := s.EnsureProfile(p.UserID)
	if e != nil {
		return e
	}
	if current.Username != p.Username || current.Name != p.Name || current.Avatar != p.Avatar {
		if e = s.UpdateIdentity(p); e != nil {
			return e
		}
	}
	a.identity = p
	return nil
}

// The import receipt commits atomically with the local plan. It is authoritative
// even if the process died before the shared inbox acknowledged acceptance.
// Run before serving traffic, or while holding the affected relationship lock.
func (h *Hub) RecoverImports(relation int64) error {
	pending, e := h.Root.Store.PendingImports(relation)
	if e != nil {
		return e
	}
	for athlete, ids := range pending {
		if !h.Root.Config.Public && athlete != h.Root.Config.Owner {
			continue
		}
		a, release, e := h.Acquire(athlete)
		if e != nil {
			return e
		}
		for _, id := range ids {
			var pid int64
			pid, e = a.Store.AssignmentPlan(id)
			if e == nil && pid > 0 {
				e = h.Root.Store.DecideAssignment(id, "accepted", pid)
			}
			if e != nil {
				break
			}
		}
		release()
		if e != nil {
			return e
		}
	}
	return nil
}
