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

/**
 * A document that was corrected or cancelled shows twice: on its own date, and again on the day
 * it was taken back, with the opposite sign.
 */
const twice = (doc: string) =>
  `cross join lateral (values (${doc}.doc_date, 1, ''), (${doc}.reversed_on, -1, ' taken back')) t(day, sign, note)`;

const SUPPLIER_LINES = `
  select party_id, name, id, doc_date::text as doc_date, kind, bags, amount::text as amount from (
    select o.party_id, s.name, o.id, o.doc_date, 'Opening' as kind,
           0::numeric as bags,
           case when o.direction = 'Credit' then o.amount else -o.amount end as amount
      from opening_balances o
      join suppliers s on s.id = o.party_id
     where o.party_type = 'Supplier'
    union all
    select d.supplier_id, s.name, d.id, t.day, 'Delivery' || t.note, 0, t.sign * d.total_amount
      from wood_deliveries d join suppliers s on s.id = d.supplier_id ${twice("d")}
    union all
    select d.supplier_id, s.name, d.id, t.day, 'Unloading' || t.note, 0, t.sign * d.unloading_cost
      from wood_deliveries d join suppliers s on s.id = d.supplier_id ${twice("d")}
     where d.unloading_method = 'CreditOnAccount'
    union all
    select cp.supplier_id, s.name, cp.id, t.day, 'Bag purchase' || t.note, t.sign * cp.bags, t.sign * cp.total_amount
      from charcoal_purchases cp join suppliers s on s.id = cp.supplier_id ${twice("cp")}
    union all
    select cp.supplier_id, s.name, c.id, c.doc_date, 'Bag purchase cost', 0, c.amount
      from purchase_costs c
      join charcoal_purchases cp on cp.id = c.purchase_id
      join suppliers s on s.id = cp.supplier_id
     where c.payment_method = 'CreditOnAccount'
    union all
    select p.supplier_id, s.name, p.id, t.day, 'Empty bags' || t.note, t.sign * p.quantity, t.sign * p.total_amount
      from packing_purchases p join suppliers s on s.id = p.supplier_id ${twice("p")}
    union all
    select e.supplier_id, s.name, e.id, t.day, 'Expense' || t.note, 0, t.sign * e.amount
      from expenses_ledger e join suppliers s on s.id = e.supplier_id ${twice("e")}
     where e.payment_method = 'CreditOnAccount'
    union all
    select d.supplier_id, s.name, d.id, t.day, 'Direct cost' || t.note, 0, t.sign * d.amount
      from batch_direct_costs d join suppliers s on s.id = d.supplier_id ${twice("d")}
     where d.payment_method = 'CreditOnAccount' and d.source_type = 'Direct'
    union all
    select c.supplier_id, s.name, c.id, t.day, 'Sale ' || c.kind || t.note, 0, t.sign * c.amount
      from sale_costs c
      join suppliers s on s.id = c.supplier_id
      join sales_transactions st on st.id = c.sale_id
      cross join lateral (values (c.doc_date, 1, ''), (st.reversed_on, -1, ' taken back')) t(day, sign, note)
     where c.payment_method = 'CreditOnAccount'
    union all
    select c.supplier_id, s.name, c.id, t.day, 'Container ' || c.kind || t.note, 0, t.sign * c.amount
      from export_container_costs c join suppliers s on s.id = c.supplier_id ${twice("c")}
     where c.payment_method = 'CreditOnAccount'
    union all
    select p.supplier_id, s.name, p.id, t.day, 'Payment' || t.note, 0, -t.sign * p.amount
      from supplier_payments p join suppliers s on s.id = p.supplier_id ${twice("p")}
  ) x
  where ($1::int is null or party_id = $1) and doc_date is not null and amount <> 0
  order by doc_date, kind, id
`;

const CUSTOMER_LINES = `
  select party_id, name, id, doc_date::text as doc_date, kind, bags, amount::text as amount from (
    select o.party_id, c.name, o.id, o.doc_date, 'Opening' as kind,
           0::numeric as bags,
           case when o.direction = 'Debit' then o.amount else -o.amount end as amount
      from opening_balances o
      join customers c on c.id = o.party_id
     where o.party_type = 'Customer'
    union all
    select s.customer_id, c.name, s.id, t.day, 'Sale' || t.note, t.sign * s.quantity_bags, t.sign * s.revenue
      from sales_transactions s join customers c on c.id = s.customer_id ${twice("s")}
    union all
    select s.customer_id, c.name, p.id, t.day, 'Sale receipt' || t.note, 0, -t.sign * p.amount
      from sale_payments p
      join sales_transactions s on s.id = p.sale_id
      join customers c on c.id = s.customer_id ${twice("p")}
    union all
    select e.customer_id, c.name, e.id, coalesce(e.invoice_date, e.doc_date), 'Export', 0, e.revenue_egp
      from export_shipments e join customers c on c.id = e.customer_id
    union all
    select e.customer_id, c.name, p.id, p.doc_date, 'Export receipt', 0, -p.amount
      from export_payments p
      join export_shipments e on e.id = p.shipment_id
      join customers c on c.id = e.customer_id
    union all
    select p.customer_id, c.name, p.id, t.day, 'Receipt' || t.note, 0, -t.sign * p.amount
      from customer_payments p join customers c on c.id = p.customer_id ${twice("p")}
  ) x
  where ($1::int is null or party_id = $1) and doc_date is not null and amount <> 0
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
