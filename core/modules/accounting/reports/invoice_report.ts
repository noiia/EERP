import {
  DEFAULT_REPORT_NAME,
  type ReportDescriptor,
  type ReportSectionNode,
} from "@eerp/core-front";
import {
  documentMeta,
  labeledLine,
  legalNotice,
  partnerBlock,
  totalsSection,
} from "./document_parts";

/** One big document title, printed only for its move_type — the same
 *  one of the four a move can be (out_invoice / out_refund / in_invoice /
 *  in_refund), the way sale.invoice printed its subject as the title. */
function titleFor(moveType: string, title: string): ReportSectionNode {
  return {
    kind: "section",
    className: "eerp-report-title",
    display: { field: "move_type", op: "eq", value: moveType },
    children: [{ kind: "text", text: title, className: "eerp-report-title" }],
  };
}

// accounting.invoice — the move's printable PDF (Print > Invoice, and the
// attachment Send emails), a standard letterhead document: the letterhead
// header (company logo + address) and footer from the default report it
// extends, then date + number, the Partner block, a title by move_type, a
// subject line, a bordered item table, a right-aligned excl. tax / tax /
// incl. tax recap and the small print. className hooks come from
// apps/shell/app/print/report/report.css. Ported from sale's invoice
// report, retargeted onto account_move / account_move_line.
export const invoiceReport: ReportDescriptor = {
  name: "accounting.invoice",
  extends: DEFAULT_REPORT_NAME,
  entity: "account_move",
  permissions: ["account_move:account_move:read"],
  layout: [
    documentMeta,
    partnerBlock,
    titleFor("out_invoice", "Invoice"),
    titleFor("out_refund", "Credit note"),
    titleFor("in_invoice", "Bill"),
    titleFor("in_refund", "Refund"),
    { kind: "field", name: "subject" },
    {
      kind: "section",
      className: "eerp-report-payment",
      children: [
        { kind: "text", text: "Reference:", className: "eerp-report-label" },
        // eerp-report-reference-badge (report.css): a light pill around the
        // partner's PO/reference number.
        {
          kind: "field",
          name: "reference",
          className: "eerp-report-reference-badge",
        },
      ],
    },
    {
      kind: "table",
      source: "lines",
      className: "eerp-report-table",
      relation: { entity: "account_move_line", inverseField: "move_id" },
      columns: [
        { name: "name", label: "Product" },
        { name: "quantity", label: "Quantity" },
        { name: "unit_price", label: "Unit price", format: "monetary" },
        { name: "subtotal", label: "Excl. tax", format: "monetary" },
        { name: "total", label: "Total", format: "monetary" },
      ],
    },
    totalsSection,
    labeledLine("Payment method:", "payment_method"),
    labeledLine("Payment terms:", "payment_terms"),
    labeledLine("Due date:", "due_date", "date"),
    legalNotice,
  ],
};
