package main

import (
	"context"
	"errors"
	"flag"
	"g-sign/internal/app"
	"g-sign/internal/telegram"
	"g-sign/internal/web"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"
	_ "time/tzdata"
)

func main() {
	if e := run(); e != nil {
		slog.Error("G-Sign stopped", "error", e)
		os.Exit(1)
	}
}
func run() error {
	demo := flag.Bool("demo", false, "run a local demo without Garmin or Telegram credentials")
	flag.Parse()
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	c, e := app.ConfigFromEnv(*demo)
	if e != nil {
		return e
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	a, e := app.New(ctx, c)
	if e != nil {
		return e
	}
	var hub *app.Hub
	var handler http.Handler = web.Handler(a)
	if !c.Demo {
		hub, e = app.NewHub(a)
		if e != nil {
			a.Close()
			return e
		}
		handler = web.PublicHandler(hub)
	}
	var services sync.WaitGroup
	if !c.Demo {
		bot := telegram.New(a)
		bot.Hub = hub
		services.Add(3)
		go func() { defer services.Done(); bot.AssignmentNotices(ctx) }()
		go func() { defer services.Done(); bot.Poll(ctx) }()
		go func() { defer services.Done(); bot.Schedule(ctx) }()
	}
	server := &http.Server{Addr: c.Addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 35 * time.Second, WriteTimeout: 120 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 32 << 10}
	errCh := make(chan error, 1)
	go func() {
		slog.Info("G-Sign listening", "address", c.Addr, "demo", c.Demo)
		errCh <- server.ListenAndServe()
	}()
	select {
	case <-ctx.Done():
	case e = <-errCh:
		if errors.Is(e, http.ErrServerClosed) {
			e = nil
		}
	}
	cancel()
	shutdown, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	if err := server.Shutdown(shutdown); err != nil {
		slog.Warn("HTTP shutdown interrupted")
		server.Close()
	}
	services.Wait()
	if hub != nil {
		if err := hub.Close(); err != nil && e == nil {
			e = err
		}
	}
	if err := a.Close(); e == nil {
		e = err
	}
	return e
}
