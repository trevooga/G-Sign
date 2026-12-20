package web

import (
	"encoding/json"
	"errors"
	"g-sign/internal/app"
	"g-sign/internal/model"
	"g-sign/internal/store"
	"g-sign/internal/workout"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"
)

func socialStore(a *app.App) *store.Store {
	if a.Hub != nil {
		return a.Hub.Root.Store
	}
	return a.Store
}

// Caller has already verified the full initData signature and Telegram ID.
func syncIdentity(a *app.App, r *http.Request) error {
	if a.Config.Demo {
		_, e := socialStore(a).EnsureProfile(a.Config.Owner)
		return e
	}
	v, e := url.ParseQuery(r.Header.Get("X-Telegram-Init-Data"))
	if e != nil {
		return e
	}
	var u struct {
		Username string `json:"username"`
		First    string `json:"first_name"`
		Last     string `json:"last_name"`
		Photo    string `json:"photo_url"`
	}
	if e = json.Unmarshal([]byte(v.Get("user")), &u); e != nil {
		return e
	}
	avatar := ""
	if p, e := url.Parse(u.Photo); e == nil && p.Scheme == "https" && p.User == nil && (p.Hostname() == "t.me" || strings.HasSuffix(p.Hostname(), ".telegram.org") || strings.HasSuffix(p.Hostname(), ".telegram-cdn.org")) {
		avatar = u.Photo
	}
	return a.SyncIdentity(model.Profile{UserID: a.Config.Owner, Username: u.Username, Name: strings.TrimSpace(u.First + " " + u.Last), Avatar: avatar})
}
func coachingRoutes(api *http.ServeMux, a *app.App) {
	s := socialStore(a)
	uid := a.Config.Owner
	// Serialize decisions with revocations only for the affected relationship.
	route := func(pattern string, fn http.HandlerFunc) {
		api.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if a.Hub != nil && r.PathValue("id") != "" && strings.Contains(pattern, "/coaching/") {
				rid, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
				if err == nil && rid > 0 {
					if strings.Contains(pattern, "/coaching/assignments/") {
						item, e := s.Assignment(rid)
						if e != nil {
							fail(w, 404, "Предложение не найдено")
							return
						}
						rid = item.RelationID
					}
					unlock := a.Hub.LockRelation(rid)
					defer unlock()
				}
			}
			fn(w, r)
		})
	}
	route("GET /api/coaching", func(w http.ResponseWriter, r *http.Request) {
		p, e := s.Profile(uid)
		if e != nil {
			internal(w, e)
			return
		}
		rels, e := s.Relationships(uid)
		if e != nil {
			internal(w, e)
			return
		}
		items, e := s.Assignments(uid)
		if e != nil {
			internal(w, e)
			return
		}
		relMap := map[int64]model.Relationship{}
		for _, rel := range rels {
			relMap[rel.ID] = rel
		}
		groups := map[int64][]*model.Assignment{}
		for i := range items {
			rel, ok := relMap[items[i].RelationID]
			if !ok || rel.Status != "active" {
				fail(w, 409, "Связи изменились. Обновите список")
				return
			}
			if uid == rel.CoachID && rel.Restrictions.HidePlans {
				items[i].Original = nil
			}
			if items[i].FromCoach {
				groups[rel.AthleteID] = append(groups[rel.AthleteID], &items[i])
			}
		}
		for athleteID, group := range groups {
			athlete := a
			release := func() {}
			if a.Hub != nil {
				athlete, release, e = a.Hub.Acquire(athleteID)
				if e != nil {
					fail(w, 503, "Не удалось загрузить состояния тренировок")
					return
				}
			} else if uid != athleteID {
				continue
			}
			e = athlete.Store.AssignmentStates(group)
			release()
			if e != nil {
				internal(w, e)
				return
			}
		}
		// No lock spans tenant acquisition. Drop the whole stale snapshot on revocation.
		for _, rel := range rels {
			if rel.Status == "active" && !s.ActiveRelation(rel.CoachID, rel.AthleteID) {
				fail(w, 409, "Доступ изменился. Обновите список")
				return
			}
		}
		reply(w, 200, map[string]any{"profile": p, "relationships": rels, "assignments": items})
	})
	route("PUT /api/profile/mode", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Trainer bool `json:"trainer"`
		}
		if !decode(w, r, &in) {
			return
		}
		if e := s.SetTrainer(uid, in.Trainer); e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, in)
	})
	route("POST /api/coaching/invitations", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			ID string `json:"id"`
		}
		if !decode(w, r, &in) {
			return
		}
		p, e := s.Profile(uid)
		if e != nil || !p.Trainer {
			fail(w, 403, "Включите режим тренера в настройках")
			return
		}
		other, e := s.ProfileByPublic(strings.TrimSpace(in.ID))
		if e != nil || other.UserID == uid {
			fail(w, 404, "Профиль не найден. Проверьте ID спортсмена")
			return
		}
		id, e := s.Invite(uid, other.UserID)
		if e != nil {
			internal(w, e)
			return
		}
		reply(w, 201, map[string]int64{"id": id})
	})
	route("PUT /api/coaching/invitations/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, e := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if e != nil {
			fail(w, 400, "Некорректное приглашение")
			return
		}
		var in struct {
			Accept       bool               `json:"accept"`
			Restrictions model.Restrictions `json:"restrictions"`
		}
		in.Restrictions.HideRoutes = true
		if !decode(w, r, &in) {
			return
		}
		if !in.Accept && a.Hub != nil {
			rel, err := s.Relationship(id)
			if err != nil || (uid != rel.CoachID && uid != rel.AthleteID) {
				fail(w, 404, "Связь не найдена")
				return
			}
			if err = a.Hub.RecoverImports(id); err != nil {
				internal(w, err)
				return
			}
		}
		if e = s.DecideAccess(id, uid, in.Accept, in.Restrictions); e != nil {
			fail(w, 404, "Приглашение не найдено или уже обработано")
			return
		}
		reply(w, 200, in)
	})
	relation := func(w http.ResponseWriter, r *http.Request) (model.Relationship, bool) {
		id, e := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if e != nil {
			fail(w, 404, "Связь не найдена")
			return model.Relationship{}, false
		}
		rel, e := s.Relationship(id)
		if e != nil || rel.Status != "active" || (uid != rel.CoachID && uid != rel.AthleteID) {
			fail(w, 404, "Связь не найдена или доступ отозван")
			return rel, false
		}
		return rel, true
	}
	route("PUT /api/coaching/relationships/{id}/access", func(w http.ResponseWriter, r *http.Request) {
		rel, ok := relation(w, r)
		if !ok {
			return
		}
		if uid != rel.AthleteID {
			fail(w, 403, "Доступ меняет спортсмен")
			return
		}
		var v *model.Restrictions
		if !decode(w, r, &v) {
			return
		}
		if v == nil {
			fail(w, 400, "Укажите настройки доступа")
			return
		}
		if err := s.SetRestrictions(rel.ID, uid, *v); err != nil {
			internal(w, err)
			return
		}
		reply(w, 200, v)
	})
	route("GET /api/coaching/relationships/{id}/notes", func(w http.ResponseWriter, r *http.Request) {
		rel, ok := relation(w, r)
		if !ok {
			return
		}
		subject := rel.AthleteID
		if uid == subject {
			subject = rel.CoachID
		}
		body, e := s.Note(uid, subject)
		if e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, map[string]string{"body": body})
	})
	route("PUT /api/coaching/relationships/{id}/notes", func(w http.ResponseWriter, r *http.Request) {
		rel, ok := relation(w, r)
		if !ok {
			return
		}
		var in struct {
			Body string `json:"body"`
		}
		if !decode(w, r, &in) {
			return
		}
		if utf8.RuneCountInString(in.Body) > 10000 {
			fail(w, 400, "Заметки: до 10 000 символов")
			return
		}
		subject := rel.AthleteID
		if uid == subject {
			subject = rel.CoachID
		}
		if e := s.SaveNote(uid, subject, in.Body); e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, in)
	})
	route("POST /api/coaching/relationships/{id}/assignments", func(w http.ResponseWriter, r *http.Request) {
		rel, ok := relation(w, r)
		if !ok {
			return
		}
		var in struct {
			Plan        model.Plan `json:"plan"`
			BaseVersion *int64     `json:"base_version"`
			Replaces    int64      `json:"replaces_plan_id"`
		}
		if !decode(w, r, &in) {
			return
		}
		if uid == rel.CoachID {
			p, e := s.Profile(uid)
			if e != nil || !p.Trainer {
				fail(w, 403, "Включите режим тренера")
				return
			}
		}
		if e := workout.ValidatePlan(in.Plan); e != nil {
			fail(w, 400, e.Error())
			return
		}
		if in.Plan.Workout == nil {
			fail(w, 400, "Добавьте шаги тренировки для отправки на часы")
			return
		}
		in.Plan.Version = 0
		var original *model.Plan
		in.Plan.ID = 0
		in.Plan.Completed = false
		in.Plan.CompletedActivityID = ""
		in.Plan.CoachID = ""
		in.Plan.AssignmentID = 0
		if in.Replaces < 0 {
			fail(w, 400, "Некорректный план")
			return
		}
		if in.Replaces > 0 {
			if rel.Restrictions.HidePlans && uid == rel.CoachID {
				fail(w, 403, "Спортсмен закрыл планы")
				return
			}
			if a.Hub == nil {
				fail(w, 400, "Доступно после входа через Telegram")
				return
			}
			athlete, release, e := a.Hub.Acquire(rel.AthleteID)
			if e != nil {
				fail(w, 503, "Повторите позже")
				return
			}
			base, e := athlete.Store.Plan(in.Replaces)
			release()
			if e != nil {
				fail(w, 404, "Исходный план не найден")
				return
			}
			if base.Completed || (in.BaseVersion != nil && *in.BaseVersion != base.Version) {
				fail(w, 409, "Исходный план изменился или выполнен. Откройте его заново.")
				return
			}
			original = &base
		}
		id, e := s.AddAssignment(model.Assignment{Original: original, RelationID: rel.ID, SenderID: uid, Plan: in.Plan, ReplacesPlanID: in.Replaces})
		if e != nil {
			internal(w, e)
			return
		}
		reply(w, 201, map[string]int64{"id": id})
	})
	// Older clients must never be able to queue workouts in another account.
	route("POST /api/coaching/assignments/{id}/send", func(w http.ResponseWriter, r *http.Request) {
		fail(w, 403, "Только спортсмен может отправить принятую тренировку на свои часы")
	})
	route("PUT /api/coaching/assignments/{id}", func(w http.ResponseWriter, r *http.Request) {
		id, e := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if e != nil {
			fail(w, 404, "Предложение не найдено")
			return
		}
		item, e := s.Assignment(id)
		if e != nil {
			fail(w, 404, "Предложение не найдено")
			return
		}
		rel, e := s.Relationship(item.RelationID)
		if e != nil || rel.Status != "active" || (uid != rel.CoachID && uid != rel.AthleteID) || item.SenderID == uid {
			fail(w, 404, "Предложение не найдено")
			return
		}
		var in struct {
			Accept bool `json:"accept"`
			Copy   bool `json:"as_copy"`
		}
		if !decode(w, r, &in) {
			return
		}
		if item.Status != "pending" {
			if (item.Status == "accepted") != in.Accept {
				fail(w, 409, "По предложению уже принято другое решение")
				return
			}
			item.Original = nil
			reply(w, 200, item)
			return
		}
		if uid == rel.AthleteID {
			if !a.PlanMu.TryLock() {
				fail(w, 409, "Дождитесь завершения операции с тренировкой")
				return
			}
			defer a.PlanMu.Unlock()
			imported, err := a.Store.AssignmentPlan(id)
			if err != nil {
				internal(w, err)
				return
			}
			if imported > 0 {
				if err = s.DecideAssignment(id, "accepted", imported); err != nil {
					internal(w, err)
					return
				}
				if !in.Accept {
					fail(w, 409, "Тренировка уже принята")
					return
				}
				reply(w, 200, map[string]any{"status": "accepted", "plan_id": imported})
				return
			}
		}
		status := "declined"
		pid := int64(0)
		if in.Accept {
			if e := workout.ValidatePlan(item.Plan); e != nil {
				fail(w, 400, e.Error())
				return
			}
			status = "accepted"
			if uid == rel.CoachID { // Coach endorsement becomes a fresh offer for athlete consent.
				coach, e := s.Profile(uid)
				if e != nil || !coach.Trainer {
					fail(w, 403, "Включите режим тренера")
					return
				}
				if _, err := s.EndorseProposal(item, uid); err != nil {
					internal(w, err)
					return
				}
				reply(w, 200, map[string]string{"status": "accepted"})
				return
			} else {
				coach, e := s.Profile(rel.CoachID)
				if e != nil {
					internal(w, e)
					return
				}
				item.Plan.CoachID = coach.PublicID
				item.Plan.AssignmentID = item.ID
				target := item.ReplacesPlanID
				if in.Copy {
					target = 0
				}
				pid, e = a.Store.ImportAssignment(item.ID, item.Plan, target, item.Original)
				if errors.Is(e, store.ErrPlanConflict) {
					fail(w, 409, e.Error())
					return
				}
				if e != nil {
					internal(w, e)
					return
				}
				a.InvalidateForecast()
			}
		}
		if e = s.DecideAssignment(id, status, pid); e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, map[string]any{"status": status, "plan_id": pid})
	})
	route("GET /api/coaching/relationships/{id}/athlete", func(w http.ResponseWriter, r *http.Request) {
		rel, ok := relation(w, r)
		if !ok {
			return
		}
		if uid != rel.CoachID || a.Hub == nil {
			fail(w, 403, "Доступно тренеру после согласия спортсмена")
			return
		}
		athlete, release, e := a.Hub.Acquire(rel.AthleteID)
		if e != nil {
			fail(w, 503, "Повторите позже")
			return
		}
		defer release()
		const pageSize = 30
		before, cursor := r.URL.Query().Get("before"), r.URL.Query().Get("id")
		if (before == "") != (cursor == "") {
			fail(w, 400, "Некорректная граница страницы")
			return
		}
		var activities []model.Activity
		if !rel.Restrictions.HideHistory {
			activities, e = athlete.Store.ActivityPage(before, cursor, pageSize+1)
		}
		if e != nil {
			internal(w, e)
			return
		}
		more := len(activities) > pageSize
		if more {
			activities = activities[:pageSize]
		}
		var plans []model.Plan
		if before == "" && !rel.Restrictions.HidePlans {
			plans, e = athlete.Store.Plans()
		}
		if e != nil {
			internal(w, e)
			return
		}
		var feedback []model.Feedback
		if !rel.Restrictions.HideFeedback {
			feedback, e = s.PageFeedback(rel.AthleteID, activities)
		}
		if e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, map[string]any{"more": more, "activities": activities, "plans": plans, "feedback": feedback})
	})
	api.HandleFunc("GET /api/coaching/relationships/{id}/activities/{activity}/detail", func(w http.ResponseWriter, r *http.Request) {
		rel, ok := relation(w, r)
		if !ok {
			return
		}
		if uid != rel.CoachID || a.Hub == nil {
			fail(w, 403, "Доступно только тренеру")
			return
		}
		athlete, release, e := a.Hub.Acquire(rel.AthleteID)
		if e != nil {
			fail(w, 503, "Повторите позже")
			return
		}
		defer release()
		if rel.Restrictions.HideHistory {
			fail(w, 403, "История закрыта")
			return
		}
		id := r.PathValue("activity")
		if _, e = athlete.Store.Activity(id); e != nil {
			fail(w, 404, "Тренировка не найдена")
			return
		}
		d, e := athlete.Detail(r.Context(), "activity", id, false)
		// Never hold the consent lock across an external call. Recheck before disclosure.
		current, err := s.Relationship(rel.ID)
		if err != nil || current.Status != "active" || current.Restrictions.HideHistory {
			fail(w, 404, "Доступ отозван")
			return
		}
		if e != nil {
			detailError(w, e)
			return
		}
		if current.Restrictions.HideRoutes {
			d.Route = nil
		}
		reply(w, 200, d)
	})
	route("GET /api/feedback", func(w http.ResponseWriter, r *http.Request) {
		items, e := s.Feedback(uid)
		if e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, items)
	})
	route("PUT /api/activities/{id}/feedback", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if _, e := a.Store.Activity(id); e != nil {
			fail(w, 404, "Тренировка не найдена")
			return
		}
		var in model.Feedback
		if !decode(w, r, &in) {
			return
		}
		in.ActivityID = id
		if in.Effort < 1 || in.Effort > 10 || utf8.RuneCountInString(in.Comment) > 2000 {
			fail(w, 400, "Укажите сложность 1–10 и комментарий до 2000 символов")
			return
		}
		if e := s.SaveFeedback(uid, in); e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, in)
	})
}
