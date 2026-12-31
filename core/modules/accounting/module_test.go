package accounting

import (
	"testing"

	"core/orm"
)

// Every ERP table must carry a tenant_id column so the generic CRUD layer
// isolates rows per tenant (see security-breach-rm.md item 1/1a).
func TestRegisterRegistersTenantID(t *testing.T) {
	if err := (&accountingModule{}).Register(); err != nil {
		t.Fatalf("register: %v", err)
	}

	for _, table := range []string{
		"account_move",
		"account_move_line",
		"account_move_line_tax",
		"account_move_recipient",
		"account_tax",
		"account_product_tax",
		"account_product_supplier_tax",
		"account_payment",
	} {
		fields, ok := orm.MigrationFieldsForTable(table)
		if !ok {
			t.Fatalf("%s table not registered", table)
		}
		found := false
		for _, f := range fields {
			if f.Column == "tenant_id" {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("%s is missing tenant_id — tenant isolation would not apply", table)
		}
	}
}
