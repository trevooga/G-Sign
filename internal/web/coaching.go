package web

import (
	"encoding/json"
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
	s := socialStore(a)
	_, e := s.EnsureProfile(a.Config.Owner)
	if e != nil {
		return e
	}
	if a.Config.Demo {
		return nil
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
	return s.UpdateIdentity(model.Profile{UserID: a.Config.Owner, Username: u.Username, Name: strings.TrimSpace(u.First + " " + u.Last), Avatar: avatar})
}
func coachingRoutes(api *http.ServeMux, a *app.App) {
	s := socialStore(a)
	uid := a.Config.Owner
	// Consent checks, decisions and revocations are serialized across tenants so
	// an approval cannot race a revoked relationship or a duplicate HTTP request.
	route := func(pattern string, fn http.HandlerFunc) {
		api.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if a.Hub != nil {
				if r.Method == "GET" {
					a.Hub.CoachingMu.RLock()
					defer a.Hub.CoachingMu.RUnlock()
				} else {
					a.Hub.CoachingMu.Lock()
					defer a.Hub.CoachingMu.Unlock()
				}
			}
			fn(w, r)
		})
	}
	route("GET /api/coaching", func(w http.ResponseWriter, r *http.Request) {
		p, e := s.EnsureProfile(uid)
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
		for i := range items {
			if !items[i].FromCoach {
				continue
			}
			rel := relMap[items[i].RelationID]
			athlete := a
			release := func() {}
			if a.Hub != nil {
				var err error
				athlete, release, err = a.Hub.Acquire(rel.AthleteID)
				if err != nil {
					fail(w, 503, "Не удалось загрузить состояния тренировок")
					return
				}
			} else if uid != rel.AthleteID {
				continue
			}
			err := assignmentState(athlete, &items[i])
			release()
			if err != nil {
				internal(w, err)
				return
			}
			items[i].Delivery, err = s.AssignmentDelivery(items[i].ID)
			if err != nil {
				internal(w, err)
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
			Accept bool `json:"accept"`
		}
		if !decode(w, r, &in) {
			return
		}
		if e = s.ChangeRelationship(id, uid, in.Accept); e != nil {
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
			Plan     model.Plan `json:"plan"`
			Replaces int64      `json:"replaces_plan_id"`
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
			if a.Hub == nil {
				fail(w, 400, "Доступно после входа через Telegram")
				return
			}
			athlete, release, e := a.Hub.Acquire(rel.AthleteID)
			if e != nil {
				fail(w, 503, "Повторите позже")
				return
			}
			_, e = athlete.Store.Plan(in.Replaces)
			release()
			if e != nil {
				fail(w, 404, "Исходный план не найден")
				return
			}
		}
		id, e := s.AddAssignment(model.Assignment{RelationID: rel.ID, SenderID: uid, Plan: in.Plan, ReplacesPlanID: in.Replaces})
		if e != nil {
			internal(w, e)
			return
		}
		if uid == rel.CoachID && a.Hub != nil {
			athlete, release, err := a.Hub.Acquire(rel.AthleteID)
			if err != nil {
				fail(w, 503, "Назначение сохранено. Повторите отправку позже")
				return
			}
			defer release()
			coach, err := s.Profile(uid)
			if err != nil {
				internal(w, err)
				return
			}
			item, err := s.Assignment(id)
			if err != nil {
				internal(w, err)
				return
			}
			if _, err = prepareAssignment(s, athlete, item, coach, false); err != nil {
				internal(w, err)
				return
			}
		}
		reply(w, 201, map[string]int64{"id": id})
	})
	route("POST /api/coaching/assignments/{id}/send", func(w http.ResponseWriter, r *http.Request) {
		id, e := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if e != nil || a.Hub == nil {
			fail(w, 404, "Назначение не найдено")
			return
		}
		var input struct {
			Restore bool `json:"restore"`
		}
		if !decode(w, r, &input) {
			return
		}
		item, e := s.Assignment(id)
		if e != nil {
			fail(w, 404, "Назначение не найдено")
			return
		}
		rel, e := s.Relationship(item.RelationID)
		if e != nil || rel.Status != "active" || rel.CoachID != uid || item.SenderID != uid || (item.Status != "pending" && item.Status != "accepted" && item.Status != "assigned") {
			fail(w, 404, "Назначение не найдено или доступ отозван")
			return
		}
		coach, e := s.Profile(uid)
		if e != nil || !coach.Trainer {
			fail(w, 403, "Включите режим тренера")
			return
		}
		if e = workout.ValidatePlan(item.Plan); e != nil {
			fail(w, 400, e.Error())
			return
		}
		athlete, release, e := a.Hub.Acquire(rel.AthleteID)
		if e != nil {
			fail(w, 503, "Повторите позже")
			return
		}
		defer release()
		if !athlete.ConnectStatus().Connected {
			fail(w, 409, "У спортсмена не подключён Garmin Connect")
			return
		}
		if e = assignmentState(athlete, &item); e != nil {
			internal(w, e)
			return
		}
		if (item.ClientState == "modified" || item.ClientState == "deleted" || item.ClientState == "replaced") && !input.Restore {
			fail(w, 409, "Спортсмен изменил или удалил план. Подтвердите восстановление назначенного варианта перед повторной отправкой")
			return
		}
		pid, e := prepareAssignment(s, athlete, item, coach, input.Restore)
		if e != nil {
			fail(w, 409, e.Error())
			return
		}
		result, e := athlete.DeliverPlan(r.Context(), pid, "")
		if e != nil {
			if err := s.RecordAssignmentDelivery(id, "", e.Error()); err != nil {
				internal(w, err)
				return
			}
			fail(w, 400, e.Error())
			return
		}
		if e = s.RecordAssignmentDelivery(id, result.UpdatedAt, ""); e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, map[string]any{"queued": result.Queued, "queued_at": result.UpdatedAt, "plan_id": pid, "message": "Тренировка поставлена в очередь последних использованных часов спортсмена. Получение произойдёт при синхронизации Garmin"})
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
		}
		if !decode(w, r, &in) {
			return
		}
		if item.Status != "pending" {
			reply(w, 200, item)
			return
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
				endorsedID, err := s.EndorseProposal(item, uid)
				e = err
				if e != nil {
					internal(w, e)
					return
				}
				if endorsedID > 0 && a.Hub != nil {
					athlete, release, err := a.Hub.Acquire(rel.AthleteID)
					if err != nil {
						fail(w, 503, "Предложение согласовано. Повторите отправку позже")
						return
					}
					defer release()
					offer, err := s.Assignment(endorsedID)
					if err != nil {
						internal(w, err)
						return
					}
					if _, err = prepareAssignment(s, athlete, offer, coach, false); err != nil {
						internal(w, err)
						return
					}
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
				pid, e = a.Store.ImportAssignment(item.ID, item.Plan, item.ReplacesPlanID)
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
		activities, e := athlete.Store.Activities("0001-01-01", "9999-12-31")
		if e != nil {
			internal(w, e)
			return
		}
		plans, e := athlete.Store.Plans()
		if e != nil {
			internal(w, e)
			return
		}
		feedback, e := s.Feedback(rel.AthleteID)
		if e != nil {
			internal(w, e)
			return
		}
		reply(w, 200, map[string]any{"activities": activities, "plans": plans, "feedback": feedback})
	})
	route("GET /api/coaching/relationships/{id}/activities/{activity}/detail", func(w http.ResponseWriter, r *http.Request) {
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
		id := r.PathValue("activity")
		if _, e = athlete.Store.Activity(id); e != nil {
			fail(w, 404, "Тренировка не найдена")
			return
		}
		d, e := athlete.Detail(r.Context(), "activity", id, false)
		if e != nil {
			detailError(w, e)
			return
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
