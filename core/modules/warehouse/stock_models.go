package warehouse

import (
	"core/orm/model"

	"github.com/google/uuid"
)

// ProductCompany makes a product available to one company; a product with no
// live link is available to every company. Generic CRUD (the form's tags
// widget writes it), unique live (product, company) index in Migrate.
type ProductCompany struct {
	model.BaseModel
	ProductID uuid.UUID `db:"product_id,index" json:"product_id"`
	CompanyID uuid.UUID `db:"company_id" json:"company_id"`
}

// Stock location kinds. Markets are created only by CreateMarketLocation.
const (
	LocationWarehouse = "warehouse"
	LocationMarket    = "market"
)

// StockLocation is a place stock lives, owned by a company (nil = the default
// company) and optionally shared with others through StockLocationCompany.
type StockLocation struct {
	model.BaseModel
	Name      string     `db:"name" json:"name"`
	Kind      string     `db:"kind" json:"kind"`
	CompanyID *uuid.UUID `db:"company_id" json:"company_id"`
	Active    *bool      `db:"active" json:"active"`
}

// StockLocationCompany shares a location with one more company; unique live
// (location, company) index in Migrate.
type StockLocationCompany struct {
	model.BaseModel
	LocationID uuid.UUID `db:"location_id,index" json:"location_id"`
	CompanyID  uuid.UUID `db:"company_id" json:"company_id"`
}
