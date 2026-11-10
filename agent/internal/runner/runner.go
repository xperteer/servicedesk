// Package runner führt die Prüfliste aus: Prüfliste holen (alle 5 Minuten), Prüfungen im eigenen Intervall mit
// begrenzter Parallelität ausführen, Ergebnisse gesammelt senden – mit Wiederholung, Backoff und Puffer, wenn der
// Server nicht erreichbar ist. Mindestens jede Minute geht ein Lebenszeichen hinaus.
package runner

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"time"

	"xperteer.com/servicedesk-agent/internal/api"
	"xperteer.com/servicedesk-agent/internal/checks"
	"xperteer.com/servicedesk-agent/internal/inventory"
)

// Client ist der Teil der Schnittstelle, den der Runner braucht (im Test nachgebildet).
type Client interface {
	Config(ctx context.Context) (api.Config, error)
	PostResults(ctx context.Context, info api.AgentInfo, results []api.Result) (api.ResultsResponse, error)
	PostInventory(ctx context.Context, inv inventory.Inventory) error
}

// State speichert Prüfliste und Puffer zwischen zwei Starts.
type State interface {
	WriteState(name string, data []byte) error
	ReadState(name string) ([]byte, error)
}

type Options struct {
	Client Client
	State  State
	Info   api.AgentInfo
	Log    *log.Logger
	// Concurrency: höchstens so viele Prüfungen gleichzeitig (Vorgabe 8).
	Concurrency int
	// BufferMax: höchstens so viele ungesendete Ergebnisse (Vorgabe 5000).
	BufferMax int
	// Für Tests verkürzbar: Takt des Planers, Sendetakt, kleinstes Intervall, Wartezeiten bei Fehlern.
	Tick          time.Duration
	SendEvery     time.Duration
	MinInterval   time.Duration
	BackoffMin    time.Duration
	BackoffMax    time.Duration
	ConfigRetry   time.Duration
	DefaultConfig time.Duration
	// Systemdiagnose: Erfassung (austauschbar für Tests), erster Lauf nach dem Start, regelmäßiger Abstand.
	CollectInventory func(ctx context.Context) inventory.Inventory
	InventoryDelay   time.Duration
	InventoryEvery   time.Duration
	// Updater spielt eine angebotene Programmdatei ein (nil: keine Aktualisierung). restart = true: Der Agent
	// beendet sich, damit der Dienst mit der neuen Datei startet. Nach einem Fehler folgt der nächste Versuch mit
	// derselben Version frühestens nach UpdateRetry.
	Updater     func(ctx context.Context, u api.Update) (restart bool, err error)
	UpdateRetry time.Duration
}

// ErrRestart: Run endete, weil eine neue Programmdatei eingespielt wurde.
var ErrRestart = errors.New("neue Version eingespielt – Neustart")

func (o *Options) defaults() {
	if o.Concurrency <= 0 {
		o.Concurrency = 8
	}
	if o.Tick <= 0 {
		o.Tick = time.Second
	}
	if o.SendEvery <= 0 {
		o.SendEvery = 10 * time.Second
	}
	if o.MinInterval <= 0 {
		o.MinInterval = 30 * time.Second
	}
	if o.BackoffMin <= 0 {
		o.BackoffMin = 5 * time.Second
	}
	if o.BackoffMax <= 0 {
		o.BackoffMax = 5 * time.Minute
	}
	if o.ConfigRetry <= 0 {
		o.ConfigRetry = 30 * time.Second
	}
	if o.DefaultConfig <= 0 {
		o.DefaultConfig = 5 * time.Minute
	}
	if o.Log == nil {
		o.Log = log.Default()
	}
	if o.CollectInventory == nil {
		o.CollectInventory = inventory.Collect
	}
	if o.InventoryDelay <= 0 {
		o.InventoryDelay = 20 * time.Second
	}
	if o.InventoryEvery <= 0 {
		o.InventoryEvery = 6 * time.Hour
	}
	if o.UpdateRetry <= 0 {
		o.UpdateRetry = 6 * time.Hour
	}
}

type entry struct {
	check    checks.Check
	runner   checks.Runner
	buildErr error
	interval time.Duration
	next     time.Time
	running  bool
}

type Runner struct {
	o         Options
	buf       *Buffer
	mu        sync.Mutex
	entries   map[string]*entry
	heartbeat time.Duration
	refresh   time.Duration
	maxBatch  int
	wake      chan struct{}
	invWake   chan struct{}
	invEvery  time.Duration
	cancel    context.CancelFunc
	restart   atomic.Bool
}

func New(o Options) *Runner {
	o.defaults()
	return &Runner{o: o, buf: NewBuffer(o.BufferMax), entries: map[string]*entry{}, heartbeat: 60 * time.Second, refresh: o.DefaultConfig, maxBatch: 500, wake: make(chan struct{}, 1), invWake: make(chan struct{}, 1), invEvery: o.InventoryEvery}
}

// Buffer (für Tests und „status“).
func (r *Runner) Buffer() *Buffer { return r.buf }

const (
	stateConfig = "config.json"
	stateBuffer = "buffer.json"
)

// Run läuft bis ctx endet; danach wird der Puffer gesichert.
func (r *Runner) Run(ctx context.Context) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	r.cancel = cancel
	r.restore()
	var wg sync.WaitGroup
	wg.Add(4)
	go func() { defer wg.Done(); r.inventoryLoop(ctx) }()
	go func() { defer wg.Done(); r.configLoop(ctx) }()
	go func() { defer wg.Done(); r.scheduleLoop(ctx) }()
	go func() { defer wg.Done(); r.sendLoop(ctx) }()
	wg.Wait()
	r.persist()
	if r.restart.Load() {
		return ErrRestart
	}
	return nil
}

// tryUpdate bietet dem Updater die Programmdatei aus der Prüfliste an; true, wenn der Agent neu starten soll.
func (r *Runner) tryUpdate(ctx context.Context, u *api.Update, failed *string, failedAt *time.Time) bool {
	if u == nil || r.o.Updater == nil {
		return false
	}
	if u.Version == *failed && time.Since(*failedAt) < r.o.UpdateRetry {
		return false
	}
	restart, err := r.o.Updater(ctx, *u)
	if err != nil {
		*failed, *failedAt = u.Version, time.Now()
		r.o.Log.Printf("Aktualisierung auf %s fehlgeschlagen: %v – neuer Versuch in %s", u.Version, err, r.o.UpdateRetry)
		return false
	}
	return restart
}

// restore: Prüfliste und Puffer vom letzten Lauf – so prüft der Agent auch weiter, wenn der Server beim Start
// nicht erreichbar ist (Ergebnisse werden nachgeliefert).
func (r *Runner) restore() {
	if r.o.State == nil {
		return
	}
	if data, err := r.o.State.ReadState(stateConfig); err == nil && data != nil {
		var cfg api.Config
		if json.Unmarshal(data, &cfg) == nil {
			r.apply(cfg, time.Now())
			r.o.Log.Printf("Prüfliste vom letzten Lauf geladen (%d Prüfungen)", len(cfg.Checks))
		}
	}
	if data, err := r.o.State.ReadState(stateBuffer); err == nil && data != nil {
		var results []api.Result
		if json.Unmarshal(data, &results) == nil {
			cutoff := time.Now().Add(-7 * 24 * time.Hour)
			kept := results[:0]
			for _, res := range results {
				if time.Time(res.At).After(cutoff) {
					kept = append(kept, res)
				}
			}
			r.buf.Push(kept...)
			if len(kept) > 0 {
				r.o.Log.Printf("%d ungesendete Ergebnisse vom letzten Lauf übernommen", len(kept))
			}
		}
		_ = r.o.State.WriteState(stateBuffer, []byte("[]"))
	}
}

func (r *Runner) persist() {
	if r.o.State == nil {
		return
	}
	data, err := json.Marshal(r.buf.Snapshot())
	if err == nil {
		err = r.o.State.WriteState(stateBuffer, data)
	}
	if err != nil {
		r.o.Log.Printf("Puffer konnte nicht gesichert werden: %v", err)
	}
}

// apply übernimmt eine Prüfliste. Bestehende Prüfungen behalten ihren Takt; neue starten gestaffelt.
func (r *Runner) apply(cfg api.Config, now time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if cfg.HeartbeatSeconds >= 15 && cfg.HeartbeatSeconds <= 600 {
		r.heartbeat = time.Duration(cfg.HeartbeatSeconds) * time.Second
	}
	if cfg.ConfigRefreshSeconds >= 60 && cfg.ConfigRefreshSeconds <= 3600 {
		r.refresh = time.Duration(cfg.ConfigRefreshSeconds) * time.Second
	}
	if cfg.MaxResultsPerRequest > 0 && cfg.MaxResultsPerRequest <= 500 {
		r.maxBatch = cfg.MaxResultsPerRequest
	}
	if cfg.InventoryIntervalSeconds >= 900 && cfg.InventoryIntervalSeconds <= 86400 {
		r.invEvery = time.Duration(cfg.InventoryIntervalSeconds) * time.Second
	}
	if cfg.InventoryRequested {
		r.RequestInventory()
	}
	next := make(map[string]*entry, len(cfg.Checks))
	for _, c := range cfg.Checks {
		interval := time.Duration(c.IntervalSeconds) * time.Second
		if interval < r.o.MinInterval {
			interval = r.o.MinInterval
		}
		if interval > time.Hour {
			interval = time.Hour
		}
		runner, err := checks.Build(c)
		if err != nil {
			r.o.Log.Printf("Prüfung „%s“ (%s) wird nicht ausgeführt: %v", c.Name, c.ID, err)
		}
		e := &entry{check: c, runner: runner, buildErr: err, interval: interval}
		if old, ok := r.entries[c.ID]; ok && old.interval == interval {
			e.next, e.running = old.next, old.running
		} else {
			stagger := interval
			if stagger > 10*time.Second {
				stagger = 10 * time.Second
			}
			e.next = now.Add(time.Duration(rand.Int64N(int64(stagger) + 1)))
		}
		next[c.ID] = e
	}
	r.entries = next
}

func (r *Runner) configLoop(ctx context.Context) {
	wait := time.Duration(0)
	unauthorizedLogged := false
	var updateFailed string
	var updateFailedAt time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		cfg, err := r.o.Client.Config(ctx)
		switch {
		case err == nil:
			unauthorizedLogged = false
			r.apply(cfg, time.Now())
			if r.o.State != nil {
				if data, err := json.Marshal(cfg); err == nil {
					_ = r.o.State.WriteState(stateConfig, data)
				}
			}
			if r.tryUpdate(ctx, cfg.Update, &updateFailed, &updateFailedAt) {
				r.restart.Store(true)
				r.cancel()
				return
			}
			r.mu.Lock()
			wait = r.refresh
			r.mu.Unlock()
		case errors.Is(err, api.ErrUnauthorized):
			// Gesperrt oder entfernt: nichts mehr prüfen, aber weiter nachfragen (Entsperren ist möglich).
			if !unauthorizedLogged {
				r.o.Log.Printf("Der Server lehnt den Agent-Schlüssel ab – Agent gesperrt oder entfernt. Prüfungen ruhen; neuer Versuch alle 5 Minuten.")
				unauthorizedLogged = true
			}
			r.apply(api.Config{}, time.Now())
			wait = r.o.DefaultConfig
		case ctx.Err() != nil:
			return
		default:
			r.o.Log.Printf("Prüfliste nicht abrufbar: %v – neuer Versuch in %s", err, r.o.ConfigRetry)
			wait = r.o.ConfigRetry
		}
	}
}

func (r *Runner) scheduleLoop(ctx context.Context) {
	sem := make(chan struct{}, r.o.Concurrency)
	ticker := time.NewTicker(r.o.Tick)
	defer ticker.Stop()
	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			for _, e := range r.due(now) {
				wg.Add(1)
				go func(e *entry) {
					defer wg.Done()
					select {
					case sem <- struct{}{}:
					case <-ctx.Done():
						r.finish(e, nil)
						return
					}
					defer func() { <-sem }()
					r.finish(e, r.execute(ctx, e))
				}(e)
			}
		}
	}
}

// due markiert fällige, nicht laufende Prüfungen als laufend und plant den nächsten Termin.
func (r *Runner) due(now time.Time) []*entry {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []*entry
	for _, e := range r.entries {
		if e.running || now.Before(e.next) {
			continue
		}
		e.running = true
		e.next = now.Add(e.interval)
		out = append(out, e)
	}
	return out
}

func (r *Runner) finish(e *entry, res *api.Result) {
	r.mu.Lock()
	e.running = false
	r.mu.Unlock()
	if res != nil {
		r.buf.Push(*res)
		if r.buf.Len() >= 100 {
			select {
			case r.wake <- struct{}{}:
			default:
			}
		}
	}
}

func (r *Runner) execute(ctx context.Context, e *entry) *api.Result {
	at := time.Now()
	var res checks.Result
	if e.buildErr != nil {
		res = checks.Result{Status: checks.Unknown, Message: "Prüfart oder Parameter beim Agenten ungültig: " + e.buildErr.Error()}
	} else {
		runCtx, cancel := context.WithTimeout(ctx, e.runner.Timeout()+2*time.Second)
		res = safeRun(runCtx, e.runner)
		cancel()
		if ctx.Err() != nil {
			return nil // beim Beenden abgebrochen – kein irreführendes Ergebnis
		}
	}
	return &api.Result{CheckID: e.check.ID, At: api.Timestamp(at), Status: string(res.Status), LatencyMs: res.LatencyMs, Message: res.Message, Warning: res.Warning}
}

// safeRun fängt Programmfehler einer Prüfung ab, damit eine einzelne Prüfung den Agenten nie beendet.
func safeRun(ctx context.Context, runner checks.Runner) (res checks.Result) {
	defer func() {
		if p := recover(); p != nil {
			res = checks.Result{Status: checks.Unknown, Message: "Interner Fehler der Prüfung"}
		}
	}()
	return runner.Run(ctx)
}

func (r *Runner) sendLoop(ctx context.Context) {
	backoff := time.Duration(0)
	lastSent := time.Time{}
	unauthorizedLogged := false
	for {
		r.mu.Lock()
		heartbeat, maxBatch := r.heartbeat, r.maxBatch
		r.mu.Unlock()
		wait := r.o.SendEvery
		if backoff > 0 {
			wait = backoff
		}
		select {
		case <-ctx.Done():
			// Letzter Versuch beim Beenden: kurz, ohne Wiederholung.
			if r.buf.Len() > 0 {
				flushCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				r.sendBatch(flushCtx, maxBatch)
				cancel()
			}
			return
		case <-time.After(wait):
		case <-r.wake:
			if backoff > 0 {
				continue
			}
		}
		if r.buf.Len() == 0 && time.Since(lastSent) < heartbeat {
			continue
		}
		err := r.sendBatch(ctx, maxBatch)
		var se *api.StatusError
		switch {
		case err == nil:
			backoff, lastSent, unauthorizedLogged = 0, time.Now(), false
			if r.buf.Len() > 0 {
				select {
				case r.wake <- struct{}{}:
				default:
				}
			}
		case errors.Is(err, api.ErrUnauthorized):
			if !unauthorizedLogged {
				r.o.Log.Printf("Ergebnisse abgelehnt: %v", err)
				unauthorizedLogged = true
			}
			backoff = r.o.BackoffMax
		case errors.As(err, &se) && !se.Retryable():
			// Dauerhaft abgelehnt (z. B. 400): diesen Teil verwerfen, sonst hinge der Puffer fest.
			r.o.Log.Printf("Ergebnisse vom Server abgelehnt und verworfen: %v", err)
			r.buf.Ack(min(maxBatch, r.buf.Len()), r.buf.Dropped())
			backoff = 0
		case ctx.Err() != nil:
		default:
			backoff = nextBackoff(backoff, r.o.BackoffMin, r.o.BackoffMax)
			if se != nil && se.RetryAfter > backoff {
				backoff = se.RetryAfter
			}
			r.o.Log.Printf("Senden fehlgeschlagen (%d Ergebnisse im Puffer): %v – neuer Versuch in %s", r.buf.Len(), err, backoff.Round(time.Second))
		}
	}
}

func (r *Runner) sendBatch(ctx context.Context, maxBatch int) error {
	dropped := r.buf.Dropped()
	batch := r.buf.Peek(maxBatch)
	res, err := r.o.Client.PostResults(ctx, r.o.Info, batch)
	if err != nil {
		return err
	}
	r.buf.Ack(len(batch), dropped)
	if res.InventoryRequested {
		r.RequestInventory()
	}
	for _, rej := range res.Rejected {
		r.o.Log.Printf("Ergebnis für Prüfung %s abgelehnt: %s", rej.CheckID, rej.Reason)
	}
	return nil
}

// nextBackoff verdoppelt die Wartezeit (mit Zufallsanteil gegen gleichzeitige Wiederholungen vieler Agenten).
func nextBackoff(current, minWait, maxWait time.Duration) time.Duration {
	next := current * 2
	if next < minWait {
		next = minWait
	}
	if next > maxWait {
		next = maxWait
	}
	jitter := time.Duration(rand.Int64N(int64(next)/5 + 1))
	return next - next/10 + jitter
}

// RequestInventory stößt eine Systemdiagnose an (z. B. weil im ServiceDesk „Aktualisieren“ gewählt wurde).
func (r *Runner) RequestInventory() {
	select {
	case r.invWake <- struct{}{}:
	default:
	}
}

// inventoryLoop erfasst die Systemdiagnose kurz nach dem Start, danach regelmäßig und auf Anforderung.
func (r *Runner) inventoryLoop(ctx context.Context) {
	wait := r.o.InventoryDelay
	lastSent := time.Time{}
	backoff := time.Duration(0)
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		case <-r.invWake:
			// Mehrfache Anforderungen kurz nach einer gesendeten Diagnose zusammenfassen.
			if !lastSent.IsZero() && time.Since(lastSent) < 30*time.Second {
				r.mu.Lock()
				wait = r.invEvery - time.Since(lastSent)
				r.mu.Unlock()
				continue
			}
		}
		collectCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
		inv := r.o.CollectInventory(collectCtx)
		cancel()
		sendCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
		err := r.o.Client.PostInventory(sendCtx, inv)
		cancel()
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			backoff = nextBackoff(backoff, r.o.BackoffMin, r.o.BackoffMax)
			r.o.Log.Printf("Systemdiagnose nicht gesendet: %v – neuer Versuch in %s", err, backoff.Round(time.Second))
			wait = backoff
			continue
		}
		backoff, lastSent = 0, time.Now()
		r.mu.Lock()
		wait = r.invEvery
		r.mu.Unlock()
	}
}
