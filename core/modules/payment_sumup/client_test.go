package paymentsumup

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"core/internal/payment"

	"github.com/google/uuid"
)

type memStore map[string]string

func (m memStore) Get(_ context.Context, _, _ uuid.UUID, key string) (string, bool, error) {
	v, ok := m[key]
	return v, ok, nil
}
func (m memStore) Set(_ context.Context, _, _ uuid.UUID, key, value string) error {
	m[key] = value
	return nil
}

const configured = `{"enabled":true,"api_key":"sup_sk_x","affiliate_key":"sup_afk_y","affiliate_app_id":"com.eerp.pos","merchant_code":"MC1"}`

type seen struct {
	method, path, query, auth string
	body                      map[string]any
}

// fake answers each "METHOD path" with a status and body, recording the last request.
func fake(t *testing.T, routes map[string]struct {
	code int
	body string
}) (*Provider, *seen) {
	t.Helper()
	s := &seen{}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		*s = seen{method: r.Method, path: r.URL.Path, query: r.URL.RawQuery, auth: r.Header.Get("Authorization")}
		_ = json.Unmarshal(raw, &s.body)
		rt, ok := routes[r.Method+" "+r.URL.Path]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error_code":"NOT_FOUND"}`))
			return
		}
		w.WriteHeader(rt.code)
		_, _ = w.Write([]byte(rt.body))
	}))
	t.Cleanup(api.Close)
	return &Provider{store: memStore{SettingsKey: configured}, baseURL: api.URL, client: api.Client()}, s
}

func TestSumup_Configured(t *testing.T) {
	ctx := context.Background()
	p := &Provider{store: memStore{}}
	if ok, _ := p.Configured(ctx, uuid.New()); ok {
		t.Fatal("configured without settings")
	}
	p.store = memStore{SettingsKey: `{"enabled":true,"api_key":"k","merchant_code":"MC1"}`}
	if ok, _ := p.Configured(ctx, uuid.New()); ok {
		t.Fatal("configured without the affiliate key")
	}
	p.store = memStore{SettingsKey: configured}
	if ok, _ := p.Configured(ctx, uuid.New()); !ok {
		t.Fatal("not configured with every key")
	}
}

func TestSumup_PairReader(t *testing.T) {
	p, s := fake(t, map[string]struct {
		code int
		body string
	}{"POST /v0.1/merchants/MC1/readers": {201, `{"id":"rdr_1","name":"Front","status":"processing"}`}})
	r, err := p.PairReader(context.Background(), uuid.New(), "4WLFDSBF", "Front")
	if err != nil || r != (payment.Reader{ID: "rdr_1", Name: "Front", Status: "processing"}) {
		t.Fatalf("reader %+v %v", r, err)
	}
	if s.auth != "Bearer sup_sk_x" || s.body["pairing_code"] != "4WLFDSBF" || s.body["name"] != "Front" {
		t.Errorf("request %+v", s)
	}
}

func TestSumup_PairReaderRejected(t *testing.T) {
	p, _ := fake(t, nil)
	if _, err := p.PairReader(context.Background(), uuid.New(), "BAD", "x"); err == nil {
		t.Fatal("a 404 pairing must fail")
	}
}

func TestSumup_Readers(t *testing.T) {
	p, _ := fake(t, map[string]struct {
		code int
		body string
	}{"GET /v0.1/merchants/MC1/readers": {200, `{"items":[{"id":"rdr_1","name":"Front","status":"paired"}]}`}})
	rs, err := p.Readers(context.Background(), uuid.New())
	if err != nil || len(rs) != 1 || rs[0].ID != "rdr_1" || rs[0].Status != "paired" {
		t.Fatalf("readers %+v %v", rs, err)
	}
}

func TestSumup_Checkout(t *testing.T) {
	p, s := fake(t, map[string]struct {
		code int
		body string
	}{"POST /v0.1/merchants/MC1/readers/rdr_1/checkout": {201, `{"data":{"checkout_id":"c1","client_transaction_id":"ctx_1"}}`}})
	id, err := p.StartPayment(context.Background(), uuid.New(), "rdr_1", payment.TerminalPayment{Amount: 1550, Currency: "EUR",
		Description: "T01 sale", ReturnURL: "https://erp.test/notify", Reference: "pay-1"})
	if err != nil || id != "ctx_1" {
		t.Fatalf("checkout %q %v", id, err)
	}
	amt, _ := s.body["total_amount"].(map[string]any)
	if amt["value"] != 1550.0 || amt["currency"] != "EUR" || amt["minor_unit"] != 2.0 {
		t.Errorf("total_amount %v", s.body["total_amount"])
	}
	aff, _ := s.body["affiliate"].(map[string]any)
	if aff["app_id"] != "com.eerp.pos" || aff["key"] != "sup_afk_y" || aff["foreign_transaction_id"] != "pay-1" {
		t.Errorf("affiliate %v", s.body["affiliate"])
	}
	if s.body["return_url"] != "https://erp.test/notify" || s.body["description"] != "T01 sale" || s.auth != "Bearer sup_sk_x" {
		t.Errorf("body %v auth %q", s.body, s.auth)
	}

	if _, err := p.StartPayment(context.Background(), uuid.New(), "rdr_1", payment.TerminalPayment{Amount: 1, Currency: "EUR"}); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.body["return_url"]; ok {
		t.Error("an empty return_url must be left out")
	}
	if _, err := p.StartPayment(context.Background(), uuid.New(), "rdr_1", payment.TerminalPayment{Amount: 500, Currency: "JPY"}); err != nil {
		t.Fatal(err)
	}
	if amt, _ := s.body["total_amount"].(map[string]any); amt["minor_unit"] != 0.0 {
		t.Errorf("JPY minor_unit %v, want 0", amt["minor_unit"])
	}
}

func TestSumup_CheckoutRejected(t *testing.T) {
	p, _ := fake(t, map[string]struct {
		code int
		body string
	}{"POST /v0.1/merchants/MC1/readers/rdr_1/checkout": {422, `{"title":"Reader Offline"}`},
		"POST /v0.1/merchants/MC1/readers/rdr_2/checkout": {201, `{"data":{}}`}})
	if _, err := p.StartPayment(context.Background(), uuid.New(), "rdr_1", payment.TerminalPayment{Amount: 1, Currency: "EUR"}); !errors.Is(err, payment.ErrTerminalRefused) {
		t.Errorf("a 422 must be a definite refusal: %v", err)
	}
	if _, err := p.StartPayment(context.Background(), uuid.New(), "rdr_2", payment.TerminalPayment{Amount: 1, Currency: "EUR"}); err == nil {
		t.Error("an answer without client_transaction_id must fail")
	}
}

func TestSumup_Status(t *testing.T) {
	for in, want := range map[string]payment.TerminalStatus{
		"SUCCESSFUL": payment.TerminalSuccessful, "FAILED": payment.TerminalFailed, "CANCELLED": payment.TerminalCancelled,
		"PENDING": payment.TerminalPending, "REFUNDED": payment.TerminalFailed, "SOMETHING_NEW": payment.TerminalPending,
	} {
		t.Run(in, func(t *testing.T) {
			p, s := fake(t, map[string]struct {
				code int
				body string
			}{"GET /v2.1/merchants/MC1/transactions": {200, `{"id":"t1","status":"` + in + `"}`}})
			got, err := p.Status(context.Background(), uuid.New(), "ctx_1", "pay-1")
			if err != nil || got != want {
				t.Errorf("%s -> %q %v, want %q", in, got, err, want)
			}
			if s.query != "client_transaction_id=ctx_1" {
				t.Errorf("query %q", s.query)
			}
		})
	}
	// Not created yet on SumUp's side: pending, flagged as no transaction.
	p, _ := fake(t, nil)
	if got, err := p.Status(context.Background(), uuid.New(), "ctx_1", ""); !errors.Is(err, payment.ErrNoTransaction) || got != payment.TerminalPending {
		t.Errorf("404 -> %q %v", got, err)
	}
	// No client_transaction_id (a lost checkout answer): looked up by our reference.
	p, s := fake(t, map[string]struct {
		code int
		body string
	}{"GET /v2.1/merchants/MC1/transactions": {200, `{"status":"SUCCESSFUL"}`}})
	if got, err := p.Status(context.Background(), uuid.New(), "", "pay-1"); err != nil || got != payment.TerminalSuccessful {
		t.Errorf("by reference -> %q %v", got, err)
	}
	if s.query != "foreign_transaction_id=pay-1" {
		t.Errorf("query %q", s.query)
	}
	p, _ = fake(t, map[string]struct {
		code int
		body string
	}{"GET /v2.1/merchants/MC1/transactions": {500, `{}`}})
	if _, err := p.Status(context.Background(), uuid.New(), "ctx_1", ""); err == nil || errors.Is(err, payment.ErrTerminalRefused) {
		t.Errorf("a 500 must be an ambiguous error: %v", err)
	}
}

func TestSumup_Terminate(t *testing.T) {
	p, s := fake(t, map[string]struct {
		code int
		body string
	}{"POST /v0.1/merchants/MC1/readers/rdr_1/terminate": {202, ``}})
	if err := p.Cancel(context.Background(), uuid.New(), "rdr_1"); err != nil {
		t.Fatal(err)
	}
	if s.method != "POST" || s.auth != "Bearer sup_sk_x" {
		t.Errorf("request %+v", s)
	}
	if err := p.Cancel(context.Background(), uuid.New(), "rdr_9"); err == nil {
		t.Error("a 404 terminate must fail")
	}
}

func TestSumup_NotConfigured(t *testing.T) {
	p := Use(memStore{})
	if p != instance || p.baseURL != "https://api.sumup.com" {
		t.Fatal("Use must hand back the registered instance")
	}
	if _, ok := payment.LookupTerminal(Name); !ok {
		t.Error("not registered as a terminal provider")
	}
	ctx := context.Background()
	if _, err := p.Status(ctx, uuid.New(), "x", ""); err == nil {
		t.Error("status without keys must fail")
	}
	if _, err := p.Readers(ctx, uuid.New()); err == nil {
		t.Error("readers without keys must fail")
	}
	if (sumupModule{}).Name() != Name || (sumupModule{}).Register() != nil {
		t.Error("module")
	}
}
