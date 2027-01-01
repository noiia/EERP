import type { FrontModule } from "@eerp/core-front";
import { invoiceReport } from "../reports/invoice_report";

// Accounting frontend — DESCRIPTORS ONLY. Minimal for now: the module
// ships only its printable invoice report; wave 4 extends this FrontModule
// with the account_move / account_move_line views. Only this file is listed
// in module.json's static_files.views — ../reports/invoice_report.ts is a
// plain ES import, not separately discovered.

const accounting: FrontModule = {
  name: "accounting",
  routes: [],
  reports: [invoiceReport],
};

export default accounting;
