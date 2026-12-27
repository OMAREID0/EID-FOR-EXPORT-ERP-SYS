/**
 * SQL for what a cash row is about: the supplier, customer, worker or container of its document,
 * and what was typed on it with its notebook and page. Join it after `treasury_ledger r`.
 * a.about is { en, ar }, or empty.
 */
const NAMED = [
  ["SupplierPayment", "supplier_payments d join suppliers p on p.id = d.supplier_id", "p.name", "case when d.notes in ('Bag purchase', 'Empty bags') then '' else d.notes end"],
  ["WoodDelivery", "wood_deliveries d join suppliers p on p.id = d.supplier_id", "p.name", "''"],
  ["CharcoalPurchase", "charcoal_purchases d join suppliers p on p.id = d.supplier_id", "p.name", "''"],
  ["PurchaseCost", "purchase_costs d join charcoal_purchases c on c.id = d.purchase_id join suppliers p on p.id = c.supplier_id", "p.name", "d.description"],
  ["CustomerPayment", "customer_payments d join customers p on p.id = d.customer_id", "p.name", "d.notes"],
  ["Sale", "sales_transactions d join customers p on p.id = d.customer_id", "p.name", "''"],
  ["SalePayment", "sale_payments d join sales_transactions s on s.id = d.sale_id join customers p on p.id = s.customer_id", "p.name", "d.notes"],
  ["SaleCost", "sale_costs d join sales_transactions s on s.id = d.sale_id join customers p on p.id = s.customer_id", "p.name", "''"],
  ["ExportPayment", "export_payments d join export_shipments e on e.id = d.shipment_id join customers p on p.id = e.customer_id", "p.name", "d.notes"],
  ["ContainerCost", "export_container_costs d join export_shipments e on e.id = d.shipment_id", "coalesce(nullif(e.container_number, ''), '#' || e.id)", "d.notes"],
  ["Payroll", "payroll_payouts d join workers p on p.id = d.worker_id", "p.name", "''"],
  ["BatchDirectCost", "batch_direct_costs d", "'#' || d.batch_id", "d.description"],
  ["Asset", "fixed_assets d", "d.name", "''"],
  ["AssetOut", "fixed_assets d", "d.name", "''"],
  ["Rebate", "export_rebates d", "''", "d.notes"],
  ["Transfer", "cash_transfers d", "''", "d.notes"],
] as const;

const branch = (kind: string, from: string, en: string, ar: string, typed: string) =>
  `select ${en} as en, ${ar} as ar, concat_ws(' · ', nullif(${typed}, ''), nullif(d.source_note, '')) as typed
     from ${from} where k.kind = '${kind}' and d.id = r.source_id`;

const ownerWord = (tax: string, took: string, putIn: string) =>
  `case d.direction when 'Tax' then '${tax}' when 'Took' then '${took}' else '${putIn}' end`;

export const CASH_ABOUT = `cross join lateral (select regexp_replace(r.source_type, 'Revers(al|e)$', '') as kind) k
  left join lateral (
    select json_build_object('en', concat_ws(' · ', nullif(x.en, ''), nullif(x.typed, '')),
                             'ar', concat_ws(' · ', nullif(x.ar, ''), nullif(x.typed, ''))) as about
      from (
        ${NAMED.map(([kind, from, name, typed]) => branch(kind, from, name, name, typed)).join("\n        union all ")}
        union all ${branch("OwnerMove", "owner_moves d", ownerWord("Income tax", "Took", "Put in"), ownerWord("ضريبة الدخل", "سحب", "إيداع"), "d.notes")}
        union all ${branch("Expense", "expenses_ledger d join expense_categories c on c.id = d.category_id", "c.name_en", "c.name_ar", "d.description")}
      ) x limit 1) a on true`;
