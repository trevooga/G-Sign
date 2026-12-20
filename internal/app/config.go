package app

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
)

type Config struct {
	MaxTenants, SyncWorkers, ConnectWorkers int
	Public                                  bool
	Demo                                    bool
	Addr, DataDir, BotToken, AppURL, Python string
	Owner                                   int64
	Key                                     []byte
}

func ConfigFromEnv(demo bool) (Config, error) {
	c := Config{Public: os.Getenv("G_SIGN_PUBLIC") == "true", Python: os.Getenv("G_SIGN_PYTHON"), Demo: demo, Addr: os.Getenv("G_SIGN_ADDR"), DataDir: os.Getenv("G_SIGN_DATA_DIR"), BotToken: os.Getenv("TELEGRAM_BOT_TOKEN"), AppURL: os.Getenv("G_SIGN_APP_URL")}
	for _, item := range []struct {
		name  string
		value *int
		max   int
	}{
		{"G_SIGN_MAX_TENANTS", &c.MaxTenants, 512}, {"G_SIGN_SYNC_WORKERS", &c.SyncWorkers, 32}, {"G_SIGN_CONNECT_WORKERS", &c.ConnectWorkers, 32},
	} {
		if raw := os.Getenv(item.name); raw != "" {
			n, err := strconv.Atoi(raw)
			if err != nil || n < 1 || n > item.max || item.name == "G_SIGN_MAX_TENANTS" && n < 3 {
				return c, errors.New("invalid capacity: " + item.name)
			}
			*item.value = n
		}
	}
	if c.Addr == "" {
		c.Addr = "127.0.0.1:8088"
	}
	if c.DataDir == "" {
		c.DataDir = "data"
	}
	if demo {
		host, _, e := net.SplitHostPort(c.Addr)
		if e != nil || !(host == "localhost" || net.ParseIP(host).IsLoopback()) {
			return c, errors.New("demo must bind to a loopback address")
		}
		c.BotToken = ""
		return c, nil
	}
	var e error
	c.Owner, e = strconv.ParseInt(os.Getenv("TELEGRAM_OWNER_ID"), 10, 64)
	if e != nil || c.Owner <= 0 {
		return c, errors.New("TELEGRAM_OWNER_ID must be a positive numeric Telegram user ID")
	}
	if c.BotToken == "" {
		return c, errors.New("TELEGRAM_BOT_TOKEN is required")
	}
	u, e := url.Parse(c.AppURL)
	if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return c, errors.New("G_SIGN_APP_URL must be an HTTPS URL")
	}
	if e = os.MkdirAll(c.DataDir, 0700); e != nil {
		return c, e
	}
	if value := os.Getenv("G_SIGN_ENCRYPTION_KEY"); value != "" {
		c.Key, e = base64.StdEncoding.DecodeString(value)
		if e != nil || len(c.Key) != 32 {
			return c, errors.New("G_SIGN_ENCRYPTION_KEY must be 32 bytes encoded as base64")
		}
		return c, nil
	}
	path := filepath.Join(c.DataDir, "master.key")
	c.Key, e = os.ReadFile(path)
	if os.IsNotExist(e) {
		c.Key = make([]byte, 32)
		if _, e = rand.Read(c.Key); e != nil {
			return c, e
		}
		var f *os.File
		f, e = os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return c, e
		}
		_, e = f.Write(c.Key)
		closeErr := f.Close()
		if e == nil {
			e = closeErr
		}
	}
	if e != nil {
		return c, e
	}
	if len(c.Key) != 32 {
		return c, errors.New("invalid data/master.key; restore original encryption key")
	}
	if e = os.Chmod(path, 0600); e != nil {
		return c, e
	}
	return c, nil
}
