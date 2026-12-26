export const ROLES = ["Admin", "Accountant", "SiteSupervisor"] as const;
export type Role = (typeof ROLES)[number];

export const PAYMENT_METHODS = ["CashVault", "Bank", "CreditOnAccount", "Mixed"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const WALLETS = ["Vault", "Bank"] as const;
export type Wallet = (typeof WALLETS)[number];

export const DIRECTIONS = ["Inflow", "Outflow"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const LEDGER_SIDES = ["Debit", "Credit"] as const;
export type LedgerSide = (typeof LEDGER_SIDES)[number];

export const ATTENDANCE = ["Full", "Half", "Absent"] as const;
export type Attendance = (typeof ATTENDANCE)[number];

export const ATTENDANCE_FACTOR: Record<Attendance, string> = {
  Full: "1.0",
  Half: "0.5",
  Absent: "0.0",
};

export const CHAMBER_STATUSES = [
  "Available",
  "Loading",
  "InProgress",
  "Cooling",
  "Unloading",
  "Maintenance",
] as const;
export type ChamberStatus = (typeof CHAMBER_STATUSES)[number];

export const BATCH_STATUSES = ["Loading", "InProgress", "Cooling", "Unloading", "Closed"] as const;
export type BatchStatus = (typeof BATCH_STATUSES)[number];

export const BATCH_FLOW: BatchStatus[] = [
  "Loading",
  "InProgress",
  "Cooling",
  "Unloading",
  "Closed",
];

export const PARTY_TYPES = ["Supplier", "Customer", "Worker", "Vault", "Bank"] as const;
export type PartyType = (typeof PARTY_TYPES)[number];

export const CUSTOMER_TYPES = ["Local", "Export"] as const;
export type CustomerType = (typeof CUSTOMER_TYPES)[number];

export const ADJUST_REASONS = ["Shrinkage", "Damage", "Recount"] as const;
export type AdjustReason = (typeof ADJUST_REASONS)[number];

export const SHIP_KINDS = ["Inland", "Customs", "Ocean", "Certificates"] as const;
export type ShipKind = (typeof SHIP_KINDS)[number];

export const CONTAINER_STATUSES = ["Preparing", "Shipped", "Void"] as const;
export type ContainerStatus = (typeof CONTAINER_STATUSES)[number];

export const CONTAINER_FILE_TYPES = [
  "CommercialInvoice",
  "PackingList",
  "ShippingRequest",
  "BillOfLading",
  "Other",
] as const;
export type ContainerFileType = (typeof CONTAINER_FILE_TYPES)[number];

export const CONTAINER_COST_KINDS = [
  "Labor",
  "THC",
  "Permit",
  "LocalShipping",
  "Broker",
  "Other",
] as const;
export type ContainerCostKind = (typeof CONTAINER_COST_KINDS)[number];

export const AGE_INPUT_UNITS = ["NOW", "DAYS", "WEEKS", "MONTHS"] as const;
export type AgeInputUnit = (typeof AGE_INPUT_UNITS)[number];

export const ACCOUNTS = {
  CashVault: "1100",
  Bank: "1110",
  AR: "1200",
  WoodInventory: "1300",
  WIP: "1350",
  CharcoalInventory: "1400",
  AP: "2100",
  WagesPayable: "2200",
  EquityOpen: "3900",
  SalesRevenue: "4000",
  SalesCOGS: "4100",
  LaborPeriod: "5100",
  FactoryExpenses: "5200",
  ShippingExport: "5300",
  BankSecond: "1120",
  ShopCash: "1130",
  RebatesReceivable: "1210",
  PackingMaterials: "1410",
  FixedAssets: "1500",
  AccumulatedDepreciation: "1590",
  IncomeTaxPayable: "2300",
  OwnerCapital: "3000",
  OwnerDrawings: "3100",
  WoodVariance: "4150",
  OverheadVariance: "4160",
  FxRealised: "4200",
  FxUnrealised: "4210",
  ExportRebates: "4300",
  BankFees: "5400",
  DepreciationFactory: "5500",
  DepreciationTrading: "5510",
  AdminExpenses: "5600",
  ManagerSalaries: "5610",
  IncomeTax: "5900",
} as const;

export const EXPORT_EXPENSE_CODES = [
  "ExportInland",
  "ExportCustoms",
  "ExportOcean",
  "ExportCertificates",
] as const;

export function walletAccount(wallet: Wallet): string {
  return wallet === "Vault" ? ACCOUNTS.CashVault : ACCOUNTS.Bank;
}

export function paymentWallet(method: PaymentMethod): Wallet | null {
  if (method === "CashVault") return "Vault";
  if (method === "Bank") return "Bank";
  return null;
}
