// Report descriptors — the metadata a module contributes to generate a PDF
// report (docs/adr/ADR-010, docs/roadmaps/pdf-reports.md). Mirrors
// ViewDescriptor's "descriptors only" contract: a module declares WHAT a
// report shows; ReportRenderer (this package) and the print route
// (apps/shell/app/print/report/[name]/[id]/page.tsx) derive HOW it prints.
// Unlike ViewDescriptor, a report has no separate `fields` registry — a
// field LEAF's `name` is looked up directly on the fetched record — so there
// is no widget/type matrix here, only structural validation.

import type { Condition } from './descriptor'

export interface ReportSectionNode {
  kind: 'section'
  /** Tailwind/MUI class applied to the rendered wrapper — the report's
   * styling hook, since ReportRenderer renders plain DOM, not MUI components. */
  className?: string
  children: ReportNode[]
  /**
   * Same `Condition` DSL as `FieldDescriptor.states` (descriptor.ts),
   * evaluated by ReportRenderer against the fetched record — omitted always
   * renders. Hides the whole section, e.g. a locale/party-specific block
   * that would otherwise print as an empty wrapper (borders/padding still
   * apply to an empty div) when its fields have nothing to show.
   */
  display?: Condition
}

export interface ReportFieldNode {
  kind: 'field'
  /** Property name on the fetched record. */
  name: string
  className?: string
  /**
   * Built-in value formatter; omitted renders the raw value coerced to a
   * string. 'monetary' is 'number' plus the printing company's own currency
   * code as a suffix (ReportRenderer reads it off the fetched record's own
   * `currency` field — see the print route's own doc comment on where that
   * comes from) — the report-side counterpart to `widget: 'monetary'`
   * already established for form fields (core-front/CLAUDE.md's Field
   * widgets row).
   */
  format?: 'number' | 'monetary' | 'date' | 'datetime'
  /**
   * Multi-company: when the record's own `name` value is empty, the print
   * route substitutes this field from the caller's active company profile
   * instead (e.g. sale.invoice's issuer_name falling back to the active
   * company's own name) — see report-chrome.ts's sibling resolution and
   * reportCompanyFallbackFields() below. Absent means no fallback; the
   * record's own value (however empty) always renders as-is.
   */
  companyFallback?:
    | 'name'
    | 'address_number'
    | 'address_complement'
    | 'address_street'
    | 'address_zip_code'
    | 'address_city'
    | 'address_state'
    | 'address_country'
    | 'phone'
    | 'email'

  /**
   * Same `Condition` DSL as `ReportSectionNode.display` — evaluated against
   * the fetched record (companyFallback is applied to that record BEFORE
   * ReportRenderer runs, so a condition here already sees the resolved
   * value). Omitted always renders. Hides a field that would otherwise
   * print as a blank line, e.g. an address complement most records leave
   * empty — `{ field: 'issuer_address_complement', op: 'set' }`.
   */
  display?: Condition
}

/**
 * A literal caption — a label, a legal notice, anything that isn't looked up
 * on the record. `ReportFieldNode` never carries a label of its own (crm.
 * statement's whole layout is label-less, styled sections of raw values),
 * so a document that needs "Total HT" printed next to its amount needs a
 * node for the words themselves. `text` is source-language content the
 * module author writes directly in the descriptor (same "TS is data" rule
 * as everything else here) — it does not currently flow through the
 * translation catalogs the way `FieldDescriptor.label` does.
 */
export interface ReportTextNode {
  kind: 'text'
  text: string
  className?: string
}

/**
 * An image sourced from the record — the one field type ReportFieldNode
 * can't render as a plain string. `source` names a property on the fetched
 * record the same way `ReportFieldNode.name` does; the print route
 * resolves it before ReportRenderer ever sees it (see
 * apps/shell/app/print/report/[name]/[id]/page.tsx's picture-anchor
 * resolution) — by the time this node renders, the value is either a
 * ready-to-use `data:`/`http(s):` URL string or absent. Absent renders
 * nothing: a company that never uploaded a logo prints a document with no
 * broken-image icon, not an error.
 */
export interface ReportImageNode {
  kind: 'image'
  source: string
  className?: string
  alt?: string
}

export interface ReportTableColumn {
  /** Property name on each row object. */
  name: string
  label: string
  /** 'number' rounds; 'monetary' rounds to the record's `currency_decimals` (no currency code per cell). */
  format?: 'number' | 'monetary'
  /**
   * Same `Condition` DSL as `ReportSectionNode.display`, evaluated against
   * the fetched RECORD (not the row): the whole column — header and cells —
   * prints only while it holds. Omitted always prints. E.g. a workspace
   * setting the print route's record carries as a computed key
   * (propertymanagement's `display_taxes`).
   */
  display?: Condition
}

export interface ReportTableNode {
  kind: 'table'
  /**
   * Name the print route assigns the resolved rows to on the fetched
   * record — same "property on the record" contract `ReportFieldNode.name`
   * and `ReportImageNode.source` use, just written to rather than read
   * from when `relation` is set (below).
   */
  source: string
  columns: ReportTableColumn[]
  className?: string
  /**
   * When the rows are NOT an embedded array field but their own child
   * table (e.g. sale.SaleLine, one row per invoice line), the print route
   * fetches `entity` filtered by `inverseField = <record id>` and assigns
   * the result onto `record[source]` before ReportRenderer ever sees it —
   * same "resolve into the record object first" posture the picture/
   * company-fallback resolution already uses (reportImageSources/
   * reportCompanyFallbackFields), and the same `{entity, inverseField}`
   * shape `RelationField` uses for a one2many `ViewDescriptor` field.
   * Omitted (the original, still-supported shape): `source` is read
   * directly off the record as-is, e.g. crm.statement's embedded array.
   */
  relation?: { entity: string; inverseField: string }
}

export interface ReportPageBreakNode {
  kind: 'pageBreak'
}

/**
 * Where a child report's own layout goes inside its parent's (report
 * inheritance, `ReportDescriptor.extends`). A parent without one gets its
 * children's layout appended after its own nodes. Resolved away by
 * resolveReports — a slot left in a printed layout renders nothing.
 */
export interface ReportSlotNode {
  kind: 'slot'
}

export type ReportNode =
  | ReportSectionNode
  | ReportFieldNode
  | ReportTableNode
  | ReportPageBreakNode
  | ReportTextNode
  | ReportImageNode
  | ReportSlotNode

/**
 * The print route's letterhead around a report's layout: `header` = the
 * company logo and the configured letterhead address (Settings -> Global
 * settings -> Reports, or the report's page format), `footer` = the
 * configured footer text, pinned to the page bottom. Off unless a report
 * (or a report it inherits from) turns it on — `defaultReport` does.
 */
export interface ReportChrome {
  header?: boolean
  footer?: boolean
}

export interface ReportDescriptor {
  /** Also the print route's :name param (e.g. 'crm.statement'). */
  name: string
  /**
   * Inherit from another report, by name: its `chrome` (overridable key by
   * key), its `pageFormat` (unless this one sets its own) and its layout,
   * with this report's layout put in the parent's `slot` (or appended). Every
   * report in this codebase extends `defaultReport` ('core.default', the
   * letterhead header + footer) and adds its own components; one that
   * mustn't print the letterhead just doesn't extend it. Resolved by
   * resolveReports (ModuleRegistry.buildReportRegistry) — an unknown parent
   * or a cycle is an error naming the chain.
   */
  extends?: string
  /** A base to inherit from, never printed itself (the print route 404s). */
  abstract?: boolean
  /** See ReportChrome. Merged over the parent's. */
  chrome?: ReportChrome
  /** Data source entity — the same entity names ViewDescriptor.entity uses. */
  entity: string
  layout: ReportNode[]
  /** Permissions required to generate — enforced by Go (Phase 3's dedicated
   * report route), mirrored here so the descriptor documents its own gate. */
  permissions: string[]
  /**
   * Names a report_page_format row (Settings -> Global settings -> Reports)
   * this report opts into for page size/padding/colors/footer/address —
   * absent means the print route uses the built-in defaults and the global
   * reports.layout footer/address only (see report-chrome.ts's
   * resolveReportChrome). Descriptor-opt-in only; there is no export-time
   * picker.
   */
  pageFormat?: string
}

/**
 * Every `image` node's `source` field name in a report's layout, recursing
 * into sections. The print route's own need (apps/shell/app/print/report/
 * [name]/[id]/page.tsx): it's the one place that knows both the fetched
 * record and a usable auth token, so it — not ReportRenderer, which stays a
 * pure, synchronous, record-only view — is where a picture-flag field gets
 * resolved to a `data:` URL before rendering.
 */
export function reportImageSources(descriptor: ReportDescriptor): string[] {
  const sources: string[] = []
  const visit = (node: ReportNode): void => {
    if (node.kind === 'image') sources.push(node.source)
    else if (node.kind === 'section') for (const child of node.children) visit(child)
  }
  for (const node of descriptor.layout) visit(node)
  return sources
}

/**
 * Every `field` node's (record field name, company field name) pair that
 * opted into a company fallback, recursing into sections — mirrors
 * reportImageSources' shape exactly. The print route is the one place that
 * knows both the fetched record and the caller's active company, so it (not
 * ReportRenderer) applies the fallback before rendering.
 */
export function reportCompanyFallbackFields(
  descriptor: ReportDescriptor,
): { recordField: string; companyField: string }[] {
  const fields: { recordField: string; companyField: string }[] = []
  const visit = (node: ReportNode): void => {
    if (node.kind === 'field' && node.companyFallback) {
      fields.push({ recordField: node.name, companyField: node.companyFallback })
    } else if (node.kind === 'section') {
      for (const child of node.children) visit(child)
    }
  }
  for (const node of descriptor.layout) visit(node)
  return fields
}

/**
 * Every `table` node's (source, entity, inverseField) triple that opted
 * into relation resolution, recursing into sections — mirrors
 * reportImageSources'/reportCompanyFallbackFields' shape exactly. The print
 * route is the one place that knows both the fetched record's id and a
 * usable auth token, so it (not ReportRenderer) fetches the child rows and
 * assigns them onto the record before rendering.
 */
export function reportTableRelations(
  descriptor: ReportDescriptor,
): { source: string; entity: string; inverseField: string }[] {
  const relations: { source: string; entity: string; inverseField: string }[] = []
  const visit = (node: ReportNode): void => {
    if (node.kind === 'table' && node.relation) {
      relations.push({ source: node.source, entity: node.relation.entity, inverseField: node.relation.inverseField })
    } else if (node.kind === 'section') {
      for (const child of node.children) visit(child)
    }
  }
  for (const node of descriptor.layout) visit(node)
  return relations
}

/**
 * Field names for one "party" address block (company or contact), derived
 * from a record field prefix — e.g. prefix 'issuer' -> 'issuer_name',
 * 'issuer_address_street', etc. Mirrors sale.invoice's own issuer_ / customer_
 * naming convention, just generalized so any report's entity can reuse it
 * under its own prefix.
 */
function partyFieldNames(prefix: string) {
  return {
    name: `${prefix}_name`,
    addressStreet: `${prefix}_address_street`,
    addressComplement: `${prefix}_address_complement`,
    addressZipCode: `${prefix}_address_zip_code`,
    addressCity: `${prefix}_address_city`,
    addressCountry: `${prefix}_address_country`,
  }
}

/**
 * The address block's field lines, in print order: name, street, complement,
 * then (zip code, city) as a row, then country — the shape every "current
 * company data" / "contact data" ask boils down to. The composite address's
 * own `_address_number` sub-column (the form's AddressWidget splits "12 Main
 * Street" into a separate number + street column on blur) is deliberately
 * never printed on its own line here — only `address_street` prints.
 * `companyFallback` opts every field into the active-company fallback.
 */
export function reportPartyAddressFields(prefix: string, companyFallback: boolean): ReportNode[] {
  const fields = partyFieldNames(prefix)
  const fb = <T extends ReportFieldNode['companyFallback']>(suffix: T): T | undefined =>
    companyFallback ? suffix : undefined
  return [
    { kind: 'field', name: fields.name, companyFallback: fb('name') },
    { kind: 'field', name: fields.addressStreet, companyFallback: fb('address_street') },
    {
      kind: 'field',
      name: fields.addressComplement,
      companyFallback: fb('address_complement'),
      display: { field: fields.addressComplement, op: 'set' },
    },
    {
      kind: 'section',
      className: 'eerp-report-subject',
      children: [
        { kind: 'field', name: fields.addressZipCode, companyFallback: fb('address_zip_code') },
        { kind: 'field', name: fields.addressCity, companyFallback: fb('address_city') },
      ],
    },
    { kind: 'field', name: fields.addressCountry, companyFallback: fb('address_country') },
  ]
}

/**
 * The standard report masthead (docs/roadmaps/pdf-reports.md): the printing
 * company's own address top-left (falling back to the printing user's
 * active company profile when the record's own fields are blank — the same
 * `companyFallback` mechanism sale.invoice pioneered by hand), and the
 * record's OTHER party — customer, tenant, whoever the document is addressed
 * to — top-right, from its own fields with no fallback. Reuses
 * `eerp-report-parties`/`eerp-report-issuer`/`eerp-report-client`
 * (report.css), the exact layout sale.invoice already established, so every
 * report gets the same look "by design" instead of hand-rolling this tree
 * per module. `companyPrefix`/`contactPrefix` name each side's record field
 * prefix (e.g. 'issuer' / 'customer') — the entity must actually declare
 * those columns; this only assembles the layout tree, it invents no fields.
 * A report needing extra fields alongside the address block (e.g. phone/
 * email) should compose `reportPartyAddressFields` directly instead — see
 * sale.invoice/sale.quote.
 */
export function reportMastheadSection(opts: { companyPrefix: string; contactPrefix: string }): ReportSectionNode {
  return {
    kind: 'section',
    className: 'eerp-report-parties',
    children: [
      { kind: 'section', className: 'eerp-report-issuer', children: reportPartyAddressFields(opts.companyPrefix, true) },
      { kind: 'section', className: 'eerp-report-client', children: reportPartyAddressFields(opts.contactPrefix, false) },
    ],
  }
}

/**
 * A big, bold document name/title — printed oversized (report.css's
 * `eerp-report-title`) below the masthead, the way a letterhead's document
 * name reads. `field` is a plain record field the module's own form still
 * owns (editable there, like any other field — "I can edit manually later"
 * is just that form field, not a print-time input).
 */
export function reportTitleSection(field: string): ReportFieldNode {
  return { kind: 'field', name: field, className: 'eerp-report-title' }
}

/**
 * Validate a report descriptor at registration: every field-leaf needs a
 * name, every table-leaf needs a source and at least one named column — the
 * same "fail at registration, not at render" discipline
 * validateDescriptorWidgets already applies to ViewDescriptor. Errors name
 * the offending node.
 */
export function validateReportDescriptor(descriptor: ReportDescriptor): void {
  if (descriptor.extends === descriptor.name) throw new Error(`a report cannot extend itself`)
  if (!descriptor.abstract && !descriptor.entity) throw new Error(`a printable report requires an entity`)
  const visit = (node: ReportNode): void => {
    switch (node.kind) {
      case 'slot':
        return
      case 'field':
        if (!node.name) throw new Error(`a "field" node requires a name`)
        return
      case 'table':
        if (!node.source) throw new Error(`a "table" node requires a source`)
        if (node.columns.length === 0) {
          throw new Error(`table "${node.source}" requires at least one column`)
        }
        for (const col of node.columns) {
          if (!col.name) throw new Error(`table "${node.source}" has a column with no name`)
        }
        if (node.relation && (!node.relation.entity || !node.relation.inverseField)) {
          throw new Error(`table "${node.source}" relation requires both entity and inverseField`)
        }
        return
      case 'pageBreak':
        return
      case 'text':
        if (!node.text) throw new Error(`a "text" node requires text`)
        return
      case 'image':
        if (!node.source) throw new Error(`an "image" node requires a source`)
        return
      case 'section':
        for (const child of node.children) visit(child)
        return
    }
  }
  for (const node of descriptor.layout) visit(node)
}

/** The base every report extends: the letterhead header and footer, and a
 * slot for the report's own components. Registered by every ModuleRegistry. */
export const DEFAULT_REPORT_NAME = 'core.default'

export const defaultReport: ReportDescriptor = {
  name: DEFAULT_REPORT_NAME,
  abstract: true,
  entity: '',
  permissions: [],
  chrome: { header: true, footer: true },
  layout: [{ kind: 'slot' }],
}

function fillSlot(layout: ReportNode[], content: ReportNode[]): { layout: ReportNode[]; filled: boolean } {
  let filled = false
  const visit = (nodes: ReportNode[]): ReportNode[] =>
    nodes.flatMap((node): ReportNode[] => {
      if (node.kind === 'slot' && !filled) {
        filled = true
        return content
      }
      if (node.kind === 'section') return [{ ...node, children: visit(node.children) }]
      return [node]
    })
  const out = visit(layout)
  return { layout: filled ? out : [...layout, ...content], filled }
}

/**
 * Flattens report inheritance: every descriptor comes back with its parents'
 * chrome, page format and layout merged in (see ReportDescriptor.extends),
 * `extends` cleared — so the print route and every helper over a layout
 * (reportImageSources, reportTableRelations, …) see one plain descriptor.
 * Throws on an unknown parent or a cycle, naming the chain.
 */
export function resolveReports(descriptors: Iterable<ReportDescriptor>): Map<string, ReportDescriptor> {
  const byName = new Map<string, ReportDescriptor>()
  for (const d of descriptors) byName.set(d.name, d)
  const resolved = new Map<string, ReportDescriptor>()

  const resolve = (name: string, chain: string[]): ReportDescriptor => {
    const done = resolved.get(name)
    if (done) return done
    if (chain.includes(name)) throw new Error(`report inheritance cycle: ${[...chain, name].join(' -> ')}`)
    const own = byName.get(name)
    if (!own) {
      throw new Error(`report "${chain[chain.length - 1]}" extends unknown report "${name}"`)
    }
    let out: ReportDescriptor = { ...own, extends: undefined }
    if (own.extends) {
      const parent = resolve(own.extends, [...chain, name])
      out = {
        ...out,
        chrome: { ...parent.chrome, ...own.chrome },
        pageFormat: own.pageFormat ?? parent.pageFormat,
        layout: fillSlot(parent.layout, own.layout).layout,
      }
    }
    resolved.set(name, out)
    return out
  }

  for (const name of byName.keys()) resolve(name, [])
  return resolved
}

/**
 * A labeled address block — a bold caption ("Customer:", "Property:") then
 * the party's lines, one per row, left-aligned. The rent receipt's own block,
 * shared by every report that prints a party (sale's quote/invoice customer).
 */
export function reportAddressBlock(label: string, lines: ReportNode[], className?: string): ReportSectionNode {
  return {
    kind: 'section',
    className: className ? `eerp-report-address ${className}` : 'eerp-report-address',
    children: [{ kind: 'text', text: label, className: 'eerp-report-label' }, ...lines],
  }
}
