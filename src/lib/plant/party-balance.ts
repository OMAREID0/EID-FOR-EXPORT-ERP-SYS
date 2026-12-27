import { type Cents, formatCents, parseCents } from "./decimal.ts";

type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type PartyMove = {
  partyId: number;
  name: string;
  id: number;
  docDate: string;
  kind: string;
  bags: number;
  amount: string;
};

type Row = {
  party_id: number;
  name: string;
  id: number;
  doc_date: string;
  kind: string;
  bags: string | number;
  amount: string;
};

function mapRow(r: Row): PartyMove {
  return {
    partyId: Number(r.party_id),
    name: r.name,
    id: Number(r.id),
    docDate: String(r.doc_date).slice(0, 10),
    kind: r.kind,
    bags: Number(r.bags),
    amount: formatCents(parseCents(String(r.amount))),
  };
}

function sumMoves(lines: PartyMove[]): Cents {
  return lines.reduce((s, l) => s + parseCents(l.amount), 0n);
}

const SUPPLIER_LINES = `
  select party_id, name, id, doc_date, kind, bags, amount from (
    select o.party_id, s.name, o.id, o.doc_date::text as doc_date, 'Opening' as kind,
           0::numeric as bags,
           (case when o.direction = 'Credit' then o.amount else -o.amount end)::text as amount
      from opening_balances o
      join suppliers s on s.id = o.party_id
     where o.party_type = 'Supplier' and o.amount <> 0
    union all
    select d.supplier_id, s.name, d.id, d.doc_date::text, 'Delivery', 0::numeric, d.total_amount::text
      from wood_deliveries d join suppliers s on s.id = d.supplier_id
     where d.total_amount <> 0
    union all
    select d.supplier_id, s.name, d.id, d.doc_date::text, 'Unloading', 0::numeric, d.unloading_cost::text
      from wood_deliveries d join suppliers s on s.id = d.supplier_id
     where d.unloading_method = 'CreditOnAccount' and d.unloading_cost <> 0
    union all
    select cp.supplier_id, s.name, cp.id, cp.doc_date::text, 'Bag purchase', cp.bags::numeric, cp.total_amount::text
      from charcoal_purchases cp join suppliers s on s.id = cp.supplier_id
     where cp.total_amount <> 0
    union all
    select e.supplier_id, s.name, e.id, e.doc_date::text, 'Expense', 0::numeric, e.amount::text
      from expenses_ledger e join suppliers s on s.id = e.supplier_id
     where e.payment_method = 'CreditOnAccount' and e.amount <> 0
    union all
    select d.supplier_id, s.name, d.id, d.doc_date::text, 'Direct cost', 0::numeric, d.amount::text
      from batch_direct_costs d join suppliers s on s.id = d.supplier_id
     where d.payment_method = 'CreditOnAccount' and d.source_type = 'Direct' and d.amount <> 0
    union all
    select c.supplier_id, s.name, c.id, c.doc_date::text, 'Container ' || c.kind, 0::numeric, c.amount::text
      from export_container_costs c join suppliers s on s.id = c.supplier_id
     where c.payment_method = 'CreditOnAccount' and c.amount <> 0
    union all
    select p.supplier_id, s.name, p.id, p.doc_date::text, 'Payment', 0::numeric, (-p.amount)::text
      from supplier_payments p join suppliers s on s.id = p.supplier_id
  ) x
  where ($1::int is null or party_id = $1)
  order by doc_date, kind, id
`;

const CUSTOMER_LINES = `
  select party_id, name, id, doc_date, kind, bags, amount from (
    select o.party_id, c.name, o.id, o.doc_date::text as doc_date, 'Opening' as kind,
           0::numeric as bags,
           (case when o.direction = 'Debit' then o.amount else -o.amount end)::text as amount
      from opening_balances o
      join customers c on c.id = o.party_id
     where o.party_type = 'Customer' and o.amount <> 0
    union all
    select s.customer_id, c.name, s.id, s.doc_date::text, 'Sale', s.quantity_bags::numeric, s.revenue::text
      from sales_transactions s join customers c on c.id = s.customer_id
     where s.revenue <> 0
    union all
    select s.customer_id, c.name, p.id, p.doc_date::text, 'Sale receipt', 0::numeric, (-p.amount)::text
      from sale_payments p
      join sales_transactions s on s.id = p.sale_id
      join customers c on c.id = s.customer_id
    union all
    select e.customer_id, c.name, e.id, coalesce(e.invoice_date, e.doc_date)::text, 'Export',
           0::numeric, e.revenue_egp::text
      from export_shipments e join customers c on c.id = e.customer_id
     where e.revenue_egp <> 0
    union all
    select e.customer_id, c.name, p.id, p.doc_date::text, 'Export receipt', 0::numeric, (-p.amount)::text
      from export_payments p
      join export_shipments e on e.id = p.shipment_id
      join customers c on c.id = e.customer_id
    union all
    select p.customer_id, c.name, p.id, p.doc_date::text, 'Receipt', 0::numeric, (-p.amount)::text
      from customer_payments p join customers c on c.id = p.customer_id
  ) x
  where ($1::int is null or party_id = $1)
  order by doc_date, kind, id
`;

export async function supplierMoves(q: Q, supplierId?: number): Promise<PartyMove[]> {
  const rows = await q<Row>(SUPPLIER_LINES, [supplierId ?? null]);
  return rows.map(mapRow);
}

export async function customerMoves(q: Q, customerId?: number): Promise<PartyMove[]> {
  const rows = await q<Row>(CUSTOMER_LINES, [customerId ?? null]);
  return rows.map(mapRow);
}

export async function supplierBalanceCents(q: Q, supplierId: number): Promise<Cents> {
  return sumMoves(await supplierMoves(q, supplierId));
}

export async function customerBalanceCents(q: Q, customerId: number): Promise<Cents> {
  return sumMoves(await customerMoves(q, customerId));
}

export async function supplierBalances(q: Q): Promise<{ id: number; name: string; balance: string }[]> {
  const people = await q<{ id: number; name: string }>(
    `select id, name from suppliers order by name`,
  );
  const lines = await supplierMoves(q);
  const by = new Map<number, Cents>();
  for (const l of lines) by.set(l.partyId, (by.get(l.partyId) ?? 0n) + parseCents(l.amount));
  return people.map((p) => ({
    id: Number(p.id),
    name: p.name,
    balance: formatCents(by.get(Number(p.id)) ?? 0n),
  }));
}

export async function customerBalances(
  q: Q,
): Promise<{ id: number; name: string; customer_type: string; phone: string; balance: string }[]> {
  const people = await q<{ id: number; name: string; customer_type: string; phone: string }>(
    `select id, name, customer_type, phone from customers order by name`,
  );
  const lines = await customerMoves(q);
  const by = new Map<number, Cents>();
  for (const l of lines) by.set(l.partyId, (by.get(l.partyId) ?? 0n) + parseCents(l.amount));
  return people.map((p) => ({
    id: Number(p.id),
    name: p.name,
    customer_type: p.customer_type,
    phone: p.phone ?? "",
    balance: formatCents(by.get(Number(p.id)) ?? 0n),
  }));
}

function csvCell(v: string): string {
  if (/[",\n]/.test(v)) return `"${v.replaceAll('"', '""')}"`;
  return v;
}

export function ledgerCsv(lines: PartyMove[]): string {
  const body = lines.map(
    (l) => `${csvCell(l.name)},${l.docDate},${csvCell(l.kind)},${l.amount}`,
  );
  return ["Name,Date,Memo,Amount", ...body].join("\n");
}

export function supplierLedgerCsv(lines: PartyMove[]): string {
  return ledgerCsv(lines);
}

export function customerLedgerCsv(lines: PartyMove[]): string {
  return ledgerCsv(lines);
}
