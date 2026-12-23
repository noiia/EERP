package sale

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"core/internal/chatter"
	"core/orm"
	"core/orm/model"

	"github.com/google/uuid"
)

// A line's taxes are its variant's: the product's taxes (product_tax) plus the
// variant's own extra taxes (variant_tax, the variant form's "Extra taxes"),
// copied onto the line as tax links when it is created or its variant changes.
// A tax both carry counts once. Lines no longer have a single tax_rate.

// VariantTax links a variant to one of its extra taxes — generic CRUD (the
// variant form's tags widget writes it), unique (variant, tax) index in Migrate.
type VariantTax struct {
	model.BaseModel
	VariantID uuid.UUID `db:"variant_id,index" json:"variant_id"`
	SaleTaxID uuid.UUID `db:"sale_tax_id" json:"sale_tax_id"`
}

// QuoteLineTax is quote_line's taxes junction — SaleLineTax's twin; its
// Create/Delete are hand-mounted so (un)tagging recomputes the line and quote.
type QuoteLineTax struct {
	model.BaseModel
	QuoteLineID uuid.UUID `db:"quote_line_id,index" json:"quote_line_id"`
	SaleTaxID   uuid.UUID `db:"sale_tax_id" json:"sale_tax_id"`
}

// variantLineTaxes is what a new line on variantID is taxed with: the
// product's taxes, then the variant's extra ones, each tax once.
func variantLineTaxes(ctx context.Context, ex orm.Executor, tenant, productID, variantID uuid.UUID) ([]SaleTax, error) {
	rows, err := ex.Query(ctx, `
		SELECT sale_tax_id FROM (
			SELECT sale_tax_id, 0 AS src, created_at FROM product_tax
			 WHERE product_id = $1 AND tenant_id = $3 AND deleted_at IS NULL
			UNION ALL
			SELECT sale_tax_id, 1, created_at FROM variant_tax
			 WHERE variant_id = $2 AND tenant_id = $3 AND deleted_at IS NULL
		) l ORDER BY src, created_at`, productID, variantID, tenant)
	if err != nil {
		return nil, fmt.Errorf("sale: read line taxes: %w", err)
	}
	defer rows.Close()
	var ids []uuid.UUID
	seen := map[uuid.UUID]bool{}
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return ResolveTaxes(ctx, orm.MustRepo[SaleTax](ex), tenant, ids)
}

// linkQuoteLineTaxes gives a quote line one quote_line_tax link per tax.
func linkQuoteLineTaxes(ctx context.Context, ex orm.Executor, tenant, lineID uuid.UUID, taxes []SaleTax) error {
	repo := orm.MustRepo[QuoteLineTax](ex)
	for _, t := range taxes {
		if _, err := repo.Create(ctx, QuoteLineTax{QuoteLineID: lineID, SaleTaxID: t.ID, TenantID: tenant}); err != nil {
			return fmt.Errorf("sale: link quote line tax: %w", err)
		}
	}
	return nil
}

// quoteLineTaxes resolves a quote line's own tax links.
func quoteLineTaxes(ctx context.Context, ex orm.Executor, tenant, lineID uuid.UUID) ([]SaleTax, error) {
	links, err := orm.MustRepo[QuoteLineTax](ex).FindAll(ctx, orm.Cond("quote_line_id = $1 AND tenant_id = $2", lineID, tenant))
	if err != nil {
		return nil, err
	}
	ids := make([]uuid.UUID, len(links))
	for i, l := range links {
		ids[i] = l.SaleTaxID
	}
	return ResolveTaxes(ctx, orm.MustRepo[SaleTax](ex), tenant, ids)
}

// relinkQuoteLineTaxes replaces a quote line's tax links with its variant's taxes.
func relinkQuoteLineTaxes(ctx context.Context, ex orm.Executor, tenant, lineID, productID, variantID uuid.UUID) ([]SaleTax, error) {
	if _, err := ex.Exec(ctx, `UPDATE quote_line_tax SET deleted_at = now()
		WHERE quote_line_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, lineID, tenant); err != nil {
		return nil, err
	}
	taxes, err := variantLineTaxes(ctx, ex, tenant, productID, variantID)
	if err != nil {
		return nil, err
	}
	return taxes, linkQuoteLineTaxes(ctx, ex, tenant, lineID, taxes)
}

// relinkSaleLineTaxes replaces an invoice line's tax links with its variant's taxes.
func relinkSaleLineTaxes(ctx context.Context, ex orm.Executor, tenant, lineID, productID, variantID uuid.UUID) ([]SaleTax, error) {
	if _, err := ex.Exec(ctx, `UPDATE sale_line_tax SET deleted_at = now()
		WHERE sale_line_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, lineID, tenant); err != nil {
		return nil, err
	}
	taxes, err := variantLineTaxes(ctx, ex, tenant, productID, variantID)
	if err != nil {
		return nil, err
	}
	return taxes, linkLineTaxes(ctx, orm.MustRepo[SaleLineTax](ex), tenant, lineID, taxes)
}

// taxesChanged reports whether a variant's current taxes differ from a quote
// line's (as sets). A variant that no longer exists counts as unchanged.
func taxesChanged(ctx context.Context, ex orm.Executor, tenant, variantID uuid.UUID, quoted []SaleTax) (bool, error) {
	var productID uuid.UUID
	err := ex.QueryRow(ctx, `SELECT product_id FROM product_variant WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
		variantID, tenant).Scan(&productID)
	if errors.Is(err, orm.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	current, err := variantLineTaxes(ctx, ex, tenant, productID, variantID)
	if err != nil {
		return false, err
	}
	return !sameTaxes(current, quoted), nil
}

func sameTaxes(a, b []SaleTax) bool {
	set := map[uuid.UUID]bool{}
	for _, t := range a {
		set[t.ID] = true
	}
	seen := map[uuid.UUID]bool{}
	for _, t := range b {
		if !set[t.ID] {
			return false
		}
		seen[t.ID] = true
	}
	return len(seen) == len(set)
}

// logTaxChange posts the accept's warning on the new invoice's chatter.
func logTaxChange(ctx context.Context, tx *orm.Tx, tenant, invoiceID, author uuid.UUID, lines []string) error {
	var email string
	err := tx.QueryRow(ctx, `SELECT email FROM users WHERE id = $1 AND tenant_id = $2`, author, tenant).Scan(&email)
	if err != nil && !errors.Is(err, orm.ErrNotFound) {
		return err
	}
	_, err = orm.MustRepo[chatter.ChatterMessage](tx).Create(ctx, chatter.ChatterMessage{
		BaseModel:   model.BaseModel{TenantID: tenant},
		TableName:   "invoice",
		RecordID:    invoiceID,
		AuthorID:    author,
		AuthorEmail: email,
		Kind:        "log",
		Body:        "Taxes kept from the quote differ from the products' current taxes: " + strings.Join(lines, ", "),
	})
	return err
}
