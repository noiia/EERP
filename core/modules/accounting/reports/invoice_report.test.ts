import { describe, expect, it } from "vitest";
import {
  DEFAULT_REPORT_NAME,
  reportTableRelations,
  validateReportDescriptor,
} from "@eerp/core-front";
import accounting from "../views/accounting_views";
import { invoiceReport } from "./invoice_report";

describe("accounting.invoice report", () => {
  it("is the accounting FrontModule’s only report, over account_move", () => {
    expect(accounting.name).toBe("accounting");
    expect(accounting.reports).toHaveLength(1);
    expect(accounting.reports?.[0]).toBe(invoiceReport);
    expect(invoiceReport.name).toBe("accounting.invoice");
    expect(invoiceReport.entity).toBe("account_move");
    expect(invoiceReport.extends).toBe(DEFAULT_REPORT_NAME);
    expect(invoiceReport.permissions).toEqual([
      "account_move:account_move:read",
    ]);
    expect(() => validateReportDescriptor(invoiceReport)).not.toThrow();
  });

  it("prints a title by move_type: Invoice, Credit note, Bill, Refund", () => {
    const titles = invoiceReport.layout.flatMap((node) =>
      node.kind === "section" && node.className === "eerp-report-title"
        ? [
            {
              display: node.display,
              text: (node.children[0] as { text?: string }).text,
            },
          ]
        : [],
    );
    expect(titles).toEqual([
      {
        display: { field: "move_type", op: "eq", value: "out_invoice" },
        text: "Invoice",
      },
      {
        display: { field: "move_type", op: "eq", value: "out_refund" },
        text: "Credit note",
      },
      {
        display: { field: "move_type", op: "eq", value: "in_invoice" },
        text: "Bill",
      },
      {
        display: { field: "move_type", op: "eq", value: "in_refund" },
        text: "Refund",
      },
    ]);
  });

  it("prints the partner block from partner_* and the move totals", () => {
    const json = JSON.stringify(invoiceReport.layout);
    expect(json).toContain('"partner_name"');
    expect(json).toContain('"partner_address_street"');
    expect(json).toContain('"partner_email"');
    expect(json).toContain('"amount_untaxed"');
    expect(json).toContain('"amount_tax"');
    expect(json).toContain('"amount_total"');
    expect(json).toContain('"issue_date"');
    expect(json).toContain('"number"');
    expect(json).not.toContain("customer_");
    expect(json).not.toContain("variant_name");
  });

  it("lists account_move_line rows by move_id, with the line name", () => {
    expect(reportTableRelations(invoiceReport)).toEqual([
      { source: "lines", entity: "account_move_line", inverseField: "move_id" },
    ]);
    const table = invoiceReport.layout.find((n) => n.kind === "table");
    expect(
      table?.kind === "table" ? table.columns.map((c) => c.name) : [],
    ).toEqual(["name", "quantity", "unit_price", "subtotal", "total"]);
  });
});
