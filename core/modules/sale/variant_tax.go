package sale

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"core/internal/chatter"
	"core/modules/warehouse"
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
	taxes, err := variantsTaxes(ctx, ex, tenant, map[uuid.UUID]uuid.UUID{variantID: productID})
	return taxes[variantID], err
}

// variantsTaxes is variantLineTaxes for a whole document's variants, given
// with their product, in two queries.
func variantsTaxes(ctx context.Context, ex orm.Executor, tenant uuid.UUID, productOf map[uuid.UUID]uuid.UUID) (map[uuid.UUID][]SaleTax, error) {
	variants, products := make([]uuid.UUID, 0, len(productOf)), make([]uuid.UUID, 0, len(productOf))
	for v, p := range productOf {
		variants, products = append(variants, v), append(products, p)
	}
	out, err := taxesBy(ctx, ex, tenant, `
		SELECT owner, sale_tax_id FROM (
			SELECT v.id AS owner, t.sale_tax_id, 0 AS src, t.created_at FROM unnest($1::uuid[], $2::uuid[]) AS v(id, product_id)
			  JOIN product_tax t ON t.product_id = v.product_id AND t.tenant_id = $3 AND t.deleted_at IS NULL
			UNION ALL
			SELECT variant_id, sale_tax_id, 1, created_at FROM variant_tax
			 WHERE variant_id = ANY($1) AND tenant_id = $3 AND deleted_at IS NULL
		) l ORDER BY src, created_at`, variants, products, tenant)
	for v, taxes := range out { // the product and the variant may share a tax
		seen := map[uuid.UUID]bool{}
		out[v] = slices.DeleteFunc(taxes, func(t SaleTax) bool {
			again := seen[t.ID]
			seen[t.ID] = true
			return again
		})
	}
	return out, err
}

// taxesBy resolves the (owner, sale_tax_id) rows of query into each owner's
// taxes, in row order; a tax linked twice counts twice, like ResolveTaxes.
func taxesBy(ctx context.Context, ex orm.Executor, tenant uuid.UUID, query string, args ...any) (map[uuid.UUID][]SaleTax, error) {
	rows, err := ex.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("sale: read line taxes: %w", err)
	}
	defer rows.Close()
	type link struct{ owner, tax uuid.UUID }
	var links []link
	var ids []uuid.UUID
	seen := map[uuid.UUID]bool{}
	for rows.Next() {
		var l link
		if err := rows.Scan(&l.owner, &l.tax); err != nil {
			return nil, err
		}
		links = append(links, l)
		if !seen[l.tax] {
			seen[l.tax] = true
			ids = append(ids, l.tax)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	taxes, err := ResolveTaxes(ctx, orm.MustRepo[SaleTax](ex), tenant, ids)
	if err != nil {
		return nil, err
	}
	byID := make(map[uuid.UUID]SaleTax, len(taxes))
	for _, t := range taxes {
		byID[t.ID] = t
	}
	out := map[uuid.UUID][]SaleTax{}
	for _, l := range links {
		if t, ok := byID[l.tax]; ok { // a deleted tax is skipped, like ResolveTaxes
			out[l.owner] = append(out[l.owner], t)
		}
	}
	return out, nil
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
	taxes, err := quoteLinesTaxes(ctx, ex, tenant, []uuid.UUID{lineID})
	return taxes[lineID], err
}

// quoteLinesTaxes and saleLinesTaxes resolve the tax links of a whole
// document's lines, by line.
func quoteLinesTaxes(ctx context.Context, ex orm.Executor, tenant uuid.UUID, lines []uuid.UUID) (map[uuid.UUID][]SaleTax, error) {
	return taxesBy(ctx, ex, tenant, `SELECT quote_line_id, sale_tax_id FROM quote_line_tax
		WHERE quote_line_id = ANY($1) AND tenant_id = $2 AND deleted_at IS NULL ORDER BY created_at, id`, lines, tenant)
}

func saleLinesTaxes(ctx context.Context, ex orm.Executor, tenant uuid.UUID, lines []uuid.UUID) (map[uuid.UUID][]SaleTax, error) {
	return taxesBy(ctx, ex, tenant, `SELECT sale_line_id, sale_tax_id FROM sale_line_tax
		WHERE sale_line_id = ANY($1) AND tenant_id = $2 AND deleted_at IS NULL ORDER BY created_at, id`, lines, tenant)
}

// relinkQuoteLineTaxes replaces a quote line's tax links with its variant's taxes.
func relinkQuoteLineTaxes(ctx context.Context, ex orm.Executor, tenant, lineID, productID, variantID uuid.UUID) ([]SaleTax, error) {
	taxes, err := variantLineTaxes(ctx, ex, tenant, productID, variantID)
	if err != nil {
		return nil, err
	}
	return taxes, replaceQuoteLineTaxes(ctx, ex, tenant, lineID, taxes)
}

// replaceQuoteLineTaxes makes taxes the quote line's only tax links.
func replaceQuoteLineTaxes(ctx context.Context, ex orm.Executor, tenant, lineID uuid.UUID, taxes []SaleTax) error {
	if _, err := ex.Exec(ctx, `UPDATE quote_line_tax SET deleted_at = now()
		WHERE quote_line_id = $1 AND tenant_id = $2 AND deleted_at IS NULL`, lineID, tenant); err != nil {
		return err
	}
	return linkQuoteLineTaxes(ctx, ex, tenant, lineID, taxes)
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

// changedLines names the quote's lines whose quoted taxes differ (as sets)
// from their variant's current ones, and answers every line's quoted taxes. A
// variant that no longer exists counts as unchanged.
func changedLines(ctx context.Context, ex orm.Executor, tenant uuid.UUID, lines []QuoteLine) (names []string, quoted map[uuid.UUID][]SaleTax, err error) {
	ids, variants := quoteLineRefs(lines)
	if quoted, err = quoteLinesTaxes(ctx, ex, tenant, ids); err != nil {
		return nil, nil, err
	}
	live, err := orm.MustRepo[warehouse.ProductVariant](ex).FindAll(ctx, orm.Cond("id = ANY($1) AND tenant_id = $2", variants, tenant))
	if err != nil {
		return nil, nil, err
	}
	productOf := make(map[uuid.UUID]uuid.UUID, len(live))
	for _, v := range live {
		productOf[v.ID] = v.ProductID
	}
	current, err := variantsTaxes(ctx, ex, tenant, productOf)
	if err != nil {
		return nil, nil, err
	}
	for _, l := range lines {
		if _, ok := productOf[l.VariantID]; ok && !sameTaxes(current[l.VariantID], quoted[l.ID]) {
			names = append(names, l.VariantName)
		}
	}
	return names, quoted, nil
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
