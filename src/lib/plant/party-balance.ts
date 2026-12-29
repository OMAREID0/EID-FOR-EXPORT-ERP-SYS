import { type Cents, formatCents, parseCents } from "./decimal.ts";
import { ACCOUNTS } from "./types.ts";

type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type PartyMove = {
  partyId: number;
  name: string;
  id: number;
  /** The number to show. A corrected invoice keeps the one on the paper the customer holds. */
  number: number;
  docDate: string;
  /** The day the document is about. It is older than docDate when it puts a closed month right. */
  since: string;
  kind: string;
  bags: number;
  amount: string;
  /** The invoice this line belongs to. Empty for money paid on account. */
  invoice: string | null;
  /** The notebook and page it was typed from. */
  notebook: string;
};

type Row = {
  party_id: number;
  name: string;
  id: number;
  number: number;
  doc_date: string;
  since: string;
  kind: string;
  bags: string | number;
  amount: string;
  invoice: string | null;
  notebook: string;
};

function mapRow(r: Row): PartyMove {
  return {
    partyId: Number(r.party_id),
    name: r.name,
    id: Number(r.id),
    number: Number(r.number),
    docDate: String(r.doc_date).slice(0, 10),
    since: String(r.since).slice(0, 10),
    kind: r.kind,
    bags: Number(r.bags),
    amount: formatCents(parseCents(String(r.amount))),
    invoice: r.invoice,
    notebook: r.notebook,
  };
}

/**
 * A document that was corrected or cancelled shows twice: on its own date, and again on the day
 * it was taken back, with the opposite sign.
 */
const twice = (doc: string) =>
  `cross join lateral (values (${doc}.doc_date, 1, ''), (${doc}.reversed_on, -1, ' taken back')) t(day, sign, note)`;

const SUPPLIER_LINES = `
    select o.party_id, s.name, o.id, t.day as doc_date, 'Opening' || t.note as kind,
           0::numeric as bags,
           t.sign * case when o.direction = 'Credit' then o.amount else -o.amount end as amount, o.source_note as notebook
      from opening_balances o
      join suppliers s on s.id = o.party_id ${twice("o")}
     where o.party_type = 'Supplier'
    union all
    select d.supplier_id, s.name, d.id, t.day, 'Delivery' || t.note, 0, t.sign * d.total_amount, d.source_note
      from wood_deliveries d join suppliers s on s.id = d.supplier_id ${twice("d")}
    union all
    select d.supplier_id, s.name, d.id, t.day, 'Unloading' || t.note, 0, t.sign * d.unloading_cost, d.source_note
      from wood_deliveries d join suppliers s on s.id = d.supplier_id ${twice("d")}
     where d.unloading_method = 'CreditOnAccount'
    union all
    select cp.supplier_id, s.name, cp.id, t.day, 'Bag purchase' || t.note, t.sign * cp.bags, t.sign * cp.total_amount, cp.source_note
      from charcoal_purchases cp join suppliers s on s.id = cp.supplier_id ${twice("cp")}
    union all
    select cp.supplier_id, s.name, c.id, t.day, 'Bag purchase cost' || t.note, 0, t.sign * c.amount, c.source_note
      from purchase_costs c
      join charcoal_purchases cp on cp.id = c.purchase_id
      join suppliers s on s.id = cp.supplier_id ${twice("c")}
     where c.payment_method = 'CreditOnAccount'
    union all
    select p.supplier_id, s.name, p.id, t.day, 'Empty bags' || t.note, t.sign * p.quantity, t.sign * p.total_amount, p.source_note
      from packing_purchases p join suppliers s on s.id = p.supplier_id ${twice("p")}
    union all
    select e.supplier_id, s.name, e.id, t.day, 'Expense' || t.note, 0, t.sign * e.amount, e.source_note
      from expenses_ledger e join suppliers s on s.id = e.supplier_id ${twice("e")}
     where e.payment_method = 'CreditOnAccount'
    union all
    select d.supplier_id, s.name, d.id, t.day, 'Direct cost' || t.note, 0, t.sign * d.amount, d.source_note
      from batch_direct_costs d join suppliers s on s.id = d.supplier_id ${twice("d")}
     where d.payment_method = 'CreditOnAccount' and d.source_type = 'Direct'
    union all
    select c.supplier_id, s.name, c.id, t.day, 'Sale ' || c.kind || t.note, 0, t.sign * c.amount, c.source_note
      from sale_costs c
      join suppliers s on s.id = c.supplier_id
      join sales_transactions st on st.id = c.sale_id
      cross join lateral (values (c.doc_date, 1, ''), (st.reversed_on, -1, ' taken back')) t(day, sign, note)
     where c.payment_method = 'CreditOnAccount'
    union all
    select c.supplier_id, s.name, c.id, t.day, 'Container ' || c.kind || t.note, 0, t.sign * c.amount, c.source_note
      from export_container_costs c join suppliers s on s.id = c.supplier_id ${twice("c")}
     where c.payment_method = 'CreditOnAccount'
    union all
    select a.supplier_id, s.name, a.id, t.day, 'Asset' || t.note, 0, t.sign * a.value, a.source_note
      from fixed_assets a join suppliers s on s.id = a.supplier_id ${twice("a")}
     where a.payment_method = 'CreditOnAccount'
    union all
    select p.supplier_id, s.name, p.id, t.day, 'Payment' || t.note, 0, -t.sign * p.amount, p.source_note
      from supplier_payments p join suppliers s on s.id = p.supplier_id ${twice("p")}
`;

const CUSTOMER_LINES = `
    select o.party_id, c.name, o.id, t.day as doc_date, 'Opening' || t.note as kind,
           0::numeric as bags,
           t.sign * case when o.direction = 'Debit' then o.amount else -o.amount end as amount, null::text as invoice, o.source_note as notebook
      from opening_balances o
      join customers c on c.id = o.party_id ${twice("o")}
     where o.party_type = 'Customer'
    union all
    select s.customer_id, c.name, s.id, t.day, 'Sale' || t.note, t.sign * s.quantity_bags, t.sign * s.revenue, 'Sale ' || s.id, s.source_note
      from sales_transactions s join customers c on c.id = s.customer_id ${twice("s")}
    union all
    select s.customer_id, c.name, p.id, t.day, 'Sale receipt' || t.note, 0, -t.sign * p.amount, 'Sale ' || s.id, p.source_note
      from sale_payments p
      join sales_transactions s on s.id = p.sale_id
      join customers c on c.id = s.customer_id ${twice("p")}
    union all
    select e.customer_id, c.name, i.id, t.day, 'Export' || t.note, 0, t.sign * i.revenue_egp, 'Container ' || e.id, i.source_note
      from export_invoices i
      join export_shipments e on e.id = i.shipment_id
      join customers c on c.id = e.customer_id ${twice("i")}
    union all
    select e.customer_id, c.name, p.id, t.day, 'Export receipt' || t.note, 0, -t.sign * p.cash_egp, 'Container ' || e.id, p.source_note
      from export_payments p
      join export_shipments e on e.id = p.shipment_id
      join customers c on c.id = e.customer_id ${twice("p")}
    union all
    -- The invoice is held at the rate of its own day. The bank paid at another one. When either is
    -- corrected the difference is taken back and worked out again, so it comes from the ledger.
    select e.customer_id, c.name, p.id, je.doc_date,
           'Exchange difference' || case when je.reversal_of_id is null then '' else ' taken back' end, 0, l.debit - l.credit,
           'Container ' || e.id, ''
      from journal_entries fx
      join journal_entries je on je.id = fx.id or je.reversal_of_id = fx.id
      join journal_lines l on l.entry_id = je.id and l.account_code = '${ACCOUNTS.AR}'
      join export_payments p on p.id = fx.source_id
      join export_shipments e on e.id = p.shipment_id
      join customers c on c.id = e.customer_id
     where fx.source_type = 'ExportFx'
    union all
    select p.customer_id, c.name, p.id, t.day, 'Receipt' || t.note, 0, -t.sign * p.amount, null, p.source_note
      from customer_payments p join customers c on c.id = p.customer_id ${twice("p")}
`;

const LIVE = "($1::int is null or party_id = $1) and doc_date is not null and amount <> 0";

/** Every line of one supplier, or of all of them, in the order of the days. */
export async function supplierMoves(q: Q, supplierId?: number): Promise<PartyMove[]> {
  const rows = await q<Row>(
    `select party_id, name, id, id as number, doc_date::text as doc_date, doc_date::text as since, kind, bags, amount::text as amount,
            null as invoice, notebook
       from (${SUPPLIER_LINES}) x where ${LIVE} order by doc_date, kind, id`,
    [supplierId ?? null],
  );
  return rows.map(mapRow);
}

export async function customerMoves(q: Q, customerId?: number): Promise<PartyMove[]> {
  const rows = await q<Row>(
    `select party_id, name, id, doc_date::text as doc_date, kind, bags, amount::text as amount, invoice, notebook,
            case when $1::int is null then id when kind in ('Sale', 'Sale taken back') then plant_paper_number('Sale', id)
                 when kind in ('Export', 'Export taken back') then plant_paper_number('ExportInvoice', id) else id end as number,
            case kind when 'Sale' then plant_day_of('Sale', id, doc_date) when 'Export' then plant_day_of('ExportInvoice', id, doc_date)
                 else doc_date end::text as since
       from (${CUSTOMER_LINES}) x where ${LIVE} order by doc_date, kind, id`,
    [customerId ?? null],
  );
  return rows.map(mapRow);
}

/** Money paid on an invoice is taken off that invoice. Money paid on account goes to the oldest one. */
export function ageDebts(moves: PartyMove[], day: string, today = day) {
  const people = new Map<number, { name: string; invoices: Map<string, { date: string; left: Cents }>; spare: Cents }>();
  for (const m of moves) {
    if (m.docDate > day) continue;
    const person = people.get(m.partyId) ?? { name: m.name, invoices: new Map(), spare: 0n };
    people.set(m.partyId, person);
    const amount = parseCents(m.amount);
    const key = m.invoice ?? (m.kind === "Opening" && amount > 0n ? "Opening" : null);
    if (!key) {
      person.spare -= amount;
      continue;
    }
    const held = person.invoices.get(key);
    // An advance can come before its invoice. The debt is as old as the invoice.
    const isInvoice = m.kind === "Sale" || m.kind === "Export" || key === "Opening";
    person.invoices.set(key, {
      date: isInvoice ? m.since : (held?.date ?? m.since),
      left: (held?.left ?? 0n) + amount,
    });
  }
  const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
  return [...people.values()].map((person) => {
    const buckets: [Cents, Cents, Cents, Cents] = [0n, 0n, 0n, 0n];
    let spare = person.spare;
    const open = [...person.invoices.values()].sort((a, b) => a.date.localeCompare(b.date));
    for (const invoice of open) if (invoice.left < 0n) spare -= invoice.left;
    for (const invoice of open) {
      if (invoice.left <= 0n) continue;
      const covered = spare > invoice.left ? invoice.left : spare > 0n ? spare : 0n;
      spare -= covered;
      const age = dayNumber(today < day ? today : day) - dayNumber(invoice.date);
      buckets[age <= 30 ? 0 : age <= 60 ? 1 : age <= 90 ? 2 : 3]! += invoice.left - covered;
    }
    return { name: person.name, buckets, advance: spare };
  });
}

/** The sum of the same lines, for one or for all. The database adds them up, so it stays fast with years of sales. */
async function balancesOf(q: Q, lines: string, partyId?: number): Promise<Map<number, Cents>> {
  const rows = await q<{ party_id: number; balance: string }>(
    `select party_id, sum(amount)::numeric(18,2)::text as balance from (${lines}) x where ${LIVE} group by party_id`,
    [partyId ?? null],
  );
  return new Map(rows.map((r) => [Number(r.party_id), parseCents(r.balance)]));
}

export async function supplierBalanceCents(q: Q, supplierId: number): Promise<Cents> {
  return (await balancesOf(q, SUPPLIER_LINES, supplierId)).get(supplierId) ?? 0n;
}

export async function customerBalanceCents(q: Q, customerId: number): Promise<Cents> {
  return (await balancesOf(q, CUSTOMER_LINES, customerId)).get(customerId) ?? 0n;
}

/** He is an export customer by his kind, or because he bought a container once. */
export const BUYS_CONTAINERS = `(c.customer_type = 'Export' or exists (select 1 from export_shipments e where e.customer_id = c.id and e.status <> 'Void'))`;

/**
 * What an export customer owes apart from his containers, what he owed on the first day and paid on
 * his account since, and the exchange profit on that so far. The money of a container is typed on it, so the dollars and the
 * exchange rate stay right. Null for a customer who never had one.
 */
export async function owedBesideContainers(q: Q, customerId: number): Promise<{ owed: Cents; firstDay: Cents; received: Cents; exchange: Cents } | null> {
  const [row] = await q<{ exports: boolean; owed: string; first: string; received: string; exchange: string }>(
    `select exists (select 1 from customers c where c.id = $1::int and ${BUYS_CONTAINERS}) as exports,
            coalesce(sum(amount), 0)::numeric(18,2)::text as owed,
            coalesce(sum(amount) filter (where kind like 'Opening%'), 0)::numeric(18,2)::text as first,
            coalesce(-sum(amount) filter (where kind like 'Receipt%'), 0)::numeric(18,2)::text as received,
            (select coalesce(sum(p.exchange), 0) from customer_payments p where p.customer_id = $1::int and p.reversed_on is null)::text as exchange
       from (${CUSTOMER_LINES}) x where ${LIVE} and coalesce(invoice, '') not like 'Container %'`,
    [customerId],
  );
  if (!row?.exports) return null;
  return { owed: parseCents(row.owed), firstDay: parseCents(row.first), received: parseCents(row.received), exchange: parseCents(row.exchange) };
}

/** What all suppliers are owed, and what all customers owe. */
export async function partyTotals(q: Q): Promise<{ suppliers: Cents; customers: Cents }> {
  const sum = (by: Map<number, Cents>) => [...by.values()].reduce((total, v) => total + v, 0n);
  return { suppliers: sum(await balancesOf(q, SUPPLIER_LINES)), customers: sum(await balancesOf(q, CUSTOMER_LINES)) };
}

export async function supplierBalances(q: Q): Promise<{ id: number; name: string; balance: string }[]> {
  const people = await q<{ id: number; name: string }>(
    `select id, name from suppliers order by name`,
  );
  const by = await balancesOf(q, SUPPLIER_LINES);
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
  const by = await balancesOf(q, CUSTOMER_LINES);
  return people.map((p) => ({
    id: Number(p.id),
    name: p.name,
    customer_type: p.customer_type,
    phone: p.phone ?? "",
    balance: formatCents(by.get(Number(p.id)) ?? 0n),
  }));
}
