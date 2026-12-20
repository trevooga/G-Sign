package app

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"g-sign/internal/connect"
	"path/filepath"
	"strconv"
	"sync"
	"time"
)

var ErrCapacity = errors.New("Сервис занят. Повторите через минуту")
var ErrAccess = errors.New("Доступ запрещён")

// Hub owns one isolated application/database per authenticated Telegram user.
// The legacy owner's database and encryption key stay at their original paths.
type Hub struct {
	relations [256]sync.Mutex
	available chan struct{}
	Root      *App
	mu        sync.Mutex
	entries   map[int64]*tenant
	max       int
	closed    bool
	syncSlots chan struct{}
	runner    connect.Runner
}
type tenant struct {
	app  *App
	refs int
	used time.Time
}

func NewHub(root *App) (*Hub, error) {
	capacity, workers, bridges := root.Config.MaxTenants, root.Config.SyncWorkers, root.Config.ConnectWorkers
	if capacity == 0 {
		capacity = 32
	}
	if workers == 0 {
		workers = 2
	}
	if bridges == 0 {
		bridges = 2
	}
	h := &Hub{available: make(chan struct{}, capacity), Root: root, entries: map[int64]*tenant{}, max: capacity, syncSlots: make(chan struct{}, workers)}
	h.runner = &connect.Limited{Runner: root.Connect, Slots: make(chan struct{}, bridges)}
	root.Hub = h
	root.Connect = h.runner
	root.syncSlots = h.syncSlots
	if e := root.Store.RegisterUser(root.Config.Owner); e != nil {
		return nil, e
	}
	if e := root.Store.SeedReports(); e != nil {
		return nil, e
	}
	h.entries[root.Config.Owner] = &tenant{app: root, used: time.Now()}
	if e := h.RecoverImports(0); e != nil {
		h.Close()
		return nil, e
	}
	return h, nil
}
func userKey(master []byte, id int64) []byte {
	m := hmac.New(sha256.New, master)
	m.Write([]byte("g-sign:user-key:v1:" + strconv.FormatInt(id, 10)))
	return m.Sum(nil)
}
func (h *Hub) Acquire(id int64) (*App, func(), error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return nil, nil, ErrCapacity
	}
	if id <= 0 || (!h.Root.Config.Public && id != h.Root.Config.Owner) {
		return nil, nil, ErrAccess
	}
	t := h.entries[id]
	if t == nil {
		if len(h.entries) >= h.max {
			var oldest int64
			var stamp time.Time
			for uid, v := range h.entries {
				if uid == h.Root.Config.Owner || v.refs > 0 {
					continue
				}
				v.app.mu.Lock()
				busy := v.app.busy
				v.app.mu.Unlock()
				if busy {
					continue
				}
				if oldest == 0 || v.used.Before(stamp) {
					oldest = uid
					stamp = v.used
				}
			}
			if oldest == 0 {
				return nil, nil, ErrCapacity
			}
			h.entries[oldest].app.Close()
			delete(h.entries, oldest)
		}
		c := h.Root.Config
		c.Owner = id
		c.Key = userKey(c.Key, id)
		c.DataDir = filepath.Join(c.DataDir, "users", strconv.FormatInt(id, 10))
		a, e := New(h.Root.ctx, c)
		if e != nil {
			return nil, nil, e
		}
		a.Hub = h
		a.Connect = h.runner
		a.syncSlots = h.syncSlots
		if e = h.Root.Store.RegisterUser(id); e != nil {
			a.Close()
			return nil, nil, e
		}
		t = &tenant{app: a, used: time.Now()}
		h.entries[id] = t
	}
	t.refs++
	t.used = time.Now()
	var once sync.Once
	return t.app, func() {
		once.Do(func() {
			h.mu.Lock()
			t.refs--
			t.used = time.Now()
			notify := t.refs == 0 && len(h.entries) >= h.max && id != h.Root.Config.Owner
			h.mu.Unlock()
			if notify {
				select {
				case h.available <- struct{}{}:
				default:
				}
			}
		})
	}, nil
}

// Bounded stripes avoid retaining a mutex per historical relationship.
func (h *Hub) LockRelation(id int64) func() {
	m := &h.relations[uint64(id)%uint64(len(h.relations))]
	m.Lock()
	return m.Unlock
}
func (h *Hub) Workers() int              { return cap(h.syncSlots) }
func (h *Hub) UserIDs() ([]int64, error) { return h.Root.Store.UserIDs() }
func (h *Hub) Close() error {
	h.mu.Lock()
	h.closed = true
	apps := []*App{}
	for _, v := range h.entries {
		if v.app != h.Root {
			apps = append(apps, v.app)
		}
	}
	h.mu.Unlock()
	var err error
	for _, a := range apps {
		if e := a.Close(); e != nil {
			err = e
		}
	}
	return err
}

// Users are acquired only after signature verification, never from URL/body IDs.
func (h *Hub) Context() context.Context { return h.Root.ctx }

// Only top-level requests wait. Nested acquisitions must never queue while
// holding a lease needed by another tenant. The timer also covers sync jobs
// becoming idle without releasing a lease.
func (h *Hub) AcquireRequest(ctx context.Context, id int64) (*App, func(), error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	for {
		if ctx.Err() != nil {
			return nil, nil, ErrCapacity
		}
		a, release, e := h.Acquire(id)
		if e != ErrCapacity {
			return a, release, e
		}
		select {
		case <-ctx.Done():
			return nil, nil, ErrCapacity
		case <-h.available:
		case <-time.After(100 * time.Millisecond):
		}
	}
}
