package accounting

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"core/internal/auth"
	"core/internal/company"
	"core/internal/settings"
	"core/internal/testdb"
	_ "core/modules/auth"
	_ "core/modules/chatter"
	_ "core/modules/company"
	_ "core/modules/contact"
	_ "core/modules/mail"
	_ "core/modules/settings"
	"core/modules/warehouse"
	"core/orm"
	"core/orm/access"

	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
)

type accountingFixture struct {
	app      *orm.App
	tenant   uuid.UUID
	userID   uuid.UUID
	company  uuid.UUID
	handler  *Handler
	identity auth.Identity
}

func newAccountingFixture(t *testing.T) accountingFixture {
	t.Helper()
	ctx := context.Background()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "auth", "company", "settings", "contact", "mail", "chatter", "warehouse", "accounting")
	tenant, user := uuid.New(), uuid.New()
	var companyID uuid.UUID
	if _, err := app.DB.Exec(ctx, `INSERT INTO users (id, tenant_id, email) VALUES ($1, $2, $3)`,
		user, tenant, user.String()+"@accounting.test"); err != nil {
		t.Fatal(err)
	}
	if err := app.DB.QueryRow(ctx, `INSERT INTO company (tenant_id, name, is_default) VALUES ($1, 'Test Co', true) RETURNING id`,
		tenant).Scan(&companyID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{
			"account_move_line_tax", "account_move_line", "account_move_recipient",
			"account_move", "account_payment", "account_sequence",
			"account_product_supplier_tax", "account_product_tax", "account_tax",
			"product_variant", "product", "contact", "app_settings", "company", "users",
		} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	return accountingFixture{
		app:      app,
		tenant:   tenant,
		userID:   user,
		company:  companyID,
		handler:  NewHandler(app.DB, settings.NewRepository(app.DB), company.NewRepository(app.DB)),
		identity: auth.Identity{TenantID: tenant, UserID: user},
	}
}

func (f accountingFixture) ctx() context.Context { return context.Background() }

// serveAccounting invokes h directly with identity in the request context.
func serveAccounting(t *testing.T, h echo.HandlerFunc, method, body string, identity auth.Identity, id string) *httptest.ResponseRecorder {
	t.Helper()
	e := echo.New()
	req := httptest.NewRequest(method, "/", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(access.WithTenant(auth.SetIdentity(req.Context(), identity), identity.TenantID))
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)
	if id != "" {
		c.SetPathValues(append(c.PathValues(), echo.PathValue{Name: "id", Value: id}))
	}
	if err := h(c); err != nil {
		e.HTTPErrorHandler(c, err)
	}
	return rec
}

func (f accountingFixture) move(t *testing.T, moveType string) AccountMove {
	t.Helper()
	zero := 0.0
	m, err := orm.MustRepo[AccountMove](f.app.DB).Create(f.ctx(), AccountMove{
		TenantID: f.tenant, MoveType: moveType, CompanyID: f.company,
		State: "draft", PaymentState: "not_paid",
		AmountUntaxed: &zero, AmountTax: &zero, AmountTotal: &zero, AmountPaid: &zero, AmountResidual: &zero,
	})
	if err != nil {
		t.Fatalf("create move: %v", err)
	}
	return m
}

func (f accountingFixture) product(t *testing.T, price float64) warehouse.Product {
	t.Helper()
	p, err := orm.MustRepo[warehouse.Product](f.app.DB).Create(f.ctx(), warehouse.Product{
		TenantID: f.tenant, Name: "Widget", UnitPrice: price,
	})
	if err != nil {
		t.Fatalf("create product: %v", err)
	}
	return p
}

func (f accountingFixture) variant(t *testing.T, productID uuid.UUID) warehouse.ProductVariant {
	t.Helper()
	v, err := orm.MustRepo[warehouse.ProductVariant](f.app.DB).Create(f.ctx(), warehouse.ProductVariant{
		TenantID: f.tenant, ProductID: productID, Name: "Widget Standard",
	})
	if err != nil {
		t.Fatalf("create variant: %v", err)
	}
	return v
}

func (f accountingFixture) tax(t *testing.T, name, use string, rate float64) AccountTax {
	t.Helper()
	tx, err := orm.MustRepo[AccountTax](f.app.DB).Create(f.ctx(), AccountTax{
		TenantID: f.tenant, Name: name, Kind: "percentage", Rate: rate, TypeTaxUse: use,
	})
	if err != nil {
		t.Fatalf("create tax: %v", err)
	}
	return tx
}

func (f accountingFixture) linkCustomerTax(t *testing.T, productID, taxID uuid.UUID) {
	t.Helper()
	if _, err := orm.MustRepo[AccountProductTax](f.app.DB).Create(f.ctx(), AccountProductTax{
		TenantID: f.tenant, ProductID: productID, TaxID: taxID,
	}); err != nil {
		t.Fatalf("link customer tax: %v", err)
	}
}

func (f accountingFixture) linkVendorTax(t *testing.T, productID, taxID uuid.UUID) {
	t.Helper()
	if _, err := orm.MustRepo[AccountProductSupplierTax](f.app.DB).Create(f.ctx(), AccountProductSupplierTax{
		TenantID: f.tenant, ProductID: productID, TaxID: taxID,
	}); err != nil {
		t.Fatalf("link vendor tax: %v", err)
	}
}

func (f accountingFixture) lineByID(t *testing.T, id uuid.UUID) AccountMoveLine {
	t.Helper()
	line, err := orm.MustRepo[AccountMoveLine](f.app.DB).FindOne(f.ctx(),
		orm.Cond("id = $1 AND tenant_id = $2", id, f.tenant))
	if err != nil {
		t.Fatalf("read line: %v", err)
	}
	return line
}

func (f accountingFixture) moveByID(t *testing.T, id uuid.UUID) AccountMove {
	t.Helper()
	m, err := orm.MustRepo[AccountMove](f.app.DB).FindOne(f.ctx(),
		orm.Cond("id = $1 AND tenant_id = $2", id, f.tenant))
	if err != nil {
		t.Fatalf("read move: %v", err)
	}
	return m
}

func (f accountingFixture) links(t *testing.T, lineID uuid.UUID) []AccountMoveLineTax {
	t.Helper()
	links, err := orm.MustRepo[AccountMoveLineTax](f.app.DB).FindAll(f.ctx(),
		orm.Cond("move_line_id = $1 AND tenant_id = $2", lineID, f.tenant))
	if err != nil {
		t.Fatalf("read line taxes: %v", err)
	}
	return links
}
