package warehouse

import (
	"time"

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

// StockQuant is the quantity of one product (variant) at one location. Written
// only by validated movements; the generic surface is read-only. Unique live
// (location, product, variant) index in Migrate.
type StockQuant struct {
	model.BaseModel
	LocationID uuid.UUID  `db:"location_id,index" json:"location_id"`
	ProductID  uuid.UUID  `db:"product_id,index" json:"product_id"`
	VariantID  *uuid.UUID `db:"variant_id" json:"variant_id"`
	Quantity   float64    `db:"quantity" json:"quantity"`
	Value      float64    `db:"value" json:"value"`
	Negative   bool       `db:"negative" json:"negative"`
}

// StockCost is a company's weighted average unit cost of a product (variant).
// Read-only like StockQuant; unique live (company, product, variant) index.
type StockCost struct {
	model.BaseModel
	CompanyID   uuid.UUID  `db:"company_id" json:"company_id"`
	ProductID   uuid.UUID  `db:"product_id,index" json:"product_id"`
	VariantID   *uuid.UUID `db:"variant_id" json:"variant_id"`
	AverageCost float64    `db:"average_cost" json:"average_cost"`
}

// Move types.
const (
	MoveReception  = "reception"
	MoveDelivery   = "delivery"
	MoveDiscard    = "discard"
	MoveRestocking = "restocking"
)

// Move statuses. Only the server sets them (validate/cancel).
const (
	MovePlanned   = "planned"
	MoveDone      = "done"
	MoveCancelled = "cancelled"
)

// Incoterms is the closed set of Incoterms 2020 a move may carry.
var Incoterms = []string{"EXW", "FCA", "CPT", "CIP", "DAP", "DPU", "DDP", "FAS", "FOB", "CFR", "CIF"}

// StockMove is a reception, delivery, discard or restocking. Reference,
// status, effective date and counterpart are server-only (move_guard.go).
type StockMove struct {
	model.BaseModel
	Reference             string     `db:"reference" json:"reference"`
	MoveType              string     `db:"move_type" json:"move_type"`
	CompanyID             *uuid.UUID `db:"company_id,index" json:"company_id"`
	PartnerID             *uuid.UUID `db:"partner_id" json:"partner_id"`
	SourceLocationID      *uuid.UUID `db:"source_location_id,index" json:"source_location_id"`
	DestinationLocationID *uuid.UUID `db:"destination_location_id,index" json:"destination_location_id"`
	Status                string     `db:"status" json:"status"`
	PlannedDate           *time.Time `db:"planned_date" json:"planned_date"`
	EffectiveDate         *time.Time `db:"effective_date" json:"effective_date"`
	OriginTable           *string    `db:"origin_table" json:"origin_table"`
	OriginID              *uuid.UUID `db:"origin_id" json:"origin_id"`
	OriginRef             *string    `db:"origin_ref" json:"origin_ref"`
	CounterpartMoveID     *uuid.UUID `db:"counterpart_move_id" json:"counterpart_move_id"`
	// Delivery details: the address widget's 7 columns, as on company.
	AddressNumber     *int       `db:"address_number" json:"address_number"`
	AddressComplement string     `db:"address_complement" json:"address_complement"`
	AddressStreet     string     `db:"address_street" json:"address_street"`
	AddressZipCode    string     `db:"address_zip_code" json:"address_zip_code"`
	AddressCity       string     `db:"address_city" json:"address_city"`
	AddressState      string     `db:"address_state" json:"address_state"`
	AddressCountry    string     `db:"address_country" json:"address_country"`
	Carrier           *string    `db:"carrier" json:"carrier"`
	TrackingNumber    *string    `db:"tracking_number" json:"tracking_number"`
	Weight            *float64   `db:"weight" json:"weight"`
	WeightUomID       *uuid.UUID `db:"weight_uom_id" json:"weight_uom_id"`
	ShippingDate      *time.Time `db:"shipping_date" json:"shipping_date"`
	Incoterm          *string    `db:"incoterm" json:"incoterm"`
	DeliveryNote      *string    `db:"delivery_note" json:"delivery_note"`
}

// StockMoveLine is one product (variant) of a move. Read-only once its move
// is done or cancelled. pos_ticket_id: unique live, set by the point of sale.
type StockMoveLine struct {
	model.BaseModel
	MoveID      uuid.UUID  `db:"move_id,index" json:"move_id"`
	ProductID   uuid.UUID  `db:"product_id,index" json:"product_id"`
	VariantID   *uuid.UUID `db:"variant_id" json:"variant_id"`
	AskedQty    float64    `db:"asked_qty" json:"asked_qty"`
	DoneQty     *float64   `db:"done_qty" json:"done_qty"`
	Packages    *int       `db:"packages" json:"packages"`
	UomID       *uuid.UUID `db:"uom_id" json:"uom_id"`
	UnitCost    *float64   `db:"unit_cost" json:"unit_cost"`
	PosTicketID *uuid.UUID `db:"pos_ticket_id" json:"pos_ticket_id"`
}
