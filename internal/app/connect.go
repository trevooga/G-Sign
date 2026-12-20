package app

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"g-sign/internal/connect"
	"g-sign/internal/model"
	"g-sign/internal/security"
	"log/slog"
	"sort"
	"strconv"
	"strings"
	"time"
)

type connectSession struct {
	Tokens   string          `json:"tokens,omitempty"`
	Account  string          `json:"account,omitempty"`
	MFA      json.RawMessage `json:"mfa,omitempty"`
	Expires  int64           `json:"expires,omitempty"`
	Attempts int             `json:"attempts,omitempty"`
}
type ConnectState struct {
	Available bool   `json:"available"`
	Connected bool   `json:"connected"`
	Pending   bool   `json:"pending"`
	Reason    string `json:"reason"`
}
type Delivery struct {
	Marker     string `json:"marker"`
	Title      string `json:"title"`
	WorkoutID  int64  `json:"workout_id"`
	ScheduleID int64  `json:"schedule_id"`
	Hash       string `json:"hash"`
	Date       string `json:"date"`
	DeviceID   string `json:"device_id"`
	Queued     bool   `json:"queued"`
	UpdatedAt  string `json:"updated_at"`
}

func (a *App) connectSession() (connectSession, error) {
	var s connectSession
	b, e := a.Store.Get("connect_session")
	if e != nil || len(b) == 0 {
		return s, e
	}
	b, e = security.Open(a.Config.Key, b)
	if e != nil {
		return s, errors.New("Не удалось прочитать сессию Garmin Connect")
	}
	e = json.Unmarshal(b, &s)
	return s, e
}
func (a *App) saveConnect(s connectSession) error {
	b, e := json.Marshal(s)
	if e != nil {
		return e
	}
	b, e = security.Seal(a.Config.Key, b)
	if e != nil {
		return e
	}
	return a.Store.Put("connect_session", b)
}
func (a *App) ConnectStatus() ConnectState {
	if a.Config.Demo {
		return ConnectState{Reason: "Подключение аккаунта недоступно в деморежиме"}
	}
	s, e := a.connectSession()
	if e != nil {
		return ConnectState{Available: true, Reason: e.Error()}
	}
	return ConnectState{Available: true, Connected: s.Tokens != "", Pending: len(s.MFA) > 0 && time.Now().Unix() < s.Expires, Reason: "Отправка через неофициальный Garmin Connect. Получение на часах проверяется после синхронизации"}
}
func (a *App) callConnect(ctx context.Context, s *connectSession, req map[string]any) (connect.Result, error) {
	req["tokens"] = s.Tokens
	started := time.Now()
	r, e := a.Connect.Run(ctx, req)
	slog.Info("Garmin bridge", "action", req["action"], "duration_ms", time.Since(started).Milliseconds(), "ok", e == nil && r.Error == "", "timeout", errors.Is(ctx.Err(), context.DeadlineExceeded))
	if e != nil {
		return r, e
	}
	if r.Tokens != "" {
		s.Tokens = r.Tokens
		if e = a.saveConnect(*s); e != nil {
			return r, e
		}
	}
	if r.Error != "" {
		if r.Error == "auth" && req["action"] != "login" && req["action"] != "mfa" {
			s.Tokens = ""
			if e = a.saveConnect(*s); e != nil {
				return r, e
			}
		}
		return r, errors.New(connect.Message(r.Error))
	}
	return r, nil
}
func (a *App) LoginConnect(ctx context.Context, email, password, code string) (ConnectState, error) {
	if a.Config.Demo {
		return ConnectState{}, ErrDemoCredentials
	}
	if !a.connectMu.TryLock() {
		return ConnectState{}, errors.New("Операция Garmin Connect уже выполняется")
	}
	defer a.connectMu.Unlock()
	s, e := a.connectSession()
	if e != nil {
		return ConnectState{}, e
	}
	req := map[string]any{}
	if code != "" {
		if len(s.MFA) == 0 || time.Now().Unix() >= s.Expires || s.Attempts >= 5 {
			return ConnectState{}, errors.New("Время ввода кода истекло. Начните вход заново")
		}
		s.Attempts++
		if e = a.saveConnect(s); e != nil {
			return ConnectState{}, e
		}
		req = map[string]any{"action": "mfa", "mfa": s.MFA, "code": code}
	} else {
		if time.Since(a.connectAttempt) < 30*time.Second {
			return ConnectState{}, errors.New("Подождите 30 секунд перед повторным входом")
		}
		a.connectAttempt = time.Now()
		req = map[string]any{"action": "login", "email": email, "password": password}
	}
	// New credentials never replace a working session until successful authentication.
	r, e := a.Connect.Run(ctx, req)
	if e != nil {
		return ConnectState{}, e
	}
	if r.Error != "" {
		return ConnectState{}, errors.New(connect.Message(r.Error))
	}
	if len(r.MFA) > 0 {
		s = connectSession{MFA: r.MFA}
		s.Expires = time.Now().Add(15 * time.Minute).Unix()
		s.Attempts = 0
	} else {
		if r.Account == "" || r.Tokens == "" {
			return ConnectState{}, errors.New("Garmin не вернул сохраняемую сессию")
		}
		s = connectSession{Tokens: r.Tokens, Account: r.Account}
	}
	if e = a.saveConnect(s); e != nil {
		return ConnectState{}, e
	}
	return a.ConnectStatus(), nil
}
func (a *App) DisconnectConnect() error {
	if !a.connectMu.TryLock() {
		return errors.New("Дождитесь завершения операции Garmin Connect")
	}
	defer a.connectMu.Unlock()
	if e := a.Store.DeletePrefix("connect_sleep:"); e != nil {
		return e
	}
	return a.Store.Delete("connect_session")
}
func (a *App) ConnectDevices(ctx context.Context) ([]connect.Device, error) {
	if a.Config.Demo {
		return nil, ErrDemoCredentials
	}
	if !a.connectMu.TryLock() {
		return nil, errors.New("Операция Garmin Connect уже выполняется")
	}
	defer a.connectMu.Unlock()
	s, e := a.connectSession()
	if e != nil {
		return nil, e
	}
	if s.Tokens == "" {
		return nil, errors.New("Подключите Garmin Connect в настройках отправки тренировок")
	}
	r, e := a.callConnect(ctx, &s, map[string]any{"action": "devices"})
	return r.Devices, e
}
func deliveryKey(account string, id int64) string {
	h := sha256.Sum256([]byte(account))
	return fmt.Sprintf("connect_plan:%x:%d", h[:12], id)
}
func (a *App) DeliverPlan(ctx context.Context, id int64, device string) (Delivery, error) {
	var d Delivery
	if a.Config.Demo {
		return d, ErrDemoCredentials
	}
	if _, e := strconv.ParseUint(device, 10, 64); device != "" && (e != nil || device == "0") {
		return d, errors.New("Выберите устройство Garmin")
	}
	if !a.connectMu.TryLock() {
		return d, errors.New("Операция Garmin Connect уже выполняется")
	}
	defer a.connectMu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 110*time.Second)
	defer cancel()
	s, e := a.connectSession()
	if e != nil {
		return d, e
	}
	if s.Tokens == "" {
		return d, errors.New("Подключите Garmin Connect в настройках отправки тренировок")
	}
	p, e := a.Store.Plan(id)
	if e != nil {
		return d, e
	}
	k := deliveryKey(s.Account, id)
	b, e := a.Store.Get(k)
	if e != nil {
		return d, e
	}
	if len(b) > 0 {
		if e = json.Unmarshal(b, &d); e != nil {
			return d, e
		}
	}
	if d.Marker == "" {
		var nonce [16]byte
		if _, e = rand.Read(nonce[:]); e != nil {
			return d, e
		}
		d.Marker = "G-Sign ref:" + hex.EncodeToString(nonce[:])
		d.Title = p.Title
	}
	if p.Completed {
		return d, errors.New("План уже выполнен. Создайте копию для новой тренировки")
	}
	payload, e := connect.Payload(p, d.Marker)
	if e != nil {
		return d, e
	}
	devices, e := a.callConnect(ctx, &s, map[string]any{"action": "devices"})
	if e != nil {
		return d, e
	}
	if device == "" {
		device, e = a.lastDeliveredDevice(s.Account)
		if e != nil {
			return d, e
		}
		if device == "" && len(devices.Devices) == 1 {
			device = devices.Devices[0].ID
		}
		if device == "" {
			return d, errors.New("Последние часы не определены. Спортсмену нужно один раз выбрать устройство при отправке тренировки")
		}
	}
	found := false
	for _, v := range devices.Devices {
		if v.ID == device {
			found = true
			break
		}
	}
	if !found {
		return d, errors.New("Выбранное устройство не принадлежит подключённому аккаунту")
	}
	// Date is handled separately by the calendar stage.
	raw, _ := json.Marshal(payload)
	sum := sha256.Sum256(raw)
	hash := hex.EncodeToString(sum[:])
	changed := d.Hash != hash
	save := func() error {
		b, e := json.Marshal(d)
		if e != nil {
			return e
		}
		return a.Store.Put(k, b)
	}
	// Save the recovery marker before the first remote POST.
	if e = save(); e != nil {
		return d, e
	}
	if d.WorkoutID == 0 || changed {
		r, err := a.callConnect(ctx, &s, map[string]any{"action": "publish", "payload": payload, "marker": d.Marker, "lookup_name": d.Title, "workout_id": d.WorkoutID})
		if err != nil {
			return d, err
		}
		if r.WorkoutID <= 0 {
			return d, errors.New("Garmin не подтвердил создание тренировки")
		}
		d.WorkoutID = r.WorkoutID
		d.Hash = hash
		d.Title = p.Title
		d.Queued = false
		if e = save(); e != nil {
			return d, e
		}
	}
	if d.Date != p.Date || d.ScheduleID <= 0 {
		r, err := a.callConnect(ctx, &s, map[string]any{"action": "schedule", "workout_id": d.WorkoutID, "schedule_id": d.ScheduleID, "date": p.Date})
		if err != nil {
			return d, err
		}
		if r.ScheduleID <= 0 {
			return d, errors.New("Garmin не подтвердил запись в календаре")
		}
		d.ScheduleID = r.ScheduleID
		d.Date = p.Date
		d.Queued = false
		if e = save(); e != nil {
			return d, e
		}
	}
	{ // Reconcile the actual device queue on every explicit button press.
		r, err := a.callConnect(ctx, &s, map[string]any{"action": "queue", "workout_id": d.WorkoutID, "device_id": device, "changed": changed})
		if err != nil {
			return d, err
		}
		if !r.Queued {
			return d, errors.New("Garmin не подтвердил очередь отправки")
		}
		d.Queued = true
		d.DeviceID = device
		d.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		if e = save(); e != nil {
			return d, e
		}
	}
	if e = a.Store.Put(lastDeviceKey(s.Account), []byte(device)); e != nil {
		return d, e
	}
	return d, nil
}

// PublicationStates describes the last acknowledgement, never physical watch delivery.
func (a *App) PublicationStates(plans []model.Plan) (map[string]bool, map[string]string, error) {
	published := map[string]bool{}
	states := map[string]string{}
	if a.Config.Demo {
		return published, states, nil
	}
	session, err := a.connectSession()
	if err != nil || session.Account == "" {
		return published, states, err
	}
	rows, err := a.Store.ValuesWithPrefix(publicationPrefix(session.Account))
	if err != nil {
		return nil, nil, err
	}
	for _, p := range plans {
		b, ok := rows[deliveryKey(session.Account, p.ID)]
		if !ok {
			continue
		}
		key := strconv.FormatInt(p.ID, 10)
		var d Delivery
		if json.Unmarshal(b, &d) != nil || d.Marker == "" || d.WorkoutID <= 0 {
			states[key] = "unknown"
			continue
		}
		published[key] = true
		payload, e := connect.Payload(p, d.Marker)
		raw, err := json.Marshal(payload)
		hash := sha256.Sum256(raw)
		switch {
		case d.Hash == "":
			states[key] = "published"
		case e != nil || err != nil || d.Hash != hex.EncodeToString(hash[:]) || d.Date != "" && d.Date != p.Date:
			states[key] = "outdated"
		case d.ScheduleID <= 0 || d.Date == "":
			states[key] = "published"
		case !d.Queued:
			states[key] = "scheduled"
		default:
			states[key] = "queued"
		}
	}
	return published, states, nil
}

func (a *App) DeleteGarminPlan(ctx context.Context, id int64) error {
	if a.Config.Demo {
		return ErrDemoCredentials
	}
	if !a.connectMu.TryLock() {
		return errors.New("Операция Garmin Connect уже выполняется")
	}
	defer a.connectMu.Unlock()
	if _, e := a.Store.Plan(id); e != nil {
		return errors.New("План не найден")
	}
	s, e := a.connectSession()
	if e != nil {
		return e
	}
	if s.Tokens == "" {
		return errors.New("Подключите Garmin Connect для удаления опубликованного плана")
	}
	key := deliveryKey(s.Account, id)
	b, e := a.Store.Get(key)
	if e != nil {
		return e
	}
	if len(b) == 0 {
		return errors.New("Этот план не опубликован через G-Sign в подключённом аккаунте")
	}
	var d Delivery
	if json.Unmarshal(b, &d) != nil || d.Marker == "" {
		return errors.New("Нет безопасной ссылки на тренировку Garmin")
	}
	r, e := a.callConnect(ctx, &s, map[string]any{"action": "delete", "workout_id": d.WorkoutID, "schedule_id": d.ScheduleID, "marker": d.Marker, "lookup_name": d.Title})
	if e != nil {
		return e
	}
	if !r.Deleted {
		return errors.New("Garmin не подтвердил удаление")
	}
	return a.Store.Delete(key)
}

type Publication struct {
	Ref       string `json:"ref"`
	PlanID    int64  `json:"plan_id"`
	Title     string `json:"title"`
	Date      string `json:"date"`
	Local     bool   `json:"local"`
	Confirmed bool   `json:"confirmed"`
}

func publicationPrefix(account string) string {
	return strings.TrimSuffix(deliveryKey(account, 0), "0")
}
func (a *App) Publications() ([]Publication, error) {
	out := []Publication{}
	if a.Config.Demo {
		return out, nil
	}
	s, e := a.connectSession()
	if e != nil {
		return nil, e
	}
	if s.Account == "" {
		return out, nil
	}
	rows, e := a.Store.ValuesWithPrefix(publicationPrefix(s.Account))
	if e != nil {
		return nil, e
	}
	plans, e := a.Store.Plans()
	if e != nil {
		return nil, e
	}
	local := map[int64]bool{}
	for _, p := range plans {
		local[p.ID] = true
	}
	for key, b := range rows {
		id, e := strconv.ParseInt(strings.TrimPrefix(key, publicationPrefix(s.Account)), 10, 64)
		if e != nil || id < 1 {
			continue
		}
		var d Delivery
		if json.Unmarshal(b, &d) != nil || d.Marker == "" {
			continue
		}
		out = append(out, Publication{Ref: key, PlanID: id, Title: d.Title, Date: d.Date, Local: local[id], Confirmed: d.WorkoutID > 0})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].PlanID > out[j].PlanID })
	return out, nil
}

// A publication remains deletable after its local plan has been removed. The
// reference binds both the current Garmin account and this tenant's own ledger.
func (a *App) DeletePublication(ctx context.Context, ref string) error {
	return a.publicationAction(ctx, ref, false)
}

var ErrNotConfirmed = errors.New("Публикация не найдена в библиотеке Garmin")

func (a *App) VerifyPublication(ctx context.Context, ref string) error {
	return a.publicationAction(ctx, ref, true)
}
func (a *App) publicationAction(ctx context.Context, ref string, verify bool) error {
	if a.Config.Demo {
		return ErrDemoCredentials
	}
	if !a.connectMu.TryLock() {
		return errors.New("Операция Garmin Connect уже выполняется")
	}
	defer a.connectMu.Unlock()
	s, e := a.connectSession()
	if e != nil {
		return e
	}
	if s.Tokens == "" {
		return errors.New("Подключите Garmin Connect для работы с публикациями")
	}
	prefix := publicationPrefix(s.Account)
	if !strings.HasPrefix(ref, prefix) {
		return errors.New("Публикация не относится к подключённому аккаунту")
	}
	id, e := strconv.ParseInt(strings.TrimPrefix(ref, prefix), 10, 64)
	if e != nil || id < 1 || ref != deliveryKey(s.Account, id) {
		return errors.New("Некорректная ссылка публикации")
	}
	b, e := a.Store.Get(ref)
	if e != nil {
		return e
	}
	if len(b) == 0 {
		if verify {
			return ErrNotConfirmed
		}
		return nil
	}
	var d Delivery
	if json.Unmarshal(b, &d) != nil || d.Marker == "" {
		return errors.New("Нет безопасной ссылки на тренировку Garmin")
	}
	if verify {
		r, err := a.callConnect(ctx, &s, map[string]any{"action": "verify", "workout_id": d.WorkoutID, "marker": d.Marker, "lookup_name": d.Title})
		if err != nil {
			return err
		}
		if r.WorkoutID == d.WorkoutID && r.WorkoutID > 0 {
			return nil
		}
		// Keep the marker for safe retry. An ID recovered after a lost response
		// says nothing about the remote payload or delivery to a device.
		d.WorkoutID = r.WorkoutID
		d.ScheduleID = 0
		d.Date = ""
		d.Hash = ""
		d.Queued = false
		d.UpdatedAt = ""
		raw, err := json.Marshal(d)
		if err != nil {
			return err
		}
		if err = a.Store.Put(ref, raw); err != nil {
			return err
		}
		if r.WorkoutID <= 0 {
			return ErrNotConfirmed
		}
		return nil
	}
	r, e := a.callConnect(ctx, &s, map[string]any{"action": "delete", "workout_id": d.WorkoutID, "schedule_id": d.ScheduleID, "marker": d.Marker, "lookup_name": d.Title})
	if e != nil {
		return e
	}
	if !r.Deleted {
		return errors.New("Garmin не подтвердил удаление")
	}
	return a.Store.Delete(ref)
}

func lastDeviceKey(account string) string {
	h := sha256.Sum256([]byte(account))
	return fmt.Sprintf("connect_last_device:%x", h[:12])
}

// Prefer the durable last successful queue acknowledgment. Older installations
// recover from their account-scoped delivery ledger without guessing a device.
func (a *App) lastDeliveredDevice(account string) (string, error) {
	b, e := a.Store.Get(lastDeviceKey(account))
	if e != nil {
		return "", e
	}
	if len(b) > 0 {
		return string(b), nil
	}
	rows, e := a.Store.ValuesWithPrefix(publicationPrefix(account))
	if e != nil {
		return "", e
	}
	latest, device := "", ""
	ambiguous := false
	for _, raw := range rows {
		var d Delivery
		if json.Unmarshal(raw, &d) != nil || !d.Queued || d.DeviceID == "" || d.UpdatedAt == "" {
			continue
		}
		if d.UpdatedAt > latest {
			latest = d.UpdatedAt
			device = d.DeviceID
			ambiguous = false
		} else if d.UpdatedAt == latest && device != d.DeviceID {
			ambiguous = true
		}
	}
	if ambiguous {
		return "", nil
	}
	return device, nil
}
