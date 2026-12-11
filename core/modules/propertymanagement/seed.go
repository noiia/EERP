package propertymanagement

import (
	"context"
	"errors"
	"fmt"
	"time"

	"core/internal/auth"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
)

// Development seed data — DEV ONLY, gated behind the seed_demo_data config flag
// (main.go). It populates the module's full entity
// graph — a property with equipment (and a damage-state history), a tenant, and one
// generated rent receipt (parent + per-tenant child, the same shape the real Generate
// Rent Receipt header button produces) — so the module has something to look at right
// after `make run-back`, without needing the frontend's own Settings -> Developer seed
// (core-front/CLAUDE.md's dev-seed.ts, which only reaches contact/crm/product/sale/quote).
//
// The tenant Contact row stays raw SQL: it keeps this
// file free of any cross-module Go import for it — Contact lives in
// contact's UNEXPORTED internal package (core/modules/contact/module.go), and unlike
// crm's own CRM type it has no exported alias re-exposing it (crm/model.go's own comment
// explains why an inheriting module needs that re-export at all). The other rows go through
// Repository.Upsert on a fixed id with DO NOTHING, so every startup can re-run it.
var (
	demoContactID          = uuid.MustParse("000000d0-0000-0000-0000-000000000001")
	demoProperty1ID        = uuid.MustParse("000000d1-0000-0000-0000-000000000001")
	demoProperty2ID        = uuid.MustParse("000000d1-0000-0000-0000-000000000002")
	demoTenantLinkID       = uuid.MustParse("000000d2-0000-0000-0000-000000000001")
	demoEquipmentWaterID   = uuid.MustParse("000000d3-0000-0000-0000-000000000001")
	demoEquipmentFridgeID  = uuid.MustParse("000000d3-0000-0000-0000-000000000002")
	demoStatusWaterID      = uuid.MustParse("000000d4-0000-0000-0000-000000000001")
	demoStatusFridgeGoodID = uuid.MustParse("000000d4-0000-0000-0000-000000000002")
	demoStatusFridgeBadID  = uuid.MustParse("000000d4-0000-0000-0000-000000000003")
	demoRentParentID       = uuid.MustParse("000000d5-0000-0000-0000-000000000001")
	demoRentChildID        = uuid.MustParse("000000d5-0000-0000-0000-000000000002")
)

// SeedDemoData populates two demo properties: "Riverside Apartment" (a tenant, two
// pieces of equipment with a damage-state history, and a rent receipt already generated
// last period) and "Lakeside Cottage" (no tenant/equipment/receipt yet — the "nothing
// happened here so far" state a real workspace also starts most properties in).
func SeedDemoData(ctx context.Context, db *orm.DB) error {
	now := time.Now()
	waterBuyDate := now.AddDate(-1, -2, 0)
	fridgeBuyDate := now.AddDate(-2, 0, 0)
	fridgeBadDate := now.AddDate(0, -1, 0)
	lastPeriod := now.AddDate(0, -1, 0).Format("2006-01")
	generatedAt := now.AddDate(0, -1, 5)

	// raw upsert: the contact model is private to the contact module (see above).
	if _, err := db.Exec(ctx, `INSERT INTO contact (id, tenant_id, name, email, company, status, created_at, updated_at)
		VALUES ($1, $2, 'Jean Dupont', 'jean.dupont@example.com', '', 'customer', NOW(), NOW())
		ON CONFLICT (id) DO NOTHING`, demoContactID, auth.DevTenantID); err != nil {
		return fmt.Errorf("seed property management demo data: %w", err)
	}
	at := func(id uuid.UUID) model.BaseModel { return model.BaseModel{ID: id, TenantID: auth.DevTenantID} }
	property1, property2 := demoProperty1ID, demoProperty2ID
	streetNo1, streetNo2 := 45, 12
	parent := demoRentParentID
	steps := []func() error{
		func() error {
			return seedRow(ctx, db, PropertyManagement{BaseModel: at(property1), Name: "Riverside Apartment", AddressNumber: &streetNo1,
				AddressStreet: "Rue de la Paix", AddressZipCode: "75002", AddressCity: "Paris", AddressCountry: "France",
				FloorArea: 68.5, LastReceiptMonth: &lastPeriod})
		},
		func() error {
			return seedRow(ctx, db, PropertyManagement{BaseModel: at(property2), Name: "Lakeside Cottage", AddressNumber: &streetNo2,
				AddressStreet: "Lake View Road", AddressZipCode: "74000", AddressCity: "Annecy", AddressCountry: "France", FloorArea: 120})
		},
		func() error {
			return seedRow(ctx, db, PropertyManagementTenant{BaseModel: at(demoTenantLinkID), PropertyManagementID: property1, ContactID: demoContactID})
		},
		func() error {
			return seedRow(ctx, db, PropertyManagementEquipment{BaseModel: at(demoEquipmentWaterID), PropertyManagementID: property1,
				Name: "Water Heater", Quantity: 1, CurrentState: "good", BuyingPrice: 450, BuyingDate: &waterBuyDate})
		},
		func() error {
			return seedRow(ctx, db, PropertyManagementEquipment{BaseModel: at(demoEquipmentFridgeID), PropertyManagementID: property1,
				Name: "Refrigerator", Quantity: 1, CurrentState: "damaged", BuyingPrice: 620, BuyingDate: &fridgeBuyDate})
		},
		func() error {
			return seedRow(ctx, db, PropertyManagementEquipmentStatus{BaseModel: at(demoStatusWaterID), PropertyManagementEquipmentID: demoEquipmentWaterID, Date: &waterBuyDate, State: "good"})
		},
		func() error {
			return seedRow(ctx, db, PropertyManagementEquipmentStatus{BaseModel: at(demoStatusFridgeGoodID), PropertyManagementEquipmentID: demoEquipmentFridgeID, Date: &fridgeBuyDate, State: "good"})
		},
		func() error {
			return seedRow(ctx, db, PropertyManagementEquipmentStatus{BaseModel: at(demoStatusFridgeBadID), PropertyManagementEquipmentID: demoEquipmentFridgeID, Date: &fridgeBadDate, State: "damaged"})
		},
		func() error {
			return seedRow(ctx, db, PropertyManagementRentReceipt{BaseModel: at(demoRentParentID), PropertyManagementID: &property1, IsParent: true,
				Period: lastPeriod, GeneratedAt: &generatedAt, PropertyName: "Riverside Apartment",
				PropertyAddress: "45 Rue de la Paix, 75002 Paris, France", FloorArea: 68.5, TenantNames: "Jean Dupont"})
		},
		func() error {
			return seedRow(ctx, db, PropertyManagementRentReceipt{BaseModel: at(demoRentChildID), ParentID: &parent,
				Period: lastPeriod, GeneratedAt: &generatedAt, PropertyName: "Riverside Apartment",
				PropertyAddress: "45 Rue de la Paix, 75002 Paris, France", FloorArea: 68.5, TenantNames: "Jean Dupont"})
		},
	}
	for _, step := range steps {
		if err := step(); err != nil {
			return fmt.Errorf("seed property management demo data: %w", err)
		}
	}
	return nil
}

// seedRow inserts row unless its fixed id already exists.
func seedRow[T any](ctx context.Context, db *orm.DB, row T) error {
	_, err := orm.MustRepo[T](db).Upsert(ctx, row, []string{"id"}, "")
	if errors.Is(err, orm.ErrNotFound) {
		return nil // the row exists but was deleted: leave it so (the re-read skips deleted rows)
	}
	return err
}
