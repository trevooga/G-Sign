// Package connect adapts the unofficial Python Garmin Connect client.
package connect

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"os/exec"
	"time"
)

//go:embed bridge.py
var bridge string

type Result struct {
	Sleep      json.RawMessage `json:"sleep,omitempty"`
	Deleted    bool            `json:"deleted,omitempty"`
	Tokens     string          `json:"tokens,omitempty"`
	MFA        json.RawMessage `json:"mfa,omitempty"`
	Account    string          `json:"account,omitempty"`
	Error      string          `json:"error,omitempty"`
	Devices    []Device        `json:"devices,omitempty"`
	WorkoutID  int64           `json:"workout_id,omitempty"`
	ScheduleID int64           `json:"schedule_id,omitempty"`
	Queued     bool            `json:"queued,omitempty"`
}
type Device struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}
type Runner interface {
	Run(context.Context, map[string]any) (Result, error)
}
type Python struct{ Path string }

func (p Python) Run(ctx context.Context, req map[string]any) (Result, error) {
	ctx, cancel := context.WithTimeout(ctx, 85*time.Second)
	defer cancel()
	path := p.Path
	if path == "" {
		path = "python3"
	}
	input, e := json.Marshal(req)
	if e != nil {
		return Result{}, errors.New("bridge input")
	}
	cmd := exec.CommandContext(ctx, path, "-I", "-c", bridge)
	cmd.Env = []string{"PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/tmp", "PYTHONDONTWRITEBYTECODE=1"}
	cmd.Stdin = bytes.NewReader(input)
	cmd.Stderr = io.Discard
	var out limitedBuffer
	cmd.Stdout = &out
	if e = cmd.Run(); e != nil {
		return Result{}, errors.New("Garmin Connect недоступен или время ожидания истекло. Проверьте результат в Garmin Connect перед повторной отправкой")
	}
	var r Result
	if json.Unmarshal(out.Bytes(), &r) != nil {
		return r, errors.New("Некорректный ответ модуля Garmin Connect")
	}
	return r, nil
}

type limitedBuffer struct{ bytes.Buffer }

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.Len()+len(p) > 2<<20 {
		return 0, errors.New("bridge output limit")
	}
	return b.Buffer.Write(p)
}
func Message(code string) string {
	switch code {
	case "rate_limit":
		return "Garmin ограничил запросы. Подождите несколько минут"
	case "auth":
		return "Сессия Garmin Connect отклонена. Подключитесь заново; при входе проверьте пароль и код"
	case "device":
		return "Устройство не найдено в подключённом аккаунте"
	case "ownership":
		return "Не удалось безопасно сопоставить тренировку Garmin с планом G-Sign. Операция остановлена"
	case "consent":
		return "Подтвердите необходимые согласия в Garmin Connect и повторите"
	case "library_limit":
		return "Слишком большая библиотека Garmin для безопасной проверки дубликатов"
	default:
		return "Garmin Connect не завершил запрос. Проверьте результат в Garmin Connect перед повтором"
	}
}

// Limited bounds Python process count across all Telegram users.
type Limited struct {
	Runner Runner
	Slots  chan struct{}
}

func (l *Limited) Run(ctx context.Context, req map[string]any) (Result, error) {
	select {
	case l.Slots <- struct{}{}:
		defer func() { <-l.Slots }()
		return l.Runner.Run(ctx, req)
	default:
		return Result{}, errors.New("Сервис отправки занят. Повторите через минуту")
	}
}
