/** The reports on the Reports screen, in the order they are shown. */
import type { DictKey } from "./i18n.ts";

export const REPORT_IDS = [
  "profit", "spending", "balanceSheet", "cashFlow",
  "suppliers", "supplierStatement", "woodPrices",
  "woodOnHand", "kilnRuns", "yields", "kilns",
  "paySheet", "laborByWork",
  "stock", "sortingRatios",
  "salesByInvoice", "salesByCustomer", "salesByGrade", "salesByChannel", "customers", "customerStatement",
  "containers", "rebates",
  "assets", "cashBook",
] as const;
export type ReportId = (typeof REPORT_IDS)[number];

export type ReportInfo = {
  id: ReportId;
  area: DictKey;
  name: DictKey;
  /** Asks for one supplier, one customer, or one cash box. */
  pick?: "supplier" | "customer" | "wallet";
  /** Shows what is there now, so it takes no dates. */
  now?: true;
  /** Shows the balance on the last day, so only that date matters. */
  onDay?: true;
};

export const REPORTS: ReportInfo[] = [
  { id: "profit", area: "areaMoney", name: "repProfit" },
  { id: "spending", area: "areaMoney", name: "repSpending" },
  { id: "balanceSheet", area: "areaMoney", name: "repBalanceSheet", onDay: true },
  { id: "cashFlow", area: "areaMoney", name: "repCashFlow" },
  { id: "suppliers", area: "areaBuying", name: "repSuppliers" },
  { id: "supplierStatement", area: "areaBuying", name: "repSupplierStatement", pick: "supplier" },
  { id: "woodPrices", area: "areaBuying", name: "repWoodPrices" },
  { id: "woodOnHand", area: "areaKilns", name: "repWoodOnHand", now: true },
  { id: "kilnRuns", area: "areaKilns", name: "repKilnRuns" },
  { id: "yields", area: "areaKilns", name: "repYields" },
  { id: "kilns", area: "areaKilns", name: "repKilns" },
  { id: "paySheet", area: "areaLabor", name: "repPaySheet" },
  { id: "laborByWork", area: "areaLabor", name: "repLaborByWork" },
  { id: "stock", area: "areaStore", name: "repStock", now: true },
  { id: "sortingRatios", area: "areaStore", name: "repSortingRatios" },
  { id: "salesByInvoice", area: "areaSales", name: "repSalesByInvoice" },
  { id: "salesByCustomer", area: "areaSales", name: "repSalesByCustomer" },
  { id: "salesByGrade", area: "areaSales", name: "repSalesByGrade" },
  { id: "salesByChannel", area: "areaSales", name: "repSalesByChannel" },
  { id: "customers", area: "areaSales", name: "repCustomers", onDay: true },
  { id: "customerStatement", area: "areaSales", name: "repCustomerStatement", pick: "customer" },
  { id: "containers", area: "areaExport", name: "repContainers" },
  { id: "rebates", area: "areaExport", name: "repRebates" },
  { id: "assets", area: "areaCash", name: "repAssets", onDay: true },
  { id: "cashBook", area: "areaCash", name: "repCashBook", pick: "wallet" },
];
