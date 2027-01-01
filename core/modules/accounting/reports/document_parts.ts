import {
  reportAddressBlock,
  reportPartyAddressFields,
  type ReportNode,
  type ReportSectionNode,
} from "@eerp/core-front";

// The components accounting.invoice shares with itself. The report extends
// the engine's defaultReport ('core.default'): the letterhead header
// (company logo + address) and footer come from there, so it prints no
// issuer block or logo of its own — only what the move itself says. Ported
// from sale's document_parts.ts, retargeted from customer_* / subtotal /
// tax_amount / total onto the account_move partner_* snapshot and its
// amount_untaxed / amount_tax / amount_total rollups.

/** The move's date and number, top right under the letterhead. */
export const documentMeta: ReportSectionNode = {
  kind: "section",
  className: "eerp-report-doc-meta",
  children: [
    { kind: "field", name: "issue_date", format: "date" },
    { kind: "field", name: "number" },
  ],
};

/** Who the move is for — the labeled address block over the partner snapshot. */
export const partnerBlock: ReportSectionNode = reportAddressBlock("Partner:", [
  ...reportPartyAddressFields("partner", false),
  { kind: "field", name: "partner_email" },
]);

/** One "Label: value" line (payment terms, due date, reference…). */
export function labeledLine(
  label: string,
  field: string,
  format?: "date",
): ReportSectionNode {
  return {
    kind: "section",
    className: "eerp-report-payment",
    children: [
      { kind: "text", text: label, className: "eerp-report-label" },
      { kind: "field", name: field, format },
    ],
  };
}

/** One right-aligned "label / amount" row in the totals recap block. */
function totalsRow(label: string, field: string, grand = false): ReportNode {
  return {
    kind: "section",
    className: grand
      ? "eerp-report-totals-row eerp-report-totals-row--grand"
      : "eerp-report-totals-row",
    children: [
      { kind: "text", text: label },
      { kind: "field", name: field, format: "monetary" },
    ],
  };
}

/** The excl. tax / tax / incl. tax recap under the lines. */
export const totalsSection: ReportSectionNode = {
  kind: "section",
  className: "eerp-report-totals",
  children: [
    totalsRow("Subtotal (excl. tax)", "amount_untaxed"),
    totalsRow("Tax", "amount_tax"),
    totalsRow("Total (incl. tax)", "amount_total", true),
  ],
};

/** The legal notice, last on the page. */
export const legalNotice: ReportSectionNode = {
  kind: "section",
  className: "eerp-report-footer",
  children: [{ kind: "field", name: "legal_notice" }],
};
