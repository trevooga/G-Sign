package telegram

import (
	"context"
	"log/slog"
	"net/url"
	"time"
)

// AssignmentNotices runs once per bot, independently of scheduled reports.
func (b *Bot) AssignmentNotices(ctx context.Context) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			for i := 0; i < 20 && ctx.Err() == nil; i++ {
				more, err := b.sendAssignmentNotice(ctx)
				if err != nil {
					slog.Warn("Assignment notification failed", "error", err)
				}
				if !more || err != nil {
					break
				}
			}
		}
	}
}

func (b *Bot) sendAssignmentNotice(ctx context.Context) (bool, error) {
	id, athlete, err := b.App.Store.NextAssignmentNotice()
	if err != nil || id == 0 {
		return false, err
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	link, err := url.Parse(b.App.Config.AppURL)
	if err != nil {
		return false, err
	}
	query := link.Query()
	query.Set("section", "coaching")
	link.RawQuery = query.Encode()
	link.Fragment = ""
	payload := map[string]any{"chat_id": athlete, "text": "Тренер назначил вам тренировку. Откройте раздел «Тренер», чтобы принять или отклонить её.",
		"reply_markup": map[string]any{"inline_keyboard": [][]any{{map[string]any{"text": "Посмотреть тренировку", "web_app": map[string]string{"url": link.String()}}}}}}
	err = b.call(ctx, "sendMessage", payload, nil)
	if dbErr := b.App.Store.FinishAssignmentNotice(id, err == nil); dbErr != nil {
		return false, dbErr
	}
	return true, err
}
