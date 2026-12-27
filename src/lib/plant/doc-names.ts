/** What each kind of document is called on statements, in the treasury and in reports. */
export type Name = { en: string; ar: string };

const NAMES: Record<string, Name> = {
  Opening: { en: "Opening balance", ar: "رصيد افتتاحي" },
  // Money, by the document that moved it.
  Transfer: { en: "Moved between boxes", ar: "نقل بين الخزن والبنوك" },
  BankFee: { en: "Bank fee", ar: "عمولة البنك" },
  OwnerMove: { en: "Owner's money", ar: "أموال المالك" },
  TaxPaid: { en: "Income tax paid", ar: "ضريبة دخل مدفوعة" },
  WoodDelivery: { en: "Truck unloading", ar: "تنزيل سيارة خشب" },
  SupplierPayment: { en: "Paid to a supplier", ar: "دفعة لمورد" },
  PurchaseCost: { en: "Later cost of bought charcoal", ar: "تكلفة لاحقة على فحم مشترى" },
  BatchDirectCost: { en: "Cost of a kiln run", ar: "مصروف تشغيلة" },
  Expense: { en: "Expense", ar: "مصروف" },
  Payroll: { en: "Wages paid", ar: "صرف أجور" },
  SaleCost: { en: "Selling cost", ar: "مصروف بيع" },
  SalePayment: { en: "Paid on an invoice", ar: "تحصيل فاتورة بيع" },
  Sale: { en: "Sale", ar: "بيع" },
  CustomerPayment: { en: "Paid on account", ar: "تحصيل على الحساب" },
  ExportPayment: { en: "Export payment", ar: "تحصيل تصدير" },
  Rebate: { en: "Export rebate", ar: "مساندة تصديرية" },
  ContainerCost: { en: "Cost of a container", ar: "مصروف حاوية" },
  Asset: { en: "Asset bought", ar: "شراء أصل" },
  AssetOut: { en: "Asset sold", ar: "بيع أصل" },
  CharcoalPurchase: { en: "Charcoal bought", ar: "شراء فحم" },
  // Lines of a supplier's or a customer's statement.
  Delivery: { en: "Wood delivery", ar: "توريد خشب" },
  Unloading: { en: "Truck unloading", ar: "تنزيل سيارة خشب" },
  "Bag purchase": { en: "Charcoal bought", ar: "شراء فحم" },
  "Bag purchase cost": { en: "Later cost of bought charcoal", ar: "تكلفة لاحقة على فحم مشترى" },
  "Empty bags": { en: "Empty bags", ar: "أكياس فارغة" },
  "Direct cost": { en: "Cost of a kiln run", ar: "مصروف تشغيلة" },
  Payment: { en: "Payment", ar: "دفعة" },
  "Sale receipt": { en: "Paid on an invoice", ar: "تحصيل فاتورة" },
  Export: { en: "Export invoice", ar: "فاتورة تصدير" },
  "Export receipt": { en: "Export payment", ar: "تحصيل تصدير" },
  "Exchange difference": { en: "Exchange difference", ar: "فرق عملة" },
  Receipt: { en: "Paid on account", ar: "تحصيل على الحساب" },
};

/** The same names cover "Sale Transport", "Container Broker", and lines that were taken back. */
export function docName(kind: string): Name {
  const back = / taken back$|Revers(al|e)$/.test(kind);
  const base = kind.replace(/ taken back$|Revers(al|e)$/, "");
  const name =
    NAMES[base] ??
    (base.startsWith("Sale ") ? NAMES.SaleCost : base.startsWith("Container ") ? NAMES.ContainerCost : null) ?? { en: base, ar: base };
  return back ? { en: `${name.en}, taken back`, ar: `${name.ar}، ملغي` } : name;
}
