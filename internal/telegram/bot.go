package telegram

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"g-sign/internal/app"
	"g-sign/internal/garmin"
	"g-sign/internal/model"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type Bot struct {
	Hub  *app.Hub
	App  *app.App
	HTTP *http.Client
	Base string
}

func New(a *app.App) *Bot {
	return &Bot{App: a, HTTP: &http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, Base: "https://api.telegram.org"}
}
func (b *Bot) call(ctx context.Context, method string, payload any, result any) error {
	data, e := json.Marshal(payload)
	if e != nil {
		return e
	}
	req, e := http.NewRequestWithContext(ctx, "POST", b.Base+"/bot"+b.App.Config.BotToken+"/"+method, bytes.NewReader(data))
	if e != nil {
		return errors.New("invalid Telegram request")
	}
	req.Header.Set("Content-Type", "application/json")
	resp, e := b.HTTP.Do(req)
	if e != nil {
		return errors.New("Telegram connection failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("Telegram HTTP %d", resp.StatusCode)
	}
	var envelope struct {
		OK     bool            `json:"ok"`
		Result json.RawMessage `json:"result"`
	}
	if e = json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&envelope); e != nil {
		return errors.New("invalid Telegram response")
	}
	if !envelope.OK {
		return errors.New("Telegram request rejected")
	}
	if result != nil {
		return json.Unmarshal(envelope.Result, result)
	}
	return nil
}
func (b *Bot) Send(ctx context.Context, text string, button bool) error {
	p := map[string]any{"chat_id": b.App.Config.Owner, "text": text}
	if button {
		p["reply_markup"] = map[string]any{"inline_keyboard": [][]any{{map[string]any{"text": "Открыть G-Sign", "web_app": map[string]string{"url": b.App.Config.AppURL}}}}}
	}
	return b.call(ctx, "sendMessage", p, nil)
}

type update struct {
	ID      int64 `json:"update_id"`
	Message *struct {
		Text string `json:"text"`
		From *struct {
			ID int64 `json:"id"`
		} `json:"from"`
		Chat struct {
			ID   int64  `json:"id"`
			Type string `json:"type"`
		} `json:"chat"`
	} `json:"message"`
}

func (b *Bot) Poll(ctx context.Context) {
	// No webhook deletion: fail visibly if another deployment owns this bot.
	if e := b.call(ctx, "setMyCommands", map[string]any{"commands": []map[string]string{{"command": "start", "description": "Открыть G-Sign"}, {"command": "sync", "description": "Обновить данные Garmin"}, {"command": "today", "description": "Итоги дня"}, {"command": "week", "description": "За 7 дней"}, {"command": "month", "description": "За 30 дней"}}}, nil); e != nil {
		slog.Warn("Telegram commands setup failed", "error", e)
	}
	saved, e := b.App.Store.Get("telegram_offset")
	if e != nil {
		slog.Error("cannot read Telegram offset")
		return
	}
	offset, _ := strconv.ParseInt(string(saved), 10, 64)
	for ctx.Err() == nil {
		var updates []update
		e := b.call(ctx, "getUpdates", map[string]any{"offset": offset, "timeout": 30, "allowed_updates": []string{"message"}}, &updates)
		if e != nil {
			slog.Warn("Telegram polling failed", "error", e)
			if !pause(ctx, 5*time.Second) {
				return
			}
			continue
		}
		for _, u := range updates {
			if u.Message != nil && u.Message.From != nil && u.Message.From.ID > 0 && u.Message.Chat.ID == u.Message.From.ID && u.Message.Chat.Type == "private" && (u.Message.From.ID == b.App.Config.Owner || (b.Hub != nil && b.App.Config.Public)) {
				target := b
				var release func()
				if b.Hub != nil {
					user, done, err := b.Hub.Acquire(u.Message.From.ID)
					if err != nil {
						e = b.call(ctx, "sendMessage", map[string]any{"chat_id": u.Message.From.ID, "text": "G-Sign сейчас занят. Повторите /start через минуту."}, nil)
						if e != nil {
							pause(ctx, 5*time.Second)
							break
						}
						offset = u.ID + 1
						if e = b.App.Store.Put("telegram_offset", []byte(strconv.FormatInt(offset, 10))); e != nil {
							return
						}
						continue
					}
					release = done
					copy := *b
					copy.App = user
					copy.Hub = nil
					target = &copy
				}
				e = target.handle(ctx, u.Message.Text)
				if release != nil {
					release()
				}
				if e != nil {
					slog.Warn("Telegram command failed", "error", e)
					pause(ctx, 5*time.Second)
					break
				}
			}
			offset = u.ID + 1
			if e = b.App.Store.Put("telegram_offset", []byte(strconv.FormatInt(offset, 10))); e != nil {
				slog.Error("cannot save Telegram offset")
				return
			}
		}
	}
}
func (b *Bot) handle(ctx context.Context, text string) error {
	fields := strings.Fields(text)
	if len(fields) == 0 {
		return nil
	}
	cmd := strings.Split(fields[0], "@")[0]
	switch cmd {
	case "/start", "/help":
		return b.Send(ctx, "G-Sign · ваши данные Garmin\nПодключите Garmin в настройках Mini App.\n/sync — обновить\n/today · /week · /month — сводки\nАвтоматические отчёты: 10:00 и 23:00 в выбранном часовом поясе.", true)
	case "/sync":
		if b.App.StartSync() {
			return b.Send(ctx, "Синхронизация запущена. Прогресс и результат доступны в Mini App.", true)
		}
		return b.Send(ctx, "Синхронизация уже выполняется.", true)
	case "/today", "/week", "/month":
		days := 1
		if cmd == "/week" {
			days = 7
		}
		if cmd == "/month" {
			days = 30
		}
		report, e := b.Report(days, false)
		if e != nil {
			return e
		}
		return b.Send(ctx, report, true)
	default:
		return b.Send(ctx, "Используйте /start или кнопки Mini App. Ключ Garmin вводится только в настройках приложения.", true)
	}
}
func val(v *float64, suffix string) string {
	if v == nil {
		return "нет данных"
	}
	return fmt.Sprintf("%.0f%s", *v, suffix)
}
func duration(v *float64) string {
	if v == nil {
		return "нет данных"
	}
	mins := int(*v / 60)
	return fmt.Sprintf("%d ч %02d мин", mins/60, mins%60)
}
func (b *Bot) Report(period int, morning bool) (string, error) {
	ds, as, e := b.App.Range(period)
	if e != nil {
		return "", e
	}
	summary := model.Aggregate(ds, as, period)
	title := fmt.Sprintf("G-Sign · за %d дн.", period)
	if morning {
		title = "G-Sign · утренний отчёт"
	}
	text := fmt.Sprintf("%s\nДней с данными: %d из %d\nСон: %s\nПульс в покое: %s\nСредний пульс за день: %s\nПульс тренировок: %s\nHRV: %s\nСтресс: %s\nШаги: %s\nКалории: %s\nТренировки: %d · %.1f км · %.0f мин", title, summary.MeasuredDays, period, duration(summary.SleepSeconds), val(summary.RestingHR, " уд/мин"), val(summary.AverageHR, " уд/мин"), val(summary.TrainingHR, " уд/мин"), val(summary.HRV, " мс"), val(summary.Stress, " / 100"), val(summary.Steps, ""), val(summary.Calories, " ккал"), summary.Activities, summary.Distance/1000, summary.TrainingSeconds/60)
	if len(ds) > 0 {
		d := ds[len(ds)-1]
		text += fmt.Sprintf("\nПоследний день: %s\nBody Battery: %s", d.Date, val(d.BodyBattery, " / 100"))
		if morning {
			text += fmt.Sprintf("\nСон: глубокий %s · REM %s\nОценка сна: %s", duration(d.DeepSeconds), duration(d.REMSeconds), val(d.SleepScore, " / 100"))
		}
	}
	for i, a := range as {
		if i >= 5 {
			break
		}
		name := []rune(a.Name)
		if len(name) > 80 {
			name = name[:80]
		}
		text += fmt.Sprintf("\n• %s · %.1f км · %.0f мин · %s", string(name), a.Meters/1000, a.Seconds/60, val(a.AverageHR, " уд/мин"))
	}
	if morning {
		st, e := b.App.Store.Settings()
		if e != nil {
			return "", e
		}
		loc, e := time.LoadLocation(st.Timezone)
		if e != nil {
			return "", e
		}
		today := model.Date(time.Now().In(loc))
		plans, e := b.App.Store.Plans()
		if e != nil {
			return "", e
		}
		count := 0
		for _, p := range plans {
			if p.Date == today && !p.Completed && count < 5 {
				count++
				duration := fmt.Sprintf("%d мин", p.Minutes)
				if p.Workout != nil {
					duration = "по шагам"
				}
				if p.Time != "" {
					duration = p.Time + " · " + duration
				}
				text += fmt.Sprintf("\nПлан: %s · %s", p.Title, duration)
			}
		}
	}
	status, e := b.App.Status()
	if e != nil {
		return "", e
	}
	if status.LastSync != "" {
		text += "\nОбновлено: " + status.LastSync
	}
	if status.Error != "" {
		text += "\nПоследняя синхронизация завершилась ошибкой; показана сохранённая история."
	}
	return text, nil
}

// Due returns the latest report slot for this calendar day. A restart catches up
// the current slot; missed reports from previous days are not sent.
func Due(now time.Time) (string, bool) {
	hour := ""
	morning := false
	if now.Hour() >= 23 {
		hour = "23"
	} else if now.Hour() >= 10 {
		hour = "10"
		morning = true
	}
	if hour == "" {
		return "", false
	}
	return model.Date(now) + "/" + hour, morning
}
func (b *Bot) Schedule(ctx context.Context) {
	if b.Hub != nil {
		b.scheduleUsers(ctx)
		return
	}
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	var retryAfter time.Time
	for {
		b.scheduled(ctx, &retryAfter)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
func (b *Bot) scheduled(ctx context.Context, retryAfter *time.Time) {
	if time.Now().Before(*retryAfter) {
		return
	}
	st, e := b.App.Store.Settings()
	if e != nil {
		slog.Error("cannot load schedule settings")
		return
	}
	loc, e := time.LoadLocation(st.Timezone)
	if e != nil {
		return
	}
	slot, morning := Due(time.Now().In(loc))
	if slot == "" {
		return
	}
	sent, e := b.App.Store.Delivered(slot)
	if e != nil {
		slog.Error("cannot load report delivery")
		return
	}
	if sent {
		return
	}
	status, e := b.App.Status()
	if e != nil || !status.Connected {
		return
	}
	job, cancel := context.WithTimeout(ctx, 31*time.Minute)
	defer cancel()
	if e = b.App.SyncAndWait(job); e != nil {
		slog.Warn("scheduled sync failed", "error", e)
		*retryAfter = time.Now().Add(5 * time.Minute)
		if st.Notifications {
			errorSlot := slot + "/error"
			sent, err := b.App.Store.Delivered(errorSlot)
			if err == nil && !sent {
				if b.Send(ctx, syncFailureNotice(e), true) == nil {
					if err = b.App.Store.MarkDelivered(errorSlot); err != nil {
						slog.Error("cannot save error notification")
					}
				}
			}
		}
		return
	}
	// Do not label today's data as yesterday's evening report after a slow sync.
	if current, _ := Due(time.Now().In(loc)); current != slot {
		slog.Warn("expired report slot after sync", "slot", slot)
		return
	}
	st, e = b.App.Store.Settings()
	if e != nil || st.Timezone != loc.String() {
		return
	}
	if !st.Notifications {
		if e = b.App.Store.MarkDelivered(slot); e != nil {
			slog.Error("cannot save silent report slot")
		}
		return
	}
	report, e := b.Report(1, morning)
	if e == nil {
		e = b.Send(ctx, report, true)
	}
	if e != nil {
		slog.Warn("scheduled report failed", "error", e)
		*retryAfter = time.Now().Add(5 * time.Minute)
		return
	}
	if e = b.App.Store.MarkDelivered(slot); e != nil {
		slog.Error("cannot save report delivery")
	}
}
func pause(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

func syncFailureNotice(err error) string {
	var status garmin.StatusError
	if errors.As(err, &status) && status.Code == 429 {
		return "G-Sign: Garmin временно ограничил частоту запросов (HTTP 429). Ключ подключён; менять его не нужно. Загрузка продолжится автоматически после паузы."
	}
	return "G-Sign: не удалось обновить данные Garmin. Подробности доступны в Mini App. Повторим попытку автоматически."
}

// SendFile is invoked only by the authenticated owner's explicit export action.
func (b *Bot) SendFile(ctx context.Context, name string, data []byte) error {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	if e := form.WriteField("chat_id", strconv.FormatInt(b.App.Config.Owner, 10)); e != nil {
		return e
	}
	file, e := form.CreateFormFile("document", name)
	if e != nil {
		return e
	}
	if _, e = file.Write(data); e != nil {
		return e
	}
	if e = form.Close(); e != nil {
		return e
	}
	req, e := http.NewRequestWithContext(ctx, "POST", b.Base+"/bot"+b.App.Config.BotToken+"/sendDocument", &body)
	if e != nil {
		return errors.New("invalid Telegram file request")
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	response, e := b.HTTP.Do(req)
	if e != nil {
		return errors.New("Telegram file connection failed")
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return fmt.Errorf("Telegram HTTP %d", response.StatusCode)
	}
	var result struct {
		OK bool `json:"ok"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 65536)).Decode(&result) != nil || !result.OK {
		return errors.New("Telegram file delivery failed")
	}
	return nil
}
