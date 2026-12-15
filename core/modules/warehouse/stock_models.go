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
