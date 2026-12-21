package propertymanagement

import (
	"context"
	"testing"

	"core/internal/testdb"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
)

// A rent receipt PDF also shows on its property: a parent receipt names the
// property itself, a tenant's (child) receipt reaches it through its parent;
// an unknown receipt has none.
func TestReceiptProperty(t *testing.T) {
	ctx := context.Background()
	app := testdb.Open(t)
	testdb.MigrateModules(t, app, "company", "settings", "sale", "propertymanagement")
	tenant := uuid.New()
	t.Cleanup(func() {
		for _, table := range []string{"property_management_rent_receipt", "property_management"} {
			_, _ = app.DB.Exec(ctx, `DELETE FROM `+table+` WHERE tenant_id = $1`, tenant)
		}
	})
	in := model.BaseModel{TenantID: tenant}
	property, err := orm.MustRepo[PropertyManagement](app.DB).Create(ctx, PropertyManagement{BaseModel: in, Name: "Flat"})
	must(t, err)
	receipts := orm.MustRepo[PropertyManagementRentReceipt](app.DB)
	parent, err := receipts.Create(ctx, PropertyManagementRentReceipt{BaseModel: in, PropertyManagementID: &property.ID, IsParent: true})
	must(t, err)
	child, err := receipts.Create(ctx, PropertyManagementRentReceipt{BaseModel: in, ParentID: &parent.ID})
	must(t, err)

	for name, id := range map[string]uuid.UUID{"parent": parent.ID, "child": child.ID} {
		got, err := receiptProperty(ctx, app.DB, tenant, id)
		must(t, err)
		if len(got) != 1 || got[0].Table != "property_management" || got[0].ID != property.ID {
			t.Errorf("%s: anchors = %+v, want the property", name, got)
		}
	}
	for name, args := range map[string][2]uuid.UUID{
		"unknown receipt": {tenant, uuid.New()},
		"other tenant":    {uuid.New(), child.ID},
	} {
		got, err := receiptProperty(ctx, app.DB, args[0], args[1])
		must(t, err)
		if len(got) != 0 {
			t.Errorf("%s: anchors = %+v, want none", name, got)
		}
	}
}
