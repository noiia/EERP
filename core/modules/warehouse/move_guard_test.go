package warehouse

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"core/internal/auth"
	"core/internal/company"
	"core/internal/testdb"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

func ptr[T any](v T) *T { return &v }

func TestCheckMove(t *testing.T) {
	a, b, hidden := uuid.New(), uuid.New(), uuid.New()
	visible := func(id uuid.UUID) bool { return id == a || id == b }
	for _, tt := range []struct {
		name string
		m    StockMove
		want string // "" = valid
	}{
		{"reception with source", StockMove{MoveType: MoveReception, SourceLocationID: &a, DestinationLocationID: &b}, "source_location_id"},
		{"reception without destination", StockMove{MoveType: MoveReception}, "destination_location_id"},
		{"delivery without source", StockMove{MoveType: MoveDelivery}, "source_location_id"},
		{"discard with destination", StockMove{MoveType: MoveDiscard, SourceLocationID: &a, DestinationLocationID: &b}, "destination_location_id"},
		{"restocking same location", StockMove{MoveType: MoveRestocking, SourceLocationID: &a, DestinationLocationID: &a}, "destination_location_id"},
		{"restocking invisible destination", StockMove{MoveType: MoveRestocking, SourceLocationID: &a, DestinationLocationID: &hidden}, "destination_location_id"},
		{"unknown type", StockMove{MoveType: "teleport"}, "move_type"},
		{"bad incoterm", StockMove{MoveType: MoveDiscard, SourceLocationID: &a, Incoterm: ptr("XYZ")}, "incoterm"},
		{"valid reception", StockMove{MoveType: MoveReception, DestinationLocationID: &a, Incoterm: ptr("DAP")}, ""},
		{"valid delivery", StockMove{MoveType: MoveDelivery, SourceLocationID: &a}, ""},
		{"valid discard", StockMove{MoveType: MoveDiscard, SourceLocationID: &a}, ""},
		{"valid restocking", StockMove{MoveType: MoveRestocking, SourceLocationID: &a, DestinationLocationID: &b}, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got := CheckMove(tt.m, visible)
			if tt.want == "" {
				if len(got) != 0 {
					t.Fatalf("want valid, got %v", got)
				}
				return
			}
			if _, ok := got[tt.want]; !ok {
				t.Fatalf("want error on %s, got %v", tt.want, got)
			}
		})
	}
}

// moveSetup: company A (default, active) with warehouse WA, company B with WB.
func moveSetup(t *testing.T) (g *Guard, me auth.Identity, wa, wb uuid.UUID, exec func(string, ...any)) {
	t.Helper()
	app, tenant, a, b, user, exec := locSetup(t)
	t.Cleanup(func() {
		for _, table := range []string{"stock_move_line", "stock_move"} {
			_, _ = app.DB.Exec(context.Background(), `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	wa, wb = uuid.New(), uuid.New()
	exec(`INSERT INTO stock_location (id, tenant_id, name, kind, company_id, active) VALUES ($1,$2,'WA','warehouse',$3,true),($4,$2,'WB','warehouse',$5,true)`, wa, tenant, a, wb, b)
	return NewGuard(app.DB, company.NewRepository(app.DB), nil), auth.Identity{TenantID: tenant, UserID: user}, wa, wb, exec
}

func mkMove(exec func(string, ...any), me auth.Identity, status string, dst uuid.UUID) uuid.UUID {
	id := uuid.New()
	exec(`INSERT INTO stock_move (id, tenant_id, reference, move_type, status, destination_location_id,
		address_complement, address_street, address_zip_code, address_city, address_state, address_country)
		VALUES ($1,$2,'MV-T','reception',$3,$4,'','','','','','')`, id, me.TenantID, status, dst)
	return id
}

func mkProduct(exec func(string, ...any), me auth.Identity, typ string) uuid.UUID {
	id := uuid.New()
	exec(`INSERT INTO product (id, tenant_id, name, reference, description, unit_price, type) VALUES ($1,$2,'P','','',0,$3)`, id, me.TenantID, typ)
	return id
}

func serveAt(t *testing.T, h echo.HandlerFunc, method string, id uuid.UUID, body string, me auth.Identity) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	rec := httptest.NewRecorder()
	c := e.NewContext(newReq(method, body, me), rec)
	c.SetPathValues(echo.PathValues{{Name: "id", Value: id.String()}})
	if err := h(c); err != nil {
		e.HTTPErrorHandler(c, err)
	}
	return rec
}

func errFields(t *testing.T, rec *httptest.ResponseRecorder) (string, []string) {
	t.Helper()
	var out struct {
		Error struct {
			Code   string   `json:"code"`
			Fields []string `json:"fields"`
		} `json:"error"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out.Error.Code, out.Error.Fields
}

func okNext(status int) echo.HandlerFunc {
	return func(c *echo.Context) error { return c.NoContent(status) }
}

func TestMoveGuard_Create(t *testing.T) {
	g, me, wa, _, _ := moveSetup(t)
	var got map[string]any
	h := g.OnMoveCreate(func(c *echo.Context) error {
		got, _ = readBody(c)
		return c.NoContent(http.StatusCreated)
	})
	body := fmt.Sprintf(`{"move_type":"reception","destination_location_id":%q,"status":"done","reference":"MINE","effective_date":"2026-01-01T00:00:00Z"}`, wa)
	rec := serve(t, h, body, me)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body)
	}
	ref := regexp.MustCompile(fmt.Sprintf(`^MV-%d-\d{5}$`, time.Now().Year()))
	if s, _ := got["reference"].(string); !ref.MatchString(s) || s == "MINE" {
		t.Errorf("reference %v", got["reference"])
	}
	if got["status"] != MovePlanned {
		t.Errorf("status %v, want planned", got["status"])
	}
	if _, ok := got["effective_date"]; ok {
		t.Errorf("effective_date kept: %v", got["effective_date"])
	}
	var company string
	if err := g.db.QueryRow(context.Background(), `SELECT active_company_id::text FROM users WHERE id = $1`, me.UserID).Scan(&company); err != nil {
		t.Fatal(err)
	}
	if got["company_id"] != company {
		t.Errorf("company_id %v, want %s", got["company_id"], company)
	}
	first := got["reference"]
	serve(t, h, body, me)
	if got["reference"] == first {
		t.Errorf("second create reused %v", first)
	}
	// An invalid move takes no number and reaches no handler.
	if rec := serve(t, h, `{"move_type":"reception"}`, me); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("invalid create: %d", rec.Code)
	}
}

// A location the move type doesn't use (a form keeps a field filled before the
// type changed) is cleared, not refused.
func TestMoveGuard_UnusedLocationCleared(t *testing.T) {
	g, me, wa, _, _ := moveSetup(t)
	var got map[string]any
	h := g.OnMoveCreate(func(c *echo.Context) error {
		got, _ = readBody(c)
		return c.NoContent(http.StatusCreated)
	})
	for _, tc := range []struct{ name, body, cleared string }{
		{"reception drops source", fmt.Sprintf(`{"move_type":"reception","source_location_id":%q,"destination_location_id":%q}`, wa, wa), "source_location_id"},
		{"discard drops destination", fmt.Sprintf(`{"move_type":"discard","source_location_id":%q,"destination_location_id":%q}`, wa, wa), "destination_location_id"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if rec := serve(t, h, tc.body, me); rec.Code != http.StatusCreated {
				t.Fatalf("create: %d %s", rec.Code, rec.Body)
			}
			if v, ok := got[tc.cleared]; !ok || v != nil {
				t.Errorf("%s = %v (present %v), want null", tc.cleared, v, ok)
			}
		})
	}
}

func TestMoveGuard_DoneImmutable(t *testing.T) {
	g, me, wa, wb, exec := moveSetup(t)
	done, planned := mkMove(exec, me, MoveDone, wa), mkMove(exec, me, MovePlanned, wa)
	if rec := serveAt(t, g.OnMoveUpdate(okNext(200)), http.MethodPut, done, `{"origin_ref":"x"}`, me); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("PUT done: %d %s", rec.Code, rec.Body)
	}
	if rec := serveAt(t, g.OnMoveDelete(okNext(200)), http.MethodDelete, done, ``, me); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "MOVE_DONE") {
		t.Errorf("DELETE done: %d %s", rec.Code, rec.Body)
	}
	if rec := serveAt(t, g.OnMoveDelete(okNext(200)), http.MethodDelete, planned, ``, me); rec.Code != http.StatusOK {
		t.Errorf("DELETE planned: %d %s", rec.Code, rec.Body)
	}
	// The merged result is checked: a planned reception may not lose its destination.
	if rec := serveAt(t, g.OnMoveUpdate(okNext(200)), http.MethodPut, planned, `{"destination_location_id":null}`, me); rec.Code != http.StatusUnprocessableEntity {
		t.Errorf("PUT invalid merge: %d %s", rec.Code, rec.Body)
	}
	if rec := serveAt(t, g.OnMoveUpdate(okNext(200)), http.MethodPut, planned, `{"origin_ref":"ok"}`, me); rec.Code != http.StatusOK {
		t.Errorf("PUT planned: %d %s", rec.Code, rec.Body)
	}
	// Another company's move is invisible: 404.
	other := mkMove(exec, me, MovePlanned, wb)
	if rec := serveAt(t, g.OnMoveUpdate(okNext(200)), http.MethodPut, other, `{}`, me); rec.Code != http.StatusNotFound {
		t.Errorf("PUT invisible: %d", rec.Code)
	}
	// A database failure is a 500, never swallowed.
	broken := NewGuard(testdb.Closed(t).DB, nil, nil)
	if rec := serveAt(t, broken.OnMoveDelete(okNext(200)), http.MethodDelete, planned, ``, me); rec.Code != http.StatusInternalServerError {
		t.Errorf("DELETE on a closed pool: %d", rec.Code)
	}
}

func TestMoveGuard_DoneLinesReadOnly(t *testing.T) {
	g, me, wa, _, exec := moveSetup(t)
	prod := mkProduct(exec, me, ProductStocked)
	h := g.OnLineWrite(okNext(200))
	for _, status := range []string{MoveDone, MoveCancelled} {
		move := mkMove(exec, me, status, wa)
		line := uuid.New()
		exec(`INSERT INTO stock_move_line (id, tenant_id, move_id, product_id, asked_qty) VALUES ($1,$2,$3,$4,1)`, line, me.TenantID, move, prod)
		for _, tt := range []struct {
			method string
			body   string
		}{
			{http.MethodPost, fmt.Sprintf(`{"move_id":%q,"product_id":%q,"asked_qty":2}`, move, prod)},
			{http.MethodPut, `{"asked_qty":5}`},
			{http.MethodDelete, ``},
		} {
			rec := serveAt(t, h, tt.method, line, tt.body, me)
			if code, fields := errFields(t, rec); rec.Code != http.StatusUnprocessableEntity || code != "VALIDATION_ERROR" || !slices.Equal(fields, []string{"move_id"}) {
				t.Errorf("%s %s line: %d %s", status, tt.method, rec.Code, rec.Body)
			}
		}
	}
	planned := mkMove(exec, me, MovePlanned, wa)
	if rec := serveAt(t, h, http.MethodPost, uuid.New(), fmt.Sprintf(`{"move_id":%q,"product_id":%q,"asked_qty":2}`, planned, prod), me); rec.Code != http.StatusOK {
		t.Errorf("planned line: %d %s", rec.Code, rec.Body)
	}
}

func TestMoveGuard_ServiceLineRefused(t *testing.T) {
	g, me, wa, _, exec := moveSetup(t)
	svc := mkProduct(exec, me, ProductService)
	move := mkMove(exec, me, MovePlanned, wa)
	rec := serveAt(t, g.OnLineWrite(okNext(200)), http.MethodPost, uuid.New(), fmt.Sprintf(`{"move_id":%q,"product_id":%q,"asked_qty":1}`, move, svc), me)
	if _, fields := errFields(t, rec); rec.Code != http.StatusUnprocessableEntity || !slices.Equal(fields, []string{"product_id"}) {
		t.Errorf("service line: %d %s", rec.Code, rec.Body)
	}
}

func TestMoveGuard_CompanyForced(t *testing.T) {
	g, me, wa, _, exec := moveSetup(t)
	var got map[string]any
	capture := func(c *echo.Context) error {
		got, _ = readBody(c)
		return c.NoContent(http.StatusOK)
	}
	var active string
	if err := g.db.QueryRow(context.Background(), `SELECT active_company_id::text FROM users WHERE id = $1`, me.UserID).Scan(&active); err != nil {
		t.Fatal(err)
	}
	other := uuid.NewString()
	serve(t, g.OnMoveCreate(capture), fmt.Sprintf(`{"move_type":"reception","destination_location_id":%q,"company_id":%q}`, wa, other), me)
	if got["company_id"] != active {
		t.Errorf("POST company_id %v, want the active %s", got["company_id"], active)
	}
	planned := mkMove(exec, me, MovePlanned, wa)
	got = nil
	if rec := serveAt(t, g.OnMoveUpdate(capture), http.MethodPut, planned, fmt.Sprintf(`{"company_id":%q}`, other), me); rec.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", rec.Code, rec.Body)
	}
	if _, ok := got["company_id"]; ok {
		t.Errorf("PUT kept company_id %v", got["company_id"])
	}
}

func TestLocation_CompanyImmutable(t *testing.T) {
	g, me, wa, wb, _ := moveSetup(t)
	var got map[string]any
	h := g.OnLocationWrite(func(c *echo.Context) error {
		got, _ = readBody(c)
		return c.NoContent(http.StatusOK)
	})
	var active string
	if err := g.db.QueryRow(context.Background(), `SELECT active_company_id::text FROM users WHERE id = $1`, me.UserID).Scan(&active); err != nil {
		t.Fatal(err)
	}
	serve(t, h, fmt.Sprintf(`{"name":"X","company_id":%q}`, uuid.NewString()), me)
	if got["company_id"] != active {
		t.Errorf("POST company_id %v, want the active %s", got["company_id"], active)
	}
	got = nil
	if rec := serveAt(t, h, http.MethodPut, wa, fmt.Sprintf(`{"name":"Y","company_id":%q}`, wb), me); rec.Code != http.StatusOK {
		t.Fatalf("PUT: %d %s", rec.Code, rec.Body)
	}
	if _, ok := got["company_id"]; ok {
		t.Errorf("PUT kept company_id %v", got["company_id"])
	}
}

func TestMoveGuard_LineRestore(t *testing.T) {
	g, me, wa, _, exec := moveSetup(t)
	prod := mkProduct(exec, me, ProductStocked)
	h := g.OnLineRestore(okNext(200))
	deletedLine := func(status string) uuid.UUID {
		move, line := mkMove(exec, me, status, wa), uuid.New()
		exec(`INSERT INTO stock_move_line (id, tenant_id, move_id, product_id, asked_qty, deleted_at) VALUES ($1,$2,$3,$4,1,now())`, line, me.TenantID, move, prod)
		return line
	}
	planned := mkMove(exec, me, MovePlanned, wa)
	// The body is ignored: a client can't point the check at another move.
	rec := serveAt(t, h, http.MethodPost, deletedLine(MoveDone), fmt.Sprintf(`{"move_id":%q,"product_id":%q}`, planned, prod), me)
	if _, fields := errFields(t, rec); rec.Code != http.StatusUnprocessableEntity || !slices.Equal(fields, []string{"move_id"}) {
		t.Errorf("restore on a done move: %d %s", rec.Code, rec.Body)
	}
	if rec := serveAt(t, h, http.MethodPost, deletedLine(MovePlanned), ``, me); rec.Code != http.StatusOK {
		t.Errorf("restore on a planned move: %d %s", rec.Code, rec.Body)
	}
	if rec := serveAt(t, h, http.MethodPost, uuid.New(), ``, me); rec.Code != http.StatusNotFound {
		t.Errorf("restore of an unknown line: %d", rec.Code)
	}
}

func TestMoveGuard_QuantitySigns(t *testing.T) {
	g, me, wa, _, exec := moveSetup(t)
	prod := mkProduct(exec, me, ProductStocked)
	move := mkMove(exec, me, MovePlanned, wa)
	line := uuid.New()
	exec(`INSERT INTO stock_move_line (id, tenant_id, move_id, product_id, asked_qty) VALUES ($1,$2,$3,$4,1)`, line, me.TenantID, move, prod)
	h := g.OnLineWrite(okNext(200))
	post := func(extra string) string {
		return fmt.Sprintf(`{"move_id":%q,"product_id":%q%s}`, move, prod, extra)
	}
	for _, tt := range []struct {
		name, method, body string
		want               []string // nil = accepted
	}{
		{"asked zero", http.MethodPost, post(`,"asked_qty":0`), []string{"asked_qty"}},
		{"asked negative", http.MethodPost, post(`,"asked_qty":-1`), []string{"asked_qty"}},
		{"done negative", http.MethodPost, post(`,"asked_qty":1,"done_qty":-1`), []string{"done_qty"}},
		{"packages negative", http.MethodPost, post(`,"asked_qty":1,"packages":-1`), []string{"packages"}},
		{"unit cost negative", http.MethodPost, post(`,"asked_qty":1,"unit_cost":-0.5`), []string{"unit_cost"}},
		{"all at once", http.MethodPost, post(`,"asked_qty":0,"done_qty":-1,"packages":-2,"unit_cost":-3`), []string{"asked_qty", "done_qty", "packages", "unit_cost"}},
		{"put asked zero", http.MethodPut, `{"asked_qty":0}`, []string{"asked_qty"}},
		{"zeros allowed", http.MethodPost, post(`,"asked_qty":0.5,"done_qty":0,"packages":0,"unit_cost":0`), nil},
		{"put null done", http.MethodPut, `{"done_qty":null}`, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := serveAt(t, h, tt.method, line, tt.body, me)
			code, fields := errFields(t, rec)
			if tt.want == nil {
				if rec.Code != http.StatusOK {
					t.Fatalf("%d %s, want accepted", rec.Code, rec.Body)
				}
				return
			}
			if rec.Code != http.StatusUnprocessableEntity || code != "VALIDATION_ERROR" || !slices.Equal(fields, tt.want) {
				t.Errorf("%d %s %v, want 422 %v", rec.Code, code, fields, tt.want)
			}
		})
	}
}

func TestMoveGuard_RestockingCrossCompany(t *testing.T) {
	f := stockSetup(t) // WA, WA2 owned by A; WS owned by B, shared with A; active company A
	g := NewGuard(f.db, company.NewRepository(f.db), nil)
	h := g.OnMoveCreate(okNext(http.StatusCreated))
	for _, tt := range []struct {
		name     string
		src, dst uuid.UUID
		want     int
	}{
		{"same owner", f.wa, f.wa2, http.StatusCreated},
		{"destination shared with the source's owner", f.wa, f.ws, http.StatusCreated},
		{"different owner, destination not shared", f.ws, f.wa, http.StatusUnprocessableEntity},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := serve(t, h, fmt.Sprintf(`{"move_type":"restocking","source_location_id":%q,"destination_location_id":%q}`, tt.src, tt.dst), f.me)
			if rec.Code != tt.want {
				t.Fatalf("%d %s, want %d", rec.Code, rec.Body, tt.want)
			}
			if _, fields := errFields(t, rec); tt.want == http.StatusUnprocessableEntity && !slices.Equal(fields, []string{"destination_location_id"}) {
				t.Errorf("fields %v", fields)
			}
		})
	}
	// PUT checks the merged move too.
	m, _ := f.move(MoveRestocking, &f.wa, &f.wa2)
	rec := serveAt(t, g.OnMoveUpdate(okNext(200)), http.MethodPut, m, fmt.Sprintf(`{"source_location_id":%q,"destination_location_id":%q}`, f.ws, f.wa), f.me)
	if _, fields := errFields(t, rec); rec.Code != http.StatusUnprocessableEntity || !slices.Equal(fields, []string{"destination_location_id"}) {
		t.Errorf("PUT cross-company: %d %s", rec.Code, rec.Body)
	}
}

func TestMoveGuard_LineChecks(t *testing.T) {
	g, me, wa, _, exec := moveSetup(t)
	var b uuid.UUID
	if err := g.db.QueryRow(context.Background(), `SELECT id FROM company WHERE tenant_id = $1 AND NOT is_default`, me.TenantID).Scan(&b); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"product_company", "product_variant", "product_uoms"} {
			_, _ = g.db.Exec(context.Background(), `DELETE FROM `+table+` WHERE tenant_id = $1`, me.TenantID)
		}
	})
	p1, p2, onlyB, alsoA := mkProduct(exec, me, ProductStocked), mkProduct(exec, me, ProductStocked), mkProduct(exec, me, ProductStocked), mkProduct(exec, me, ProductStocked)
	exec(`INSERT INTO product_company (tenant_id, product_id, company_id) VALUES ($1,$2,$3),($1,$4,$3),($1,$4,$5)`, me.TenantID, onlyB, b, alsoA, mustCompany(t, g, me))
	v1, v2, uom := uuid.New(), uuid.New(), uuid.New()
	exec(`INSERT INTO product_variant (id, tenant_id, product_id, name) VALUES ($1,$2,$3,'V1'),($4,$2,$5,'V2')`, v1, me.TenantID, p1, v2, p2)
	exec(`INSERT INTO product_uoms (id, tenant_id, name, type, symbol) VALUES ($1,$2,'Box','custom','bx')`, uom, me.TenantID)
	move := mkMove(exec, me, MovePlanned, wa)
	line := uuid.New()
	exec(`INSERT INTO stock_move_line (id, tenant_id, move_id, product_id, variant_id, asked_qty) VALUES ($1,$2,$3,$4,$5,1)`, line, me.TenantID, move, p1, v1)
	var got map[string]any
	h := g.OnLineWrite(func(c *echo.Context) error {
		got, _ = readBody(c)
		return c.NoContent(http.StatusOK)
	})
	post := func(product uuid.UUID, extra string) string {
		return fmt.Sprintf(`{"move_id":%q,"product_id":%q,"asked_qty":1%s}`, move, product, extra)
	}
	for _, tt := range []struct {
		name, method, body string
		want               []string // nil = accepted
	}{
		{"variant of the product", http.MethodPost, post(p1, fmt.Sprintf(`,"variant_id":%q,"uom_id":%q`, v1, uom)), nil},
		{"variant of another product", http.MethodPost, post(p1, fmt.Sprintf(`,"variant_id":%q`, v2)), []string{"variant_id"}},
		{"unknown variant", http.MethodPost, post(p1, fmt.Sprintf(`,"variant_id":%q`, uuid.New())), []string{"variant_id"}},
		{"unknown unit", http.MethodPost, post(p1, fmt.Sprintf(`,"uom_id":%q`, uuid.New())), []string{"uom_id"}},
		{"product of another company only", http.MethodPost, post(onlyB, ``), []string{"product_id"}},
		{"product linked to the move's company too", http.MethodPost, post(alsoA, ``), nil},
		{"put: product change keeps the stored variant", http.MethodPut, fmt.Sprintf(`{"product_id":%q}`, p2), []string{"variant_id"}},
		{"put: product and variant change together", http.MethodPut, fmt.Sprintf(`{"product_id":%q,"variant_id":%q}`, p2, v2), nil},
		{"put: variant cleared", http.MethodPut, fmt.Sprintf(`{"product_id":%q,"variant_id":null}`, p2), nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := serveAt(t, h, tt.method, line, tt.body, me)
			code, fields := errFields(t, rec)
			if tt.want == nil {
				if rec.Code != http.StatusOK {
					t.Fatalf("%d %s, want accepted", rec.Code, rec.Body)
				}
				return
			}
			if rec.Code != http.StatusUnprocessableEntity || code != "VALIDATION_ERROR" || !slices.Equal(fields, tt.want) {
				t.Errorf("%d %s, want 422 %v", rec.Code, rec.Body, tt.want)
			}
		})
	}
	// pos_ticket_id is the point of sale's key: never client-written.
	for _, method := range []string{http.MethodPost, http.MethodPut} {
		got = nil
		if rec := serveAt(t, h, method, line, post(p1, fmt.Sprintf(`,"pos_ticket_id":%q`, uuid.New())), me); rec.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", method, rec.Code, rec.Body)
		}
		if _, ok := got["pos_ticket_id"]; ok {
			t.Errorf("%s kept pos_ticket_id", method)
		}
	}
}

func mustCompany(t *testing.T, g *Guard, me auth.Identity) uuid.UUID {
	t.Helper()
	var a uuid.UUID
	if err := g.db.QueryRow(context.Background(), `SELECT active_company_id FROM users WHERE id = $1`, me.UserID).Scan(&a); err != nil {
		t.Fatal(err)
	}
	return a
}
