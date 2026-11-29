package pos

import (
	"context"
	"crypto/elliptic"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"core/internal/auth"
	"core/internal/payment"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// fakeTerm is a scripted terminal provider.
type fakeTerm struct {
	mu          sync.Mutex
	status      payment.TerminalStatus // what Status answers
	afterCancel payment.TerminalStatus // set by Cancel when not empty
	startErr    error
	statusErr   error
	starts      []payment.TerminalPayment
	statusCalls int
	lookups     [][2]string // (clientTxID, reference) per Status call
	cancels     []string
}

func (f *fakeTerm) Configured(context.Context, uuid.UUID) (bool, error) { return true, nil }
func (f *fakeTerm) PairReader(_ context.Context, _ uuid.UUID, code, name string) (payment.Reader, error) {
	if code == "BAD" {
		return payment.Reader{}, errors.New("no pending reader")
	}
	return payment.Reader{ID: "rdr_" + code, Name: name, Status: "processing"}, nil
}
func (f *fakeTerm) Readers(context.Context, uuid.UUID) ([]payment.Reader, error) { return nil, nil }
func (f *fakeTerm) StartPayment(_ context.Context, _ uuid.UUID, _ string, req payment.TerminalPayment) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.starts = append(f.starts, req)
	return "ctx_" + req.Reference, f.startErr
}
func (f *fakeTerm) Status(_ context.Context, _ uuid.UUID, clientTx, ref string) (payment.TerminalStatus, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.statusCalls++
	f.lookups = append(f.lookups, [2]string{clientTx, ref})
	return f.status, f.statusErr
}
func (f *fakeTerm) Cancel(_ context.Context, _ uuid.UUID, reader string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.cancels = append(f.cancels, reader)
	if f.afterCancel != "" {
		f.status = f.afterCancel
	}
	return nil
}

type cardEnv struct {
	app            *orm.App
	tenant         uuid.UUID
	h              *Handler
	term           *fakeTerm
	market, device uuid.UUID
}

func newCardEnv(t *testing.T, reader string) *cardEnv {
	t.Helper()
	app, tenant := setup(t)
	f := &fakeTerm{status: payment.TerminalPending}
	h := NewHandler(app.DB, "master", "https://erp.test/")
	h.terminal = func(context.Context, uuid.UUID) (payment.RegisteredTerminal, bool, error) {
		return payment.RegisteredTerminal{Name: "fake", Provider: f}, true, nil
	}
	h.lookup = func(name string) (payment.TerminalProvider, bool) { return f, name == "fake" }
	m := seedMarket(t, app, tenant)
	if _, err := app.DB.Exec(context.Background(), `UPDATE pos_market SET reader_id=$2 WHERE id=$1`, m, reader); err != nil {
		t.Fatal(err)
	}
	d, err := h.RegisterDevice(context.Background(), tenant, "till", pubKey(t, elliptic.P256()))
	if err != nil {
		t.Fatal(err)
	}
	return &cardEnv{app: app, tenant: tenant, h: h, term: f, market: m, device: d.ID}
}

// do calls a route as a caller of tenant (uuid.Nil: anonymous, public group only).
func (env *cardEnv) do(t *testing.T, tenant uuid.UUID, method, path, body string) (int, map[string]any) {
	t.Helper()
	e := echo.New()
	env.h.Mount(e, func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			c.SetRequest(c.Request().WithContext(auth.SetIdentity(c.Request().Context(), auth.Identity{UserID: uuid.New(), TenantID: tenant})))
			return next(c)
		}
	})
	env.h.MountPublic(e.Group("/api/v1/public"))
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	var m map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &m)
	return rec.Code, m
}

func (env *cardEnv) start(t *testing.T, amount string) string {
	t.Helper()
	code, m := env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments",
		`{"device_id":"`+env.device.String()+`","market_id":"`+env.market.String()+`","amount":`+amount+`}`)
	if code != 201 || m["status"] != "pending" {
		t.Fatalf("start: %d %v", code, m)
	}
	return m["id"].(string)
}

// age makes the row's last refresh older than the 2 s throttle.
func (env *cardEnv) age(t *testing.T, id string) {
	t.Helper()
	if _, err := env.app.DB.Exec(context.Background(), `UPDATE pos_card_payment SET updated_at = now() - interval '3 seconds' WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
}

func (env *cardEnv) dbStatus(t *testing.T, id string) string {
	t.Helper()
	var s string
	_ = env.app.DB.QueryRow(context.Background(), `SELECT status FROM pos_card_payment WHERE id=$1`, id).Scan(&s)
	return s
}

func TestCardPayment_Flow(t *testing.T) {
	env := newCardEnv(t, "rdr_1")
	id := env.start(t, "1550")
	if len(env.term.starts) != 1 {
		t.Fatalf("starts %d", len(env.term.starts))
	}
	got := env.term.starts[0]
	if got.Amount != 1550 || got.Currency != "EUR" || got.Reference != id ||
		got.ReturnURL != "https://erp.test/api/v1/public/pos/card_payments/"+id+"/notify" {
		t.Errorf("payment %+v", got)
	}
	var ctxID string
	_ = env.app.DB.QueryRow(context.Background(), `SELECT client_transaction_id FROM pos_card_payment WHERE id=$1`, id).Scan(&ctxID)
	if ctxID != "ctx_"+id {
		t.Errorf("client_transaction_id %q", ctxID)
	}

	// Polled at once: throttled, the provider isn't asked.
	if code, m := env.do(t, env.tenant, "GET", "/api/v1/pos/card_payments/"+id, ""); code != 200 || m["status"] != "pending" || m["amount"] != 1550.0 {
		t.Fatalf("poll: %d %v", code, m)
	}
	if env.term.statusCalls != 0 {
		t.Errorf("status asked %d times within 2 s", env.term.statusCalls)
	}
	env.term.status = payment.TerminalSuccessful
	env.age(t, id)
	if code, m := env.do(t, env.tenant, "GET", "/api/v1/pos/card_payments/"+id, ""); code != 200 || m["status"] != "successful" {
		t.Fatalf("poll: %d %v", code, m)
	}
	if env.term.statusCalls != 1 {
		t.Errorf("status calls %d", env.term.statusCalls)
	}
	// Another tenant doesn't see it.
	if code, _ := env.do(t, uuid.New(), "GET", "/api/v1/pos/card_payments/"+id, ""); code != 404 {
		t.Errorf("other tenant: %d", code)
	}
}

func TestCardPayment_CancelRaceSuccessful(t *testing.T) {
	env := newCardEnv(t, "rdr_1")
	id := env.start(t, "800")
	env.term.afterCancel = payment.TerminalSuccessful // the card went through while terminating
	code, m := env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments/"+id+"/cancel", "")
	if code != 200 || m["status"] != "successful" {
		t.Fatalf("cancel: %d %v", code, m)
	}
	if len(env.term.cancels) != 1 || env.term.cancels[0] != "rdr_1" {
		t.Errorf("terminate %v", env.term.cancels)
	}
	if env.dbStatus(t, id) != "successful" {
		t.Error("not stored as successful")
	}

	id2 := env.start(t, "900")
	env.term.afterCancel = payment.TerminalCancelled
	if code, m := env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments/"+id2+"/cancel", ""); code != 200 || m["status"] != "cancelled" {
		t.Fatalf("cancel: %d %v", code, m)
	}
}

func TestCardPayment_FinalNeverChanges(t *testing.T) {
	env := newCardEnv(t, "rdr_1")
	id := env.start(t, "500")
	env.term.status = payment.TerminalSuccessful
	env.age(t, id)
	if _, m := env.do(t, env.tenant, "GET", "/api/v1/pos/card_payments/"+id, ""); m["status"] != "successful" {
		t.Fatalf("poll %v", m)
	}
	env.term.status = payment.TerminalFailed
	calls := env.term.statusCalls
	env.age(t, id)
	if _, m := env.do(t, env.tenant, "GET", "/api/v1/pos/card_payments/"+id, ""); m["status"] != "successful" {
		t.Errorf("poll after final: %v", m)
	}
	if code, _ := env.do(t, uuid.Nil, "POST", "/api/v1/public/pos/card_payments/"+id+"/notify", "{}"); code != 200 {
		t.Errorf("notify %d", code)
	}
	if _, m := env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments/"+id+"/cancel", ""); m["status"] != "successful" {
		t.Errorf("cancel after final: %v", m)
	}
	if env.term.statusCalls != calls || len(env.term.cancels) != 0 {
		t.Errorf("a final payment asked the provider again (status %d, cancels %d)", env.term.statusCalls-calls, len(env.term.cancels))
	}
	if env.dbStatus(t, id) != "successful" {
		t.Error("final status changed")
	}

	// A refresh racing a final write can't flip it: the update only matches pending rows.
	id2 := env.start(t, "600")
	if _, err := env.app.DB.Exec(context.Background(), `UPDATE pos_card_payment SET status='cancelled' WHERE id=$1`, id2); err != nil {
		t.Fatal(err)
	}
	r := cardRow{ID: uuid.MustParse(id2), Tenant: env.tenant, Status: "pending", Provider: "fake", ClientTx: "ctx_" + id2}
	env.h.refresh(context.Background(), r, true)
	if env.dbStatus(t, id2) != "cancelled" {
		t.Error("a stale refresh overwrote a final status")
	}
}

func TestNotify_RefreshesStatus(t *testing.T) {
	env := newCardEnv(t, "rdr_1")
	id := env.start(t, "700")
	env.term.status = payment.TerminalFailed
	// Within 2 s of the start the callback is throttled like a poll.
	if code, _ := env.do(t, uuid.Nil, "POST", "/api/v1/public/pos/card_payments/"+id+"/notify", "{}"); code != 200 || env.term.statusCalls != 0 {
		t.Fatalf("throttled notify: %d, %d status calls", code, env.term.statusCalls)
	}
	env.age(t, id)
	if code, _ := env.do(t, uuid.Nil, "POST", "/api/v1/public/pos/card_payments/"+id+"/notify", `{"payload":{"status":"successful"}}`); code != 200 {
		t.Fatalf("notify %d", code)
	}
	if env.dbStatus(t, id) != "failed" {
		t.Errorf("status %q, want the provider's failed (the body is ignored)", env.dbStatus(t, id))
	}
	for _, bad := range []string{uuid.NewString(), "nope"} {
		if code, _ := env.do(t, uuid.Nil, "POST", "/api/v1/public/pos/card_payments/"+bad+"/notify", "{}"); code != 404 {
			t.Errorf("unknown id %s: %d", bad, code)
		}
	}
}

func TestCardPayment_NoTerminal503(t *testing.T) {
	env := newCardEnv(t, "rdr_1")
	env.h.terminal = func(context.Context, uuid.UUID) (payment.RegisteredTerminal, bool, error) {
		return payment.RegisteredTerminal{}, false, nil
	}
	body := `{"device_id":"` + env.device.String() + `","market_id":"` + env.market.String() + `","amount":100}`
	code, m := env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments", body)
	if code != 503 || m["error"].(map[string]any)["code"] != "NO_TERMINAL" {
		t.Errorf("%d %v", code, m)
	}
	if code, _ := env.do(t, env.tenant, "POST", "/api/v1/pos/markets/"+env.market.String()+"/readers", `{"pairing_code":"X1","name":"Front"}`); code != 503 {
		t.Errorf("pair without terminal: %d", code)
	}
	if count(t, env.app, env.tenant, "pos_card_payment") != 0 {
		t.Error("a row was stored")
	}
}

func TestCardPayment_Refusals(t *testing.T) {
	env := newCardEnv(t, "")
	post := func(device, market, amount string) (int, map[string]any) {
		return env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments", `{"device_id":"`+device+`","market_id":"`+market+`","amount":`+amount+`}`)
	}
	d, m := env.device.String(), env.market.String()
	if code, _ := post(d, m, "100"); code != 422 {
		t.Errorf("no reader: %d", code)
	}
	if _, err := env.app.DB.Exec(context.Background(), `UPDATE pos_market SET reader_id='rdr_1' WHERE id=$1`, env.market); err != nil {
		t.Fatal(err)
	}
	for _, a := range []string{"0", "-5", "9007199254740992"} {
		if code, _ := post(d, m, a); code != 422 {
			t.Errorf("amount %s: %d", a, code)
		}
	}
	if code, _ := post(uuid.NewString(), m, "100"); code != 404 {
		t.Errorf("unknown device: %d", code)
	}
	if code, _ := post(d, uuid.NewString(), "100"); code != 404 {
		t.Errorf("unknown market: %d", code)
	}
	if code, _ := env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments", `{`); code != 400 {
		t.Errorf("malformed: %d", code)
	}

	// A pending payment on the market is never re-sent: the till resumes it.
	id := env.start(t, "100")
	code, body := post(d, m, "100")
	if code != 409 || body["id"] != id || body["error"].(map[string]any)["code"] != "CARD_PENDING" {
		t.Errorf("second start: %d %v", code, body)
	}
	if len(env.term.starts) != 1 {
		t.Errorf("checkout sent %d times", len(env.term.starts))
	}

	// The provider refuses: the row is failed, nothing left pending.
	env.term.status = payment.TerminalCancelled
	env.age(t, id)
	env.term.startErr = fmt.Errorf("%w: 422 reader offline", payment.ErrTerminalRefused)
	code, body = post(d, m, "200")
	if code != 502 || body["status"] != "failed" {
		t.Errorf("refused checkout: %d %v", code, body)
	}
	if env.dbStatus(t, body["id"].(string)) != "failed" {
		t.Error("refused checkout not failed")
	}
	for _, p := range []string{"/api/v1/pos/card_payments/nope", "/api/v1/pos/card_payments/" + uuid.NewString()} {
		if code, _ := env.do(t, env.tenant, "GET", p, ""); code != 404 {
			t.Errorf("GET %s: %d", p, code)
		}
		if code, _ := env.do(t, env.tenant, "POST", p+"/cancel", ""); code != 404 {
			t.Errorf("cancel %s: %d", p, code)
		}
	}
}

func TestCardPayment_NoPublicReturnURL(t *testing.T) {
	env := newCardEnv(t, "rdr_1")
	env.h.publicBaseURL = "http://localhost" // SumUp only calls https
	env.start(t, "100")
	if env.term.starts[0].ReturnURL != "" {
		t.Errorf("return url %q", env.term.starts[0].ReturnURL)
	}
}

func TestPairReader_StoresReader(t *testing.T) {
	env := newCardEnv(t, "")
	path := "/api/v1/pos/markets/" + env.market.String() + "/readers"
	code, m := env.do(t, env.tenant, "POST", path, `{"pairing_code":" 4WLFDSBF ","name":"Front"}`)
	if code != 201 || m["id"] != "rdr_4WLFDSBF" {
		t.Fatalf("%d %v", code, m)
	}
	var reader string
	_ = env.app.DB.QueryRow(context.Background(), `SELECT reader_id FROM pos_market WHERE id=$1`, env.market).Scan(&reader)
	if reader != "rdr_4WLFDSBF" {
		t.Errorf("reader_id %q", reader)
	}
	if code, _ := env.do(t, env.tenant, "POST", path, `{"pairing_code":"BAD","name":"Front"}`); code != 502 {
		t.Errorf("refused pairing: %d", code)
	}
	if code, _ := env.do(t, env.tenant, "POST", path, `{"pairing_code":"","name":"Front"}`); code != 422 {
		t.Errorf("empty code: %d", code)
	}
	if code, _ := env.do(t, uuid.New(), "POST", path, `{"pairing_code":"X","name":"Front"}`); code != 404 {
		t.Errorf("other tenant: %d", code)
	}
}

// seedCard stores a card payment of tl's device as the card flow would leave it.
func seedCard(t *testing.T, app *orm.App, tenant uuid.UUID, tl *till, amount int64, status string) *string {
	t.Helper()
	id := uuid.NewString()
	if _, err := app.DB.Exec(context.Background(), `INSERT INTO pos_card_payment (id, tenant_id, market_id, device_id, amount, currency, client_transaction_id, status, provider)
		VALUES ($1,$2,$3,$4,$5,'EUR','ctx','`+status+`','fake')`, id, tenant, tl.market, tl.dev.ID, amount); err != nil {
		t.Fatal(err)
	}
	return &id
}

func TestSync_CardPayments(t *testing.T) {
	card := func(id *string, amount int64) []WirePayment {
		return []WirePayment{{Method: "card", Amount: amount, CardPaymentID: id}}
	}
	cases := []struct {
		name  string
		build func(t *testing.T, app *orm.App, tenant uuid.UUID, tl *till) []WireTicket
		msg   string // "" = accepted
	}{
		{"successful, same amount", func(t *testing.T, app *orm.App, tenant uuid.UUID, tl *till) []WireTicket {
			return []WireTicket{tl.ticket(t, "sale", nil, card(seedCard(t, app, tenant, tl, 550, "successful"), 550), 0, [2]int64{1, 550})}
		}, ""},
		{"card refunded on a cancel", func(t *testing.T, app *orm.App, tenant uuid.UUID, tl *till) []WireTicket {
			s := tl.ticket(t, "sale", nil, card(seedCard(t, app, tenant, tl, 550, "successful"), 550), 0, [2]int64{1, 550})
			ref := tl.dev.Code + "-000001"
			return []WireTicket{s, tl.ticket(t, "cancel", &ref, card(nil, -550), 0, [2]int64{-1, 550})}
		}, ""},
		{"no card_payment_id", func(t *testing.T, app *orm.App, tenant uuid.UUID, tl *till) []WireTicket {
			return []WireTicket{tl.ticket(t, "sale", nil, card(nil, 550), 0, [2]int64{1, 550})}
		}, "without card_payment_id"},
		{"unknown card payment", func(t *testing.T, app *orm.App, tenant uuid.UUID, tl *till) []WireTicket {
			id := uuid.NewString()
			return []WireTicket{tl.ticket(t, "sale", nil, card(&id, 550), 0, [2]int64{1, 550})}
		}, "is not this device's"},
		{"another device's card payment", func(t *testing.T, app *orm.App, tenant uuid.UUID, tl *till) []WireTicket {
			other := newTill(t, app, tenant)
			return []WireTicket{tl.ticket(t, "sale", nil, card(seedCard(t, app, tenant, other, 550, "successful"), 550), 0, [2]int64{1, 550})}
		}, "is not this device's"},
		{"another market's card payment", func(t *testing.T, app *orm.App, tenant uuid.UUID, tl *till) []WireTicket {
			id := seedCard(t, app, tenant, tl, 550, "successful")
			if _, err := app.DB.Exec(context.Background(), `UPDATE pos_card_payment SET market_id=$2 WHERE id=$1`, *id, uuid.New()); err != nil {
				t.Fatal(err)
			}
			return []WireTicket{tl.ticket(t, "sale", nil, card(id, 550), 0, [2]int64{1, 550})}
		}, "is not this device's"},
		{"still pending", func(t *testing.T, app *orm.App, tenant uuid.UUID, tl *till) []WireTicket {
			return []WireTicket{tl.ticket(t, "sale", nil, card(seedCard(t, app, tenant, tl, 550, "pending"), 550), 0, [2]int64{1, 550})}
		}, "is pending"},
		{"amount differs", func(t *testing.T, app *orm.App, tenant uuid.UUID, tl *till) []WireTicket {
			return []WireTicket{tl.ticket(t, "sale", nil, card(seedCard(t, app, tenant, tl, 500, "successful"), 550), 0, [2]int64{1, 550})}
		}, "is 500, not 550"},
		{"used twice", func(t *testing.T, app *orm.App, tenant uuid.UUID, tl *till) []WireTicket {
			id := seedCard(t, app, tenant, tl, 550, "successful")
			return []WireTicket{tl.ticket(t, "sale", nil, card(id, 550), 0, [2]int64{1, 550}), tl.ticket(t, "sale", nil, card(id, 550), 0, [2]int64{1, 550})}
		}, "already on a ticket"},
		{"id on a cancel", func(t *testing.T, app *orm.App, tenant uuid.UUID, tl *till) []WireTicket {
			id := seedCard(t, app, tenant, tl, 550, "successful")
			s := tl.ticket(t, "sale", nil, card(id, 550), 0, [2]int64{1, 550})
			ref := tl.dev.Code + "-000001"
			return []WireTicket{s, tl.ticket(t, "cancel", &ref, card(id, -550), 0, [2]int64{-1, 550})}
		}, "card_payment_id on a cancel"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			app, tenant := setup(t)
			tl := newTill(t, app, tenant)
			rec := postSync(t, app, tenant, nil, tl.body(t, nil, tc.build(t, app, tenant, tl)...))
			if tc.msg == "" {
				if rec.Code != 200 {
					t.Fatalf("%d %s", rec.Code, rec.Body)
				}
				return
			}
			if rec.Code != 409 || !strings.Contains(rec.Body.String(), tc.msg) {
				t.Errorf("%d %s, want 409 with %q", rec.Code, rec.Body, tc.msg)
			}
		})
	}
}

func TestCardPayment_ProviderTroubleKeepsPending(t *testing.T) {
	env := newCardEnv(t, "rdr_1")
	id := env.start(t, "100")
	env.term.status, env.term.statusErr = payment.TerminalSuccessful, errors.New("sumup down")
	env.age(t, id)
	if _, m := env.do(t, env.tenant, "GET", "/api/v1/pos/card_payments/"+id, ""); m["status"] != "pending" {
		t.Errorf("status error: %v", m)
	}
	// A provider that's no longer registered: nothing to ask, still pending.
	env.term.statusErr = nil
	env.h.lookup = func(string) (payment.TerminalProvider, bool) { return nil, false }
	if _, m := env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments/"+id+"/cancel", ""); m["status"] != "pending" {
		t.Errorf("unregistered provider: %v", m)
	}
}

// backdate moves the row's start (and last refresh) into the past.
func (env *cardEnv) backdate(t *testing.T, id, by string) {
	t.Helper()
	if _, err := env.app.DB.Exec(context.Background(), `UPDATE pos_card_payment SET created_at = now() - $2::interval,
		updated_at = now() - $2::interval WHERE id=$1`, id, by); err != nil {
		t.Fatal(err)
	}
}

func TestCardPayment_LostAnswerResolvedByReference(t *testing.T) {
	env := newCardEnv(t, "rdr_1")
	env.term.startErr = errors.New("context deadline exceeded")
	body := `{"device_id":"` + env.device.String() + `","market_id":"` + env.market.String() + `","amount":1200}`
	code, m := env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments", body)
	if code != 202 || m["status"] != "pending" {
		t.Fatalf("ambiguous start: %d %v", code, m)
	}
	id := m["id"].(string)
	if env.dbStatus(t, id) != "pending" {
		t.Fatal("an ambiguous start must stay pending")
	}
	// The reader is busy with it: a new start is refused, never re-sent.
	env.term.startErr = nil
	if code, _ := env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments", body); code != 409 {
		t.Errorf("second start: %d", code)
	}
	env.term.status = payment.TerminalSuccessful
	env.age(t, id)
	if _, m := env.do(t, env.tenant, "GET", "/api/v1/pos/card_payments/"+id, ""); m["status"] != "successful" {
		t.Fatalf("poll: %v", m)
	}
	last := env.term.lookups[len(env.term.lookups)-1]
	if last != [2]string{"", id} {
		t.Errorf("status lookup %v, want by reference %s", last, id)
	}
}

func TestCardPayment_AbandonedBecomesCancelled(t *testing.T) {
	env := newCardEnv(t, "rdr_1")
	old := env.start(t, "100")
	env.term.statusErr = payment.ErrNoTransaction
	env.backdate(t, old, "9 minutes")
	if _, m := env.do(t, env.tenant, "GET", "/api/v1/pos/card_payments/"+old, ""); m["status"] != "pending" {
		t.Errorf("9 minutes without a transaction: %v", m)
	}
	env.backdate(t, old, "11 minutes")
	if _, m := env.do(t, env.tenant, "GET", "/api/v1/pos/card_payments/"+old, ""); m["status"] != "cancelled" {
		t.Errorf("11 minutes without a transaction: %v", m)
	}
	if len(env.term.cancels) != 1 || env.term.cancels[0] != "rdr_1" {
		t.Errorf("terminate %v", env.term.cancels)
	}
	// A transaction that exists (only not final) is never abandoned.
	env.term.statusErr = nil
	id := env.start(t, "200")
	env.backdate(t, id, "11 minutes")
	if _, m := env.do(t, env.tenant, "GET", "/api/v1/pos/card_payments/"+id, ""); m["status"] != "pending" {
		t.Errorf("pending transaction: %v", m)
	}
}

func TestCardPayment_CancelOnlyTheNewest(t *testing.T) {
	env := newCardEnv(t, "rdr_1")
	older := env.start(t, "100")
	env.backdate(t, older, "3 minutes") // past the start guard
	newer := env.start(t, "200")
	if _, m := env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments/"+older+"/cancel", ""); m["status"] != "pending" {
		t.Errorf("older cancel: %v", m)
	}
	if len(env.term.cancels) != 0 {
		t.Fatalf("an older payment terminated the reader's newer checkout: %v", env.term.cancels)
	}
	env.term.afterCancel = payment.TerminalCancelled
	if _, m := env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments/"+newer+"/cancel", ""); m["status"] != "cancelled" {
		t.Errorf("newer cancel: %v", m)
	}
	if len(env.term.cancels) != 1 {
		t.Errorf("terminate %v", env.term.cancels)
	}
}

func TestCardPayment_UnknownStartNeverAbandoned(t *testing.T) {
	env := newCardEnv(t, "rdr_1")
	env.term.startErr = errors.New("context deadline exceeded")
	code, m := env.do(t, env.tenant, "POST", "/api/v1/pos/card_payments",
		`{"device_id":"`+env.device.String()+`","market_id":"`+env.market.String()+`","amount":300}`)
	if code != 202 {
		t.Fatalf("start: %d %v", code, m)
	}
	id := m["id"].(string)
	env.term.statusErr = payment.ErrNoTransaction
	env.backdate(t, id, "11 minutes")
	if _, m := env.do(t, env.tenant, "GET", "/api/v1/pos/card_payments/"+id, ""); m["status"] != "pending" {
		t.Errorf("unknown start auto-finalised: %v", m)
	}
	if len(env.term.cancels) != 0 {
		t.Errorf("terminate %v", env.term.cancels)
	}
}
