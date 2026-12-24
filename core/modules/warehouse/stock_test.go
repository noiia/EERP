package warehouse

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"core/internal/auth"
	"core/orm"
	"core/orm/access"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

// stockFix: company A (default, active) owns WA and WA2; B owns WB and WS,
// WS shared with A. P is a stocked product.
type stockFix struct {
	t               *testing.T
	db              *orm.DB
	me              auth.Identity
	a, b            uuid.UUID
	wa, wa2, wb, ws uuid.UUID
	p               uuid.UUID
	exec            func(string, ...any)
}

func stockSetup(t *testing.T) *stockFix {
	t.Helper()
	app, tenant, a, b, user, exec := locSetup(t)
	t.Cleanup(func() {
		for _, table := range []string{"stock_quant", "stock_cost", "stock_move_line", "stock_move"} {
			_, _ = app.DB.Exec(context.Background(), `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	f := &stockFix{t: t, db: app.DB, me: auth.Identity{TenantID: tenant, UserID: user}, a: a, b: b, exec: exec,
		wa: uuid.New(), wa2: uuid.New(), wb: uuid.New(), ws: uuid.New()}
	exec(`INSERT INTO stock_location (id, tenant_id, name, kind, company_id, active) VALUES
		($1,$2,'WA','warehouse',$3,true),($4,$2,'WA2','warehouse',$3,true),($5,$2,'WB','warehouse',$6,true),($7,$2,'WS','warehouse',$6,true)`,
		f.wa, tenant, a, f.wa2, f.wb, b, f.ws)
	exec(`INSERT INTO stock_location_company (tenant_id, location_id, company_id) VALUES ($1,$2,$3)`, tenant, f.ws, a)
	f.p = mkProduct(exec, f.me, ProductStocked)
	return f
}

type testLine struct {
	product  uuid.UUID
	qty      float64
	unitCost *float64
}

// move inserts a planned move of company A and its lines; it returns the move and line ids.
func (f *stockFix) move(typ string, src, dst *uuid.UUID, lines ...testLine) (uuid.UUID, []uuid.UUID) {
	id := uuid.New()
	f.exec(`INSERT INTO stock_move (id, tenant_id, reference, move_type, status, company_id, source_location_id, destination_location_id,
		address_complement, address_street, address_zip_code, address_city, address_state, address_country)
		VALUES ($1,$2,'MV-T',$3,'planned',$4,$5,$6,'','','','','','')`, id, f.me.TenantID, typ, f.a, src, dst)
	var ids []uuid.UUID
	for _, l := range lines {
		lid := uuid.New()
		f.exec(`INSERT INTO stock_move_line (id, tenant_id, move_id, product_id, asked_qty, unit_cost) VALUES ($1,$2,$3,$4,$5,$6)`,
			lid, f.me.TenantID, id, l.product, l.qty, l.unitCost)
		ids = append(ids, lid)
	}
	return id, ids
}

func (f *stockFix) validate(move uuid.UUID) (ValidateResult, error) {
	var res ValidateResult
	err := orm.Transact(context.Background(), f.db, func(tx *orm.Tx) error {
		var err error
		res, err = ValidateMove(context.Background(), tx, f.me.TenantID, move, time.Now())
		return err
	})
	return res, err
}

func (f *stockFix) mustValidate(move uuid.UUID) ValidateResult {
	f.t.Helper()
	res, err := f.validate(move)
	if err != nil {
		f.t.Fatalf("validate: %v", err)
	}
	return res
}

func (f *stockFix) receive(loc uuid.UUID, qty, cost float64) {
	f.t.Helper()
	m, _ := f.move(MoveReception, nil, &loc, testLine{f.p, qty, &cost})
	f.mustValidate(m)
}

// quant reads the live quant of P at loc; found=false when none exists.
func (f *stockFix) quant(loc, product uuid.UUID) (qty, value float64, negative, found bool) {
	err := f.db.QueryRow(context.Background(), `SELECT quantity, value, negative FROM stock_quant WHERE tenant_id = $1 AND location_id = $2 AND product_id = $3 AND deleted_at IS NULL`,
		f.me.TenantID, loc, product).Scan(&qty, &value, &negative)
	if errors.Is(err, orm.ErrNotFound) {
		return 0, 0, false, false
	}
	if err != nil {
		f.t.Fatal(err)
	}
	return qty, value, negative, true
}

func (f *stockFix) cost(company uuid.UUID) float64 {
	f.t.Helper()
	var c float64
	if err := f.db.QueryRow(context.Background(), `SELECT average_cost FROM stock_cost WHERE tenant_id = $1 AND company_id = $2 AND product_id = $3 AND deleted_at IS NULL`,
		f.me.TenantID, company, f.p).Scan(&c); err != nil {
		f.t.Fatal(err)
	}
	return c
}

func near(a, b float64) bool { return math.Abs(a-b) < 1e-6 }

func (f *stockFix) wantQuant(loc uuid.UUID, qty, value float64) {
	f.t.Helper()
	q, v, _, _ := f.quant(loc, f.p)
	if !near(q, qty) || !near(v, value) {
		f.t.Errorf("quant %v / value %v, want %v / %v", q, v, qty, value)
	}
}

func TestValidateMove_Reception(t *testing.T) {
	f := stockSetup(t)
	f.receive(f.wa, 10, 5)
	f.wantQuant(f.wa, 10, 50)
	if c := f.cost(f.a); !near(c, 5) {
		t.Errorf("cost %v, want 5", c)
	}
	f.receive(f.wa, 10, 8)
	f.wantQuant(f.wa, 20, 130)
	if c := f.cost(f.a); !near(c, 6.5) {
		t.Errorf("cost %v, want 6.5", c)
	}
}

func TestValidateMove_Delivery(t *testing.T) {
	f := stockSetup(t)
	f.receive(f.wa, 10, 5)
	f.receive(f.wa, 10, 8)
	m, lines := f.move(MoveDelivery, &f.wa, nil, testLine{f.p, 4, nil})
	f.mustValidate(m)
	f.wantQuant(f.wa, 16, 104)
	var unit float64
	if err := f.db.QueryRow(context.Background(), `SELECT unit_cost FROM stock_move_line WHERE id = $1`, lines[0]).Scan(&unit); err != nil || !near(unit, 6.5) {
		t.Errorf("line unit_cost %v %v, want 6.5", unit, err)
	}
	var status string
	var eff *time.Time
	if err := f.db.QueryRow(context.Background(), `SELECT status, effective_date FROM stock_move WHERE id = $1`, m).Scan(&status, &eff); err != nil || status != MoveDone || eff == nil {
		t.Errorf("move status %q effective %v %v", status, eff, err)
	}
}

func TestValidateMove_Restocking(t *testing.T) {
	f := stockSetup(t)
	f.receive(f.wa, 16, 6.5)
	m, _ := f.move(MoveRestocking, &f.wa, &f.wa2, testLine{f.p, 6, nil})
	f.mustValidate(m)
	f.wantQuant(f.wa, 10, 65)
	f.wantQuant(f.wa2, 6, 39)
}

// A restocking into another owner's (shared) location blends the incoming
// quantity at the source owner's cost into the destination owner's average.
func TestValidateMove_CrossOwnerRestockingBlendsCost(t *testing.T) {
	t.Run("destination owner without a cost", func(t *testing.T) {
		f := stockSetup(t)
		f.receive(f.wa, 5, 3)
		m, lines := f.move(MoveRestocking, &f.wa, &f.ws, testLine{f.p, 2, nil})
		f.mustValidate(m)
		f.wantQuant(f.ws, 2, 6)
		f.wantQuant(f.wa, 3, 9)
		if c := f.cost(f.b); !near(c, 3) {
			t.Errorf("B cost %v, want 3", c)
		}
		if c := f.cost(f.a); !near(c, 3) {
			t.Errorf("A cost %v, want 3 (the source's cost never changes)", c)
		}
		var unit float64
		if err := f.db.QueryRow(context.Background(), `SELECT unit_cost FROM stock_move_line WHERE id = $1`, lines[0]).Scan(&unit); err != nil || !near(unit, 3) {
			t.Errorf("line unit_cost %v %v, want the source owner's 3", unit, err)
		}
	})
	t.Run("destination owner with stock", func(t *testing.T) {
		f := stockSetup(t)
		f.receive(f.wb, 10, 5) // B: 10 @ 5
		f.receive(f.wa, 10, 3) // A: 10 @ 3
		m, _ := f.move(MoveRestocking, &f.wa, &f.ws, testLine{f.p, 10, nil})
		f.mustValidate(m)
		if c := f.cost(f.b); !near(c, 4) {
			t.Errorf("B cost %v, want 4", c)
		}
		f.wantQuant(f.ws, 10, 40)
		f.wantQuant(f.wb, 10, 40)
		f.wantQuant(f.wa, 0, 0)
	})
}

// A malformed stored move (a raw write, another module's bug) is refused, never a panic.
func TestValidateMove_InvalidStoredMove(t *testing.T) {
	f := stockSetup(t)
	for name, m := range map[string]struct {
		typ      string
		src, dst *uuid.UUID
	}{
		"reception without destination":  {MoveReception, nil, nil},
		"delivery without source":        {MoveDelivery, nil, nil},
		"restocking without destination": {MoveRestocking, &f.wa, nil},
		"unknown type":                   {"teleport", &f.wa, nil},
	} {
		t.Run(name, func(t *testing.T) {
			id, _ := f.move(m.typ, m.src, m.dst, testLine{f.p, 1, nil})
			if _, err := f.validate(id); !errors.Is(err, ErrInvalidMove) {
				t.Fatalf("err %v, want ErrInvalidMove", err)
			}
			if rec := f.serveMove(NewMoveHandler(f.db).Validate, id); rec.Code != http.StatusUnprocessableEntity {
				t.Errorf("HTTP %d %s, want 422", rec.Code, rec.Body)
			}
		})
	}
}

func TestValidateMove_Discard(t *testing.T) {
	f := stockSetup(t)
	m, _ := f.move(MoveDiscard, &f.wa, nil, testLine{f.p, 1, nil})
	f.mustValidate(m)
	if q, _, neg, _ := f.quant(f.wa, f.p); !near(q, -1) || !neg {
		t.Errorf("quant %v negative %v, want -1 true", q, neg)
	}
}

func TestValidateMove_ReceptionAfterNegative(t *testing.T) {
	f := stockSetup(t)
	f.exec(`INSERT INTO stock_quant (tenant_id, location_id, product_id, quantity, value, negative) VALUES ($1,$2,$3,-5,-20,true)`, f.me.TenantID, f.wa, f.p)
	f.exec(`INSERT INTO stock_cost (tenant_id, company_id, product_id, average_cost) VALUES ($1,$2,$3,4)`, f.me.TenantID, f.a, f.p)
	m, _ := f.move(MoveReception, nil, &f.wa, testLine{f.p, 10, ptr(6.0)})
	res := f.mustValidate(m)
	if c := f.cost(f.a); !near(c, 6) {
		t.Errorf("cost %v, want 6 (on-hand clamped to 0)", c)
	}
	f.wantQuant(f.wa, 5, 30)
	if _, _, neg, _ := f.quant(f.wa, f.p); neg {
		t.Error("quant still flagged negative")
	}
	if len(res.Negative) != 0 {
		t.Errorf("Negative %v, want none", res.Negative)
	}
}

func TestValidateMove_NegativeReported(t *testing.T) {
	f := stockSetup(t)
	f.receive(f.wa, 2, 1)
	// Two lines on the same key: still reported once.
	m, _ := f.move(MoveDelivery, &f.wa, nil, testLine{f.p, 3, nil}, testLine{f.p, 2, nil})
	res := f.mustValidate(m)
	if len(res.Negative) != 1 || res.Negative[0] != (QuantKey{LocationID: f.wa, ProductID: f.p}) {
		t.Errorf("Negative %+v, want the WA/P key once", res.Negative)
	}
	if q, _, neg, _ := f.quant(f.wa, f.p); !near(q, -3) || !neg {
		t.Errorf("quant %v negative %v, want -3 true", q, neg)
	}
}

// A move's lines are stamped and checked together: each keeps its own done
// quantity, and only the keys that end negative are reported.
func TestValidateMove_SeveralLines(t *testing.T) {
	f := stockSetup(t)
	short := mkProduct(f.exec, f.me, ProductStocked)
	f.receive(f.wa, 10, 1)
	m, lines := f.move(MoveDelivery, &f.wa, nil, testLine{f.p, 4, nil}, testLine{short, 3, nil}, testLine{f.p, 5, nil})
	f.exec(`UPDATE stock_move_line SET done_qty = 2 WHERE id = $1`, lines[2])
	res := f.mustValidate(m)
	if len(res.Negative) != 1 || res.Negative[0] != (QuantKey{LocationID: f.wa, ProductID: short}) {
		t.Errorf("Negative %+v, want only the short product", res.Negative)
	}
	f.wantQuant(f.wa, 4, 4)
	for i, want := range []float64{4, 3, 2} {
		var done float64
		if err := f.db.QueryRow(context.Background(), `SELECT done_qty FROM stock_move_line WHERE id = $1`, lines[i]).Scan(&done); err != nil || !near(done, want) {
			t.Errorf("line %d done_qty %v %v, want %v", i, done, err, want)
		}
	}
}

func TestValidateMove_RevaluesOtherLocations(t *testing.T) {
	f := stockSetup(t)
	f.receive(f.wa, 10, 5)
	f.receive(f.wa2, 10, 5)
	f.receive(f.wa, 20, 8)
	if c := f.cost(f.a); !near(c, 6.5) {
		t.Errorf("cost %v, want 6.5", c)
	}
	f.wantQuant(f.wa, 30, 195)
	f.wantQuant(f.wa2, 10, 65)
}

func TestValidateMove_SkipsServiceAndConsumable(t *testing.T) {
	f := stockSetup(t)
	cons, svc := mkProduct(f.exec, f.me, ProductConsumable), mkProduct(f.exec, f.me, ProductService)
	m, lines := f.move(MoveReception, nil, &f.wa, testLine{cons, 3, nil}, testLine{svc, 2, nil})
	f.mustValidate(m)
	var done *float64
	if err := f.db.QueryRow(context.Background(), `SELECT done_qty FROM stock_move_line WHERE id = $1`, lines[0]).Scan(&done); err != nil || done == nil || !near(*done, 3) {
		t.Errorf("consumable done_qty %v %v, want 3", done, err)
	}
	if err := f.db.QueryRow(context.Background(), `SELECT done_qty FROM stock_move_line WHERE id = $1`, lines[1]).Scan(&done); err != nil || done != nil {
		t.Errorf("service done_qty %v %v, want untouched", done, err)
	}
	for _, p := range []uuid.UUID{cons, svc} {
		if _, _, _, found := f.quant(f.wa, p); found {
			t.Errorf("a quant exists for %s", p)
		}
	}
}

func TestValidateMove_NotPlanned(t *testing.T) {
	f := stockSetup(t)
	m, _ := f.move(MoveReception, nil, &f.wa, testLine{f.p, 1, ptr(1.0)})
	f.mustValidate(m)
	if _, err := f.validate(m); !errors.Is(err, ErrNotPlanned) {
		t.Errorf("second validate: %v, want ErrNotPlanned", err)
	}
	cancel := func(id uuid.UUID) error {
		return orm.Transact(context.Background(), f.db, func(tx *orm.Tx) error {
			return CancelMove(context.Background(), tx, f.me.TenantID, id)
		})
	}
	if err := cancel(m); !errors.Is(err, ErrNotPlanned) {
		t.Errorf("cancel done: %v, want ErrNotPlanned", err)
	}
	planned, _ := f.move(MoveReception, nil, &f.wa, testLine{f.p, 1, nil})
	if err := cancel(planned); err != nil {
		t.Fatalf("cancel planned: %v", err)
	}
	if _, err := f.validate(planned); !errors.Is(err, ErrNotPlanned) {
		t.Errorf("validate cancelled: %v, want ErrNotPlanned", err)
	}
	if _, err := f.validate(uuid.New()); !errors.Is(err, orm.ErrNotFound) {
		t.Errorf("validate unknown: %v, want not found", err)
	}
}

func TestValidateMove_ConcurrentOnce(t *testing.T) {
	f := stockSetup(t)
	m, _ := f.move(MoveReception, nil, &f.wa, testLine{f.p, 10, ptr(5.0)})
	var wg sync.WaitGroup
	errs := make([]error, 2)
	for i := range errs {
		wg.Go(func() { _, errs[i] = f.validate(m) })
	}
	wg.Wait()
	ok, refused := 0, 0
	for _, err := range errs {
		switch {
		case err == nil:
			ok++
		case errors.Is(err, ErrNotPlanned):
			refused++
		default:
			t.Errorf("unexpected error %v", err)
		}
	}
	if ok != 1 || refused != 1 {
		t.Errorf("ok %d refused %d, want 1 and 1", ok, refused)
	}
	f.wantQuant(f.wa, 10, 50)
}

func (f *stockFix) serveMove(h echo.HandlerFunc, id uuid.UUID) *httptest.ResponseRecorder {
	e := echo.New()
	req := newReq(http.MethodPost, ``, f.me)
	req = req.WithContext(access.WithTenant(req.Context(), f.me.TenantID))
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	c.SetPathValues(echo.PathValues{{Name: "id", Value: id.String()}})
	if err := h(c); err != nil {
		e.HTTPErrorHandler(c, err)
	}
	return rec
}

func TestMoveHandler_Validate(t *testing.T) {
	f := stockSetup(t)
	h := NewMoveHandler(f.db)
	m, _ := f.move(MoveDelivery, &f.wa, nil, testLine{f.p, 2, nil})
	rec := f.serveMove(h.Validate, m)
	var out struct {
		Record   StockMove  `json:"record"`
		Negative []QuantKey `json:"negative"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); rec.Code != http.StatusOK || err != nil || out.Record.Status != MoveDone || out.Record.ID != m {
		t.Fatalf("validate: %d %s", rec.Code, rec.Body)
	}
	if len(out.Negative) != 1 || out.Negative[0].LocationID != f.wa || !strings.Contains(rec.Body.String(), `"variant_id":null`) {
		t.Errorf("negative: %s", rec.Body)
	}
	if rec := f.serveMove(h.Validate, m); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "NOT_PLANNED") {
		t.Errorf("validate twice: %d %s", rec.Code, rec.Body)
	}
	if rec := f.serveMove(h.Cancel, m); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "NOT_PLANNED") {
		t.Errorf("cancel done: %d %s", rec.Code, rec.Body)
	}
	// Nothing negative: negative is [] (never null). WA is still at -2, so receive into WA2.
	r, _ := f.move(MoveReception, nil, &f.wa2, testLine{f.p, 1, ptr(1.0)})
	if rec := f.serveMove(h.Validate, r); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"negative":[]`) {
		t.Errorf("validate reception: %d %s", rec.Code, rec.Body)
	}
	planned, _ := f.move(MoveReception, nil, &f.wa, testLine{f.p, 1, nil})
	if rec := f.serveMove(h.Cancel, planned); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"status":"cancelled"`) {
		t.Errorf("cancel: %d %s", rec.Code, rec.Body)
	}
	// B's move into WB is invisible to a company A user: 404 on both routes.
	hidden := uuid.New()
	f.exec(`INSERT INTO stock_move (id, tenant_id, reference, move_type, status, company_id, destination_location_id,
		address_complement, address_street, address_zip_code, address_city, address_state, address_country)
		VALUES ($1,$2,'MV-B','reception','planned',$3,$4,'','','','','','')`, hidden, f.me.TenantID, f.b, f.wb)
	for name, hf := range map[string]echo.HandlerFunc{"validate": h.Validate, "cancel": h.Cancel} {
		if rec := f.serveMove(hf, hidden); rec.Code != http.StatusNotFound {
			t.Errorf("%s invisible: %d %s", name, rec.Code, rec.Body)
		}
	}
}

func TestValidateMove_RefusesNegativeDone(t *testing.T) {
	f := stockSetup(t)
	m, lines := f.move(MoveReception, nil, &f.wa, testLine{f.p, 2, ptr(1.0)})
	f.exec(`UPDATE stock_move_line SET done_qty = -1 WHERE id = $1`, lines[0]) // a raw write the guard would refuse
	if _, err := f.validate(m); err == nil || !strings.Contains(err.Error(), "negative done quantity") {
		t.Fatalf("validate: %v, want a negative done quantity error", err)
	}
	if _, _, _, found := f.quant(f.wa, f.p); found {
		t.Error("a quant was written: the transaction must roll back")
	}
}

func TestValidateMove_RefusesCrossCompanyRestocking(t *testing.T) {
	f := stockSetup(t)
	f.receive(f.ws, 5, 3)
	m, _ := f.move(MoveRestocking, &f.ws, &f.wa, testLine{f.p, 2, nil})
	if _, err := f.validate(m); !errors.Is(err, ErrCrossCompany) {
		t.Fatalf("err %v, want ErrCrossCompany", err)
	}
	f.wantQuant(f.ws, 5, 15)
	if _, _, _, found := f.quant(f.wa, f.p); found {
		t.Error("destination quant written")
	}
}
