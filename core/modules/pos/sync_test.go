package pos

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"core/internal/auth"
	"core/orm"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// till plays a device: it holds the key and both chain heads, and signs.
type till struct {
	key     *ecdsa.PrivateKey
	dev     Device
	market  uuid.UUID
	session uuid.UUID
	num     int64
	head    string
	gt      int64
	seq     int64
	ehead   string
}

func newTill(t *testing.T, app *orm.App, tenant uuid.UUID) *till {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, _ := x509.MarshalPKIXPublicKey(&k.PublicKey)
	d, err := NewHandler(app.DB, "m", "").RegisterDevice(context.Background(), tenant, "till", base64.StdEncoding.EncodeToString(der))
	if err != nil {
		t.Fatal(err)
	}
	return &till{key: k, dev: d, market: seedMarket(t, app, tenant), session: uuid.New(), head: d.Genesis, ehead: d.Genesis}
}

func signHash(t *testing.T, k *ecdsa.PrivateKey, hashHex string) string {
	t.Helper()
	hb, _ := hex.DecodeString(hashHex)
	digest := sha256.Sum256(hb)
	r, s, err := ecdsa.Sign(rand.Reader, k, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	return base64.StdEncoding.EncodeToString(sig)
}

// reseal recomputes hash and signature over the ticket as it stands.
func (tl *till) reseal(t *testing.T, w *WireTicket) {
	t.Helper()
	w.Hash = ChainHash(CanonicalTicket(*w), w.PrevHash)
	w.Signature = signHash(t, tl.key, w.Hash)
}

// sale issues the next ticket: lines of (qty, unit) at 20%, paid in cash (plus change).
func (tl *till) ticket(t *testing.T, kind string, cancels *string, pays []WirePayment, change int64, qtyUnit ...[2]int64) WireTicket {
	t.Helper()
	tl.num++
	w := WireTicket{DeviceCode: tl.dev.Code, Number: tl.num, SessionID: tl.session.String(), MarketID: tl.market.String(),
		Kind: kind, CancelsRef: cancels, IssuedAt: time.Now().UTC().Format(time.RFC3339Nano), Payments: pays, Change: change, PrevHash: tl.head}
	for _, qu := range qtyUnit {
		tot := qu[0] * qu[1]
		w.Lines = append(w.Lines, WireLine{ProductID: uuid.NewString(), Name: "Miel", Quantity: qu[0], UnitTTC: qu[1], TotalTTC: tot, Tax: tot / 6, RateBP: 2000})
		w.TotalTTC += tot
		w.TotalTax += tot / 6
	}
	if w.Payments == nil {
		w.Payments = []WirePayment{{Method: "cash", Amount: w.TotalTTC + change}}
	}
	tl.gt += w.TotalTTC
	w.GrandTotal = tl.gt
	tl.reseal(t, &w)
	tl.head = w.Hash
	return w
}

func (tl *till) sale(t *testing.T, qtyUnit ...[2]int64) WireTicket {
	return tl.ticket(t, "sale", nil, nil, 0, qtyUnit...)
}

func (tl *till) event(t *testing.T, kind string) WireEvent {
	t.Helper()
	tl.seq++
	e := WireEvent{DeviceCode: tl.dev.Code, Seq: tl.seq, Kind: kind, At: time.Now().UTC().Format(time.RFC3339Nano), Payload: `{}`, PrevHash: tl.ehead}
	e.Hash = ChainHash(CanonicalEvent(e), e.PrevHash)
	e.Signature = signHash(t, tl.key, e.Hash)
	tl.ehead = e.Hash
	return e
}

func (tl *till) body(t *testing.T, events []WireEvent, tickets ...WireTicket) string {
	t.Helper()
	b, err := json.Marshal(map[string]any{
		"device_id": tl.dev.ID,
		"sessions":  []map[string]any{{"id": tl.session, "market_id": tl.market, "opened_at": "2026-11-28T08:00:00Z", "opening_float": 5000}},
		"events":    events,
		"tickets":   tickets,
	})
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

type fakeNotifier struct{ calls, late []string }

func (f *fakeNotifier) ChainError(_ context.Context, _ uuid.UUID, device, detail string) {
	f.calls = append(f.calls, device+": "+detail)
}

func (f *fakeNotifier) LateTicket(_ context.Context, _ uuid.UUID, device, period string) {
	f.late = append(f.late, device+" "+period)
}

func postSync(t *testing.T, app *orm.App, tenant uuid.UUID, n Notifier, body string) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	h := NewHandler(app.DB, "master", "")
	if n != nil {
		h.SetNotifier(n)
	}
	h.Mount(e, func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c *echo.Context) error {
			c.SetRequest(c.Request().WithContext(auth.SetIdentity(c.Request().Context(), auth.Identity{UserID: uuid.New(), TenantID: tenant})))
			return next(c)
		}
	})
	req := httptest.NewRequest("POST", "/api/v1/pos/sync", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}

func count(t *testing.T, app *orm.App, tenant uuid.UUID, table string) int {
	t.Helper()
	var n int
	if err := app.DB.QueryRow(context.Background(), `SELECT count(*) FROM `+table+` WHERE tenant_id=$1`, tenant).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestSync_AcceptsChain(t *testing.T) {
	app, tenant := setup(t)
	tl := newTill(t, app, tenant)
	evs := []WireEvent{tl.event(t, "session_open"), tl.event(t, "drawer_open")}
	t1 := tl.sale(t, [2]int64{2, 600})
	t2 := tl.ticket(t, "sale", nil, []WirePayment{{Method: "card", Amount: 550, CardPaymentID: seedCard(t, app, tenant, tl, 550, "successful")}}, 0, [2]int64{1, 550})
	t3 := tl.ticket(t, "sale", nil, []WirePayment{{Method: "cash", Amount: 2000}}, 800, [2]int64{1, 1200})
	rec := postSync(t, app, tenant, nil, tl.body(t, evs, t3, t1, t2)) // out of order on purpose
	if rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if !strings.Contains(rec.Body.String(), `"last_number":3`) || !strings.Contains(rec.Body.String(), `"last_event_seq":2`) {
		t.Errorf("body %s", rec.Body)
	}
	if n := count(t, app, tenant, "pos_ticket"); n != 3 {
		t.Errorf("tickets %d", n)
	}
	if n := count(t, app, tenant, "pos_ticket_line"); n != 3 {
		t.Errorf("lines %d", n)
	}
	if n := count(t, app, tenant, "pos_ticket_payment"); n != 3 {
		t.Errorf("payments %d", n)
	}
	if n := count(t, app, tenant, "pos_event"); n != 2 {
		t.Errorf("events %d", n)
	}
	var d Device
	_ = app.DB.QueryRow(context.Background(), `SELECT last_number, last_hash, last_event_seq, last_event_hash, grand_total FROM pos_device WHERE id=$1`, tl.dev.ID).
		Scan(&d.LastNumber, &d.LastHash, &d.LastEventSeq, &d.LastEventHash, &d.GrandTotal)
	if d.LastNumber != 3 || d.LastHash != t3.Hash || d.LastEventSeq != 2 || d.LastEventHash != evs[1].Hash || d.GrandTotal != 1200+550+1200 {
		t.Errorf("device head %+v", d)
	}
	var ref, canon string
	_ = app.DB.QueryRow(context.Background(), `SELECT ref, canonical FROM pos_ticket WHERE device_id=$1 AND number=1`, tl.dev.ID).Scan(&ref, &canon)
	if ref != tl.dev.Code+"-000001" || canon != string(CanonicalTicket(t1)) {
		t.Errorf("ref %q canonical %q", ref, canon)
	}
}

func TestSync_RetryIsNoop(t *testing.T) {
	app, tenant := setup(t)
	tl := newTill(t, app, tenant)
	body := tl.body(t, []WireEvent{tl.event(t, "session_open")}, tl.sale(t, [2]int64{1, 100}), tl.sale(t, [2]int64{3, 50}))
	for i := 0; i < 2; i++ {
		if rec := postSync(t, app, tenant, nil, body); rec.Code != 200 {
			t.Fatalf("try %d: %d %s", i, rec.Code, rec.Body)
		}
	}
	if count(t, app, tenant, "pos_ticket") != 2 || count(t, app, tenant, "pos_event") != 1 || count(t, app, tenant, "pos_session") != 1 {
		t.Error("retry duplicated rows")
	}
	// A retry overlapping a new ticket stores just the new one.
	next := tl.sale(t, [2]int64{1, 10})
	var b map[string]any
	_ = json.Unmarshal([]byte(body), &b)
	b["tickets"] = append(b["tickets"].([]any), next)
	raw, _ := json.Marshal(b)
	if rec := postSync(t, app, tenant, nil, string(raw)); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"last_number":3`) {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
}

func TestSync_Rejects(t *testing.T) {
	const max = int64(1<<53 - 1)
	cases := []struct {
		name string
		// stored is synced first and must succeed; bad is the rejected batch.
		build func(t *testing.T, tl *till) (stored, bad string)
		want  string // the error's locator
		msg   string
	}{
		{"gap", func(t *testing.T, tl *till) (string, string) {
			tl.sale(t, [2]int64{1, 100})
			return "", tl.body(t, nil, tl.sale(t, [2]int64{1, 100}))
		}, `"number":2`, "number 2, expected 1"},
		{"altered line name", func(t *testing.T, tl *till) (string, string) {
			w := tl.sale(t, [2]int64{1, 100})
			w.Lines[0].Name = "Thym"
			return "", tl.body(t, nil, w)
		}, `"number":1`, "hash "},
		{"bad signature", func(t *testing.T, tl *till) (string, string) {
			w := tl.sale(t, [2]int64{1, 100})
			other, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
			w.Signature = signHash(t, other, w.Hash)
			return "", tl.body(t, nil, w)
		}, `"number":1`, "signature mismatch"},
		{"grand total off by one", func(t *testing.T, tl *till) (string, string) {
			w := tl.sale(t, [2]int64{1, 100})
			w.GrandTotal++
			tl.reseal(t, &w)
			return "", tl.body(t, nil, w)
		}, `"number":1`, "grand_total 101"},
		{"payments minus change not total", func(t *testing.T, tl *till) (string, string) {
			w := tl.sale(t, [2]int64{1, 100})
			w.Payments[0].Amount = 90
			tl.reseal(t, &w)
			return "", tl.body(t, nil, w)
		}, `"number":1`, "payments 90 minus change"},
		{"change over cash", func(t *testing.T, tl *till) (string, string) {
			w := tl.ticket(t, "sale", nil, []WirePayment{{Method: "card", Amount: 150}}, 50, [2]int64{1, 100})
			return "", tl.body(t, nil, w)
		}, `"number":1`, "change 50 with 0 paid"},
		{"line total not qty times unit", func(t *testing.T, tl *till) (string, string) {
			w := tl.sale(t, [2]int64{2, 100})
			w.Lines[0].UnitTTC = 99
			tl.reseal(t, &w)
			return "", tl.body(t, nil, w)
		}, `"number":1`, "is not 2 x 99"},
		{"integer beyond 2^53", func(t *testing.T, tl *till) (string, string) {
			tl.gt = max
			return "", tl.body(t, nil, tl.sale(t, [2]int64{1, 1}))
		}, `"number":1`, "beyond 2^53"},
		{"same number different hash", func(t *testing.T, tl *till) (string, string) {
			first := tl.body(t, nil, tl.sale(t, [2]int64{1, 100}))
			tl.num, tl.head, tl.gt = 0, tl.dev.Genesis, 0
			return first, tl.body(t, nil, tl.sale(t, [2]int64{1, 200}))
		}, `"number":1`, "differs from the stored chain"},
		{"cancel of unknown ref", func(t *testing.T, tl *till) (string, string) {
			w := tl.ticket(t, "cancel", sp(tl.dev.Code+"-999999"), nil, 0, [2]int64{-1, 100})
			return "", tl.body(t, nil, w)
		}, `"number":1`, "cancels unknown sale"},
		{"cancel twice", func(t *testing.T, tl *till) (string, string) {
			s := tl.sale(t, [2]int64{1, 100})
			ref := sp(fmt.Sprintf("%s-%06d", tl.dev.Code, s.Number))
			c1 := tl.ticket(t, "cancel", ref, nil, 0, [2]int64{-1, 100})
			c2 := tl.ticket(t, "cancel", ref, nil, 0, [2]int64{-1, 100})
			return "", tl.body(t, nil, s, c1, c2)
		}, `"number":3`, "already cancelled"},
		{"cancel wrong amount", func(t *testing.T, tl *till) (string, string) {
			s := tl.sale(t, [2]int64{1, 100})
			c := tl.ticket(t, "cancel", sp(tl.dev.Code+"-000001"), nil, 0, [2]int64{-1, 90})
			return "", tl.body(t, nil, s, c)
		}, `"number":2`, "cancel total -90"},
		{"event gap", func(t *testing.T, tl *till) (string, string) {
			tl.event(t, "a")
			return "", tl.body(t, []WireEvent{tl.event(t, "b")})
		}, `"seq":2`, "seq 2, expected 1"},
		{"event bad signature", func(t *testing.T, tl *till) (string, string) {
			e := tl.event(t, "a")
			e.Signature = signHash(t, tl.key, Genesis(uuid.New()))
			return "", tl.body(t, []WireEvent{e})
		}, `"seq":1`, "signature mismatch"},
		{"session of another market tenant", func(t *testing.T, tl *till) (string, string) {
			tl.market = uuid.New()
			return "", tl.body(t, nil, tl.sale(t, [2]int64{1, 100}))
		}, `"session":"`, "unknown market"},
		{"session without opened_at", func(t *testing.T, tl *till) (string, string) {
			return "", strings.Replace(tl.body(t, nil), `"opened_at":"2026-11-28T08:00:00Z"`, `"opened_at":"0001-01-01T00:00:00Z"`, 1)
		}, `"session":"`, "opened_at is missing"},
		{"session with negative float", func(t *testing.T, tl *till) (string, string) {
			return "", strings.Replace(tl.body(t, nil), `"opening_float":5000`, `"opening_float":-1`, 1)
		}, `"session":"`, "opening_float -1"},
		{"sale with negative quantity", func(t *testing.T, tl *till) (string, string) {
			return "", tl.body(t, nil, tl.ticket(t, "sale", nil, []WirePayment{{Method: "cash", Amount: -100}}, 0, [2]int64{-1, 100}))
		}, `"number":1`, "only a cancel may be negative"},
		{"sale with negative unit", func(t *testing.T, tl *till) (string, string) {
			return "", tl.body(t, nil, tl.ticket(t, "sale", nil, []WirePayment{{Method: "cash", Amount: -100}}, 0, [2]int64{1, -100}))
		}, `"number":1`, "only a cancel may be negative"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			app, tenant := setup(t)
			tl := newTill(t, app, tenant)
			stored, bad := c.build(t, tl)
			if stored != "" {
				if rec := postSync(t, app, tenant, nil, stored); rec.Code != 200 {
					t.Fatalf("stored batch: %d %s", rec.Code, rec.Body)
				}
			}
			before := count(t, app, tenant, "pos_ticket")
			n := &fakeNotifier{}
			rec := postSync(t, app, tenant, n, bad)
			if rec.Code != 409 || !strings.Contains(rec.Body.String(), `"CHAIN_ERROR"`) || !strings.Contains(rec.Body.String(), c.want) || !strings.Contains(rec.Body.String(), c.msg) {
				t.Errorf("%d %s, want 409 with %s and %q", rec.Code, rec.Body, c.want, c.msg)
			}
			if count(t, app, tenant, "pos_ticket") != before || count(t, app, tenant, "pos_event") != 0 {
				t.Error("a rejected batch stored rows")
			}
			if stored == "" && count(t, app, tenant, "pos_session") != 0 {
				t.Error("a rejected batch stored its session")
			}
			if len(n.calls) != 1 || !strings.HasPrefix(n.calls[0], tl.dev.Code+": ") {
				t.Errorf("notifier calls %v", n.calls)
			}
		})
	}
}

func TestSync_OtherTenantDevice404(t *testing.T) {
	app, tenant := setup(t)
	tl := newTill(t, app, tenant)
	// DEVICE_UNKNOWN tells the till its device is gone (database recreated or restored), not a missing route.
	if rec := postSync(t, app, uuid.New(), nil, tl.body(t, nil, tl.sale(t, [2]int64{1, 100}))); rec.Code != 404 || !strings.Contains(rec.Body.String(), `"DEVICE_UNKNOWN"`) {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
}

func TestSync_SessionOfAnotherDevice(t *testing.T) {
	app, tenant := setup(t)
	a, b := newTill(t, app, tenant), newTill(t, app, tenant)
	if rec := postSync(t, app, tenant, nil, a.body(t, nil)); rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	b.session, b.market = a.session, a.market
	if rec := postSync(t, app, tenant, nil, b.body(t, nil)); rec.Code != 409 || !strings.Contains(rec.Body.String(), "another device") {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
}

// Two tills cancel one sale at once: exactly one wins, the other gets a chain
// error (from the EXISTS check or, when both pass it, the unique index).
func TestSync_ConcurrentCancel(t *testing.T) {
	app, tenant := setup(t)
	a, b := newTill(t, app, tenant), newTill(t, app, tenant)
	s := a.sale(t, [2]int64{1, 100})
	if rec := postSync(t, app, tenant, nil, a.body(t, nil, s)); rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	ref := sp(a.dev.Code + "-000001")
	bodies := []string{a.body(t, nil, a.ticket(t, "cancel", ref, nil, 0, [2]int64{-1, 100})), b.body(t, nil, b.ticket(t, "cancel", ref, nil, 0, [2]int64{-1, 100}))}
	codes := make(chan int, 2)
	msgs := make(chan string, 2)
	for _, body := range bodies {
		go func(body string) {
			rec := postSync(t, app, tenant, nil, body)
			codes <- rec.Code
			msgs <- rec.Body.String()
		}(body)
	}
	got := map[int]int{}
	for i := 0; i < 2; i++ {
		c, m := <-codes, <-msgs
		got[c]++
		if c == 409 && !strings.Contains(m, "already cancelled") {
			t.Errorf("409 body %s", m)
		}
	}
	if got[200] != 1 || got[409] != 1 {
		t.Errorf("codes %v, want one 200 and one 409", got)
	}
}

func TestVerify_Pure(t *testing.T) {
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, _ := x509.MarshalPKIXPublicKey(&k.PublicKey)
	dev := Device{Code: "T01", PublicKey: base64.StdEncoding.EncodeToString(der), LastHash: "g", LastEventHash: "g"}
	newT := func() *till {
		return &till{key: k, dev: dev, head: "g", ehead: "g", session: uuid.New(), market: uuid.New()}
	}
	tl := newT()
	if err := VerifyTicket(dev, tl.sale(t, [2]int64{1, 100})); err != nil {
		t.Fatal(err)
	}
	tickets := map[string]func(w *WireTicket){
		"unknown kind":      func(w *WireTicket) { w.Kind = "refund" },
		"sale with cancels": func(w *WireTicket) { w.CancelsRef = sp("T01-000001") },
		"device code":       func(w *WireTicket) { w.DeviceCode = "T02" },
		"prev hash":         func(w *WireTicket) { w.PrevHash = "h" },
		"issued_at":         func(w *WireTicket) { w.IssuedAt = "yesterday" },
		"session uuid":      func(w *WireTicket) { w.SessionID = "s1" },
		"line beyond 2^53":  func(w *WireTicket) { w.Lines[0].RateBP = 1 << 60 },
		"product uuid":      func(w *WireTicket) { w.Lines[0].ProductID = "p1" },
		"variant uuid":      func(w *WireTicket) { w.Lines[0].VariantID = sp("v1") },
		"total_tax":         func(w *WireTicket) { w.TotalTax++ },
		"method":            func(w *WireTicket) { w.Payments[0].Method = "voucher" },
		"card id on cash":   func(w *WireTicket) { w.Payments[0].CardPaymentID = sp(uuid.NewString()) },
		"card id uuid":      func(w *WireTicket) { w.Payments[0].Method, w.Payments[0].CardPaymentID = "card", sp("pay_1") },
		"payment beyond":    func(w *WireTicket) { w.Payments[0].Amount = 1 << 60 },
		"negative change":   func(w *WireTicket) { w.Payments[0].Amount, w.Change = 90, -10 },
		"line sum overflows": func(w *WireTicket) {
			w.Lines = append(w.Lines, w.Lines[0])
			w.Lines[0].Quantity, w.Lines[0].UnitTTC, w.Lines[0].TotalTTC = maxSafe, 1, maxSafe
		},
	}
	for name, mut := range tickets {
		t.Run(name, func(t *testing.T) {
			tl := newT()
			w := tl.sale(t, [2]int64{1, 100})
			mut(&w)
			tl.reseal(t, &w)
			if err := VerifyTicket(dev, w); !errors.Is(err, ErrChain) {
				t.Errorf("got %v", err)
			}
		})
	}
	events := map[string]func(e *WireEvent){
		"device code": func(e *WireEvent) { e.DeviceCode = "T02" },
		"prev hash":   func(e *WireEvent) { e.PrevHash = "h" },
		"at":          func(e *WireEvent) { e.At = "now" },
	}
	for name, mut := range events {
		t.Run("event "+name, func(t *testing.T) {
			e := newT().event(t, "k")
			mut(&e)
			if err := VerifyEvent(dev, e); !errors.Is(err, ErrChain) {
				t.Errorf("got %v", err)
			}
		})
	}
}

func blocked(t *testing.T, app *orm.App, tl *till) (*int64, *string) {
	t.Helper()
	var n *int64
	var r *string
	if err := app.DB.QueryRow(context.Background(), `SELECT blocked_number, blocked_reason FROM pos_device WHERE id=$1`, tl.dev.ID).Scan(&n, &r); err != nil {
		t.Fatal(err)
	}
	return n, r
}

// A till retries a refused batch every 30 s: the block is recorded and announced
// once, and the next accepted sync clears it.
func TestSync_RefusalRecordedOnce(t *testing.T) {
	app, tenant := setup(t)
	tl := newTill(t, app, tenant)
	good := tl.sale(t, [2]int64{1, 100})
	bad := tl.sale(t, [2]int64{1, 100})
	bad.Lines[0].Name = "Thym" // hash no longer matches
	n := &fakeNotifier{}
	for i := 0; i < 2; i++ {
		if rec := postSync(t, app, tenant, n, tl.body(t, nil, good, bad)); rec.Code != 409 {
			t.Fatalf("%d %s", rec.Code, rec.Body)
		}
	}
	if len(n.calls) != 1 {
		t.Errorf("notifications %v, want one", n.calls)
	}
	if num, reason := blocked(t, app, tl); num == nil || *num != 2 || reason == nil || !strings.Contains(*reason, "hash") {
		t.Errorf("blocked %v %v", num, reason)
	}
	if rec := postSync(t, app, tenant, n, tl.body(t, nil, good)); rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if num, reason := blocked(t, app, tl); num != nil || reason != nil {
		t.Errorf("block not cleared: %v %v", num, reason)
	}
}

// Deleting a market doesn't strand the sessions a till still has to sync for it.
func TestSync_DeletedMarketAccepted(t *testing.T) {
	app, tenant := setup(t)
	tl := newTill(t, app, tenant)
	if _, err := app.DB.Exec(context.Background(), `UPDATE pos_market SET deleted_at=now() WHERE id=$1`, tl.market); err != nil {
		t.Fatal(err)
	}
	if rec := postSync(t, app, tenant, nil, tl.body(t, nil, tl.sale(t, [2]int64{1, 100}))); rec.Code != 200 {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if count(t, app, tenant, "pos_ticket") != 1 {
		t.Error("ticket not stored")
	}
}
