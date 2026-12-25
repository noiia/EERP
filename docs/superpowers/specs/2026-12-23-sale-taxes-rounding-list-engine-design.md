# Sale taxes, rounding and list-engine batch — design

Date: 2026-12-23. One branch off `dev`, built and tested locally, one PR at the end.

## 1. Taxes inherited from variants (sale, quotes, POS)

- `product_variant.tax_rate` is replaced by a many2many `variant_tax` → `sale_tax`
  ("Extra taxes" on the variant form). A variant's taxes = its product's taxes + its extra taxes.
- Existing `product_variant.tax_rate` values become links to a percentage tax of that rate
  (created "VAT n%" if missing), like `migrateProductTaxRates`.
- `quote_line` gets real tax links (`quote_line_tax`), so fixed taxes now apply to quotes.
- `sale_line.tax_rate` and `quote_line.tax_rate` are dropped. Existing lines are relinked to the
  **current** taxes of their product + variant (option a: totals may change).
- Recompute after migration: **draft quotes only**. Sent/accepted quotes keep their totals and get a
  **Recalculate** button. Invoices are never touched.
- POS: the bootstrap catalog ships each variant's taxes instead of `tax_rate`; Go/TS
  `pricing_fixture.json` updated together.
- `eerp-upgrade`: a step converts the variant/line rates to links and drops the columns.

## 2. On-change engine (`registerOnChange`)

- The July mechanism (`registerOnChange` / `registerFieldFunction`, commit `e7905de3`) becomes
  **async** so a handler can call the server.
- Sale line and quote line create wizards: changing the variant reloads every other field (unit
  price incl. price list, unit, taxes, price list, total preview), overwriting manual edits.
  The `unit_price` and `price_list_id` fields stay read-only. Same behavior on the quote line wizard.
- Every place in the ERP that duplicates sibling-field logic is migrated to on-change directly.

## 3. Save feedback

- Every engine widget that persists without Save (picture, signature, attachment, many2many tags
  via a junction, inline list edit, kanban drag…) goes through `trackSave`, so the
  "Saving… / Saved." banner fires on every form, the product form included.

## 4. Generic bulk editor

- Rows ticked in any list → "Edit" wizard on **any editable field**.
- Two modes: one value for all, or one row per selected record.
- Numbers get manual entry + `+`/`−` (step 1); in "one value" mode the step **shifts every
  record's value, keeping their gaps**. Other types only have "one value for all".
- Saves with one PUT per record through the generic API (permissions, validation and MCP
  unchanged). Not atomic: the wizard lists the rows that failed.

## 5. Rounding (display), per currency

- Settings → Format: decimals per currency (ISO code → digits), default = the currency's
  ISO 4217 minor units (EUR 2, JPY 0). POS is out of scope.
- **Exact values are stored**; rounding is computed at display (list, form, PDF). A document
  total = rounding of the exact sum. Tax amounts follow the currency's decimals too.
- Hover on a computed price or tax amount (lists and forms): the exact value and the
  calculation (base × rate, rank by rank). PDFs print the rounded value only.
- Stripe/payment charges the **rounded** total. Input is limited to the active company's
  currency decimals. Changing the setting affects new writes only.

## 6. Default sale graphs

- `RegisterGraphPreset` for `quote` and `invoice` (offered by "Add default graphs", not
  pre-seeded): revenue per month (`created_at`), split by status, top customers,
  excl./incl. tax totals, document count, average basket.
- The graph tile filter is extended with "not equal" and "one of", so revenue defaults to
  excluding draft and cancelled.

## 7. List engine: server-side sort, default order, remembered state

- A column-header sort goes to the server (`order=`) over **every** matching row, for every list
  view (engine behavior, inherited by future lists). Many2one columns sort by the related label.
- Quote/invoice lists default to number descending, then `created_at` descending.
- Sort/filters live in the URL: leaving and coming back resets them; going back (browser
  Back or the breadcrumb) restores them.

## 8. Quote → invoice

- Accept copies the quote line's tax links onto the invoice lines.
- When the product's current taxes differ from the quote's, a warning appears both in the
  accept confirmation (non-blocking) and as a `log` chatter message on the invoice.

## 9. Home menu search: aliases and every enabled language

- Each module/page/setting gets a translatable keywords msgid in the `.po` files.
- The search matches labels and keywords in the user's **enabled** languages plus English.

## 10. PDF download on Print

- The form's Print action also downloads the PDF, for every report. Filename: the record's
  number (`INV-2026-0001.pdf`), else `<report name>-<record label>.pdf`.
