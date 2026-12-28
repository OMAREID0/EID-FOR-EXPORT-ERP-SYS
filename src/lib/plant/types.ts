export const ROLES = ["Admin", "Accountant", "SiteSupervisor"] as const;
export type Role = (typeof ROLES)[number];

/** Methods that move money now, each from one cash box or bank. */
export const CASH_METHODS = ["CashVault", "Bank", "Bank2", "Shop"] as const;
export type CashMethod = (typeof CASH_METHODS)[number];

export const PAYMENT_METHODS = [...CASH_METHODS, "CreditOnAccount", "Mixed"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const WALLETS = ["Vault", "Bank", "Bank2", "Shop"] as const;
export type Wallet = (typeof WALLETS)[number];

export const DIRECTIONS = ["Inflow", "Outflow"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const LEDGER_SIDES = ["Debit", "Credit"] as const;
export type LedgerSide = (typeof LEDGER_SIDES)[number];

export const ATTENDANCE = ["Full", "Half", "Absent"] as const;
export type Attendance = (typeof ATTENDANCE)[number];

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

export const PARTY_TYPES = ["Supplier", "Customer", "Worker", ...WALLETS] as const;
export type PartyType = (typeof PARTY_TYPES)[number];

export const CUSTOMER_TYPES = ["Local", "Export"] as const;
export type CustomerType = (typeof CUSTOMER_TYPES)[number];

export const ADJUST_REASONS = ["Shrinkage", "Damage", "Recount"] as const;
export type AdjustReason = (typeof ADJUST_REASONS)[number];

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

/** What is left of the raw charcoal after sorting. Held in kilograms, as bags of 1 kg. */
export const SORTED_GRADES = ["natural", "dars", "sinn", "turaab"] as const;
export type SortedGrade = (typeof SORTED_GRADES)[number];
export const KILO_BAG = "1.000";

export function isSortedGrade(code: string): code is SortedGrade {
  return (SORTED_GRADES as readonly string[]).includes(code);
}

/** Dust never goes in a container. The others go in only when their own line says so. */
export const EXPORT_GRADES: readonly SortedGrade[] = ["natural", "dars", "sinn"];

export const SALE_CHANNELS = ["Shop", "Local", "Export"] as const;
export type SaleChannel = (typeof SALE_CHANNELS)[number];
export const SALE_COST_KINDS = ["Transport", "Loading", "Commission", "Other"] as const;
export type SaleCostKind = (typeof SALE_COST_KINDS)[number];

/** Freight and Insurance are paid by the factory when the terms are CIF. */
export const CONTAINER_COST_KINDS = [
  "LocalShipping",
  "Broker",
  "THC",
  "Permit",
  "Labor",
  "Freight",
  "Insurance",
  "Other",
] as const;
export type ContainerCostKind = (typeof CONTAINER_COST_KINDS)[number];

export const CURRENCIES = ["USD", "EUR", "EGP"] as const;
export type Currency = (typeof CURRENCIES)[number];
export const INCOTERMS = ["FOB", "CIF"] as const;

export const AGE_INPUT_UNITS = ["NOW", "DAYS", "WEEKS", "MONTHS"] as const;
export type AgeInputUnit = (typeof AGE_INPUT_UNITS)[number];

export const ACCOUNTS = {
  CashVault: "1100",
  Bank: "1110",
  AR: "1200",
  WoodInventory: "1300",
  WIP: "1350",
  CharcoalInventory: "1400",
  /** What containers cost until their invoice. */
  ContainersNotInvoiced: "1420",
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
  SellingCosts: "5710",
  StockCount: "5700",
  CashCount: "5720",
  IncomeTax: "5900",
} as const;

const WALLET_ACCOUNT: Record<Wallet, string> = {
  Vault: ACCOUNTS.CashVault,
  Bank: ACCOUNTS.Bank,
  Bank2: ACCOUNTS.BankSecond,
  Shop: ACCOUNTS.ShopCash,
};

export const WALLET_NAMES: Record<Wallet, string> = {
  Vault: "The vault",
  Bank: "The bank",
  Bank2: "The second bank",
  Shop: "The shop cash box",
};

/** An unknown wallet is refused. Falling back to one would put money in the wrong box. */
export function walletAccount(wallet: Wallet): string {
  const account = WALLET_ACCOUNT[wallet];
  if (!account) throw new Error(`Unknown wallet ${String(wallet)}`);
  return account;
}

export function isWallet(value: string): value is Wallet {
  return (WALLETS as readonly string[]).includes(value);
}

export function isCashMethod(method: string): method is CashMethod {
  return (CASH_METHODS as readonly string[]).includes(method);
}

export function paymentWallet(method: PaymentMethod): Wallet | null {
  if (!isCashMethod(method)) return null;
  return method === "CashVault" ? "Vault" : method;
}
