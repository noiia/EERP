package accounting

import (
	"context"
	"testing"
	"time"

	"core/internal/testdb"
	"core/orm"

	"github.com/google/uuid"
)

func TestFormatNumber(t *testing.T) {
	if got := formatNumber("INV", 2026, 1); got != "INV-2026-0001" {
		t.Errorf("formatNumber(%q, 2026, 1) = %q, want %q", "INV", got, "INV-2026-0001")
	}
	if got := formatNumber("RBILL", 2026, 12345); got != "RBILL-2026-12345" {
		t.Errorf("formatNumber(%q, 2026, 12345) = %q, want %q", "RBILL", got, "RBILL-2026-12345")
	}
}

// newSequenceFixture opens a test database migrated with only the
// accounting module and cleans up account_sequence rows for its tenant.
func newSequenceFixture(t *testing.T) (*orm.DB, uuid.UUID) {
	t.Helper()
	ctx := context.Background()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "accounting")
	tenant := uuid.New()
	t.Cleanup(func() {
		_, _ = app.DB.Exec(ctx, `DELETE FROM account_sequence WHERE tenant_id = $1`, tenant)
	})
	return app.DB, tenant
}

func TestNextNumberIncrementsPerCompanyYearAndKind(t *testing.T) {
	db, tenant := newSequenceFixture(t)
	ctx := context.Background()
	company, otherCompany := uuid.New(), uuid.New()
	at := time.Date(2026, 3, 15, 0, 0, 0, 0, time.UTC)

	if got, err := NextNumber(ctx, db, tenant, company, "out_invoice", at); err != nil {
		t.Fatalf("first out_invoice: %v", err)
	} else if got != "INV-2026-0001" {
		t.Errorf("first out_invoice = %q, want %q", got, "INV-2026-0001")
	}
	if got, err := NextNumber(ctx, db, tenant, company, "out_invoice", at); err != nil {
		t.Fatalf("second out_invoice: %v", err)
	} else if got != "INV-2026-0002" {
		t.Errorf("second out_invoice = %q, want %q", got, "INV-2026-0002")
	}
	if got, err := NextNumber(ctx, db, tenant, company, "in_invoice", at); err != nil {
		t.Fatalf("first in_invoice: %v", err)
	} else if got != "BILL-2026-0001" {
		t.Errorf("first in_invoice = %q, want %q", got, "BILL-2026-0001")
	}
	if got, err := NextNumber(ctx, db, tenant, otherCompany, "out_invoice", at); err != nil {
		t.Fatalf("first out_invoice for other company: %v", err)
	} else if got != "INV-2026-0001" {
		t.Errorf("first out_invoice for other company = %q, want %q", got, "INV-2026-0001")
	}
	if _, err := NextNumber(ctx, db, tenant, company, "unknown", at); err == nil {
		t.Error("unknown kind: expected an error, got nil")
	}
}
