/**
 * The first day of the books: the money, debts, wood, kilns in progress, charcoal, empty bags and
 * assets the factory had already. They are typed on one page and posted in one piece, like a day.
 * Everything stands against account 3900, so none of it is a profit or a loss.
 */
import { postAsset } from "./assets.ts";
import { type Job, Line, fromTheTop, postAndCheck } from "./day-lines.ts";
import {
  type DayBody,
  type DayPage,
  type DayProblem,
  type DayRow,
  type DaySection,
  type DayWarning,
  OPENING_SECTIONS,
  typedRows,
} from "./day-rows.ts";
import {
  type Cents,
  bagsToTons,
  costPerBag6,
  formatCents,
  formatKg,
  formatRate6,
  formatScaled,
  formatTons,
  parseBags3,
  parseCents,
  parseKg,
  parsePrice,
  parseTons,
  timesPrice,
  tonsTimesPrice,
} from "./decimal.ts";
import { assertDocumentDate, daysBefore } from "./dates.ts";
import { PlantError } from "./errors.ts";
import { restartNumbers } from "./backup-tables.ts";
import { clearMovements } from "./seed.ts";
import { signedLine } from "./late-cost.ts";
import { assertPeriodOpen } from "./periods.ts";
import { addOpeningBags } from "./posting-packing.ts";
import {
  type Q,
  audit,
  correctOpening,
  correctOpeningItem,
  lastWoodCount,
  OF_THE_FIRST_DAY,
  one,
  openingControlAccount,
  postJournal,
  postOpening,
  recostFirstCharcoal,
  recostFirstWood,
  repriceLikeFirstDay,
  reverseEntries,
  savePackingItem,
  setBatchStatus,
  shareLineWages,
  storeWasCounted,
} from "./posting.ts";
import { balanceSides } from "./report-queries.ts";
import { ACCOUNTS, type BatchStatus, BATCH_FLOW, isSortedGrade, KILO_BAG, type PartyType, type Wallet } from "./types.ts";
import { kgInputToKg, kgInputToTons, kgPriceToPerTon } from "./units.ts";
import { type AgeInputUnit, normalizeCutAge } from "./wood-age.ts";

type By = { docDate: string; createdBy: string };
type ItemKind = "Wood" | "Kiln" | "Charcoal" | "Bags";

/* ─────────────── one thing he had ─────────────── */

/** Writes down what he had, and its entry. Returns the number of the document. */
async function postItem(
  q: Q,
  by: By,
  item: { kind: ItemKind; refId: number; quantity: string; value: Cents; account: string },
): Promise<number> {
  const row = await one<{ id: number }>(
    q,
    `insert into opening_items (doc_date, kind, ref_id, quantity, value, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
    [by.docDate, item.kind, item.refId, item.quantity, formatCents(item.value), by.createdBy],
  );
  if (item.value !== 0n) {
    await postJournal(q, {
      ...by,
      sourceType: "OpeningStock",
      sourceId: row.id,
      memo: `Had on the first day: ${item.kind}`,
      lines: [signedLine(item.account, item.value), signedLine(ACCOUNTS.EquityOpen, -item.value)],
    });
  }
  return row.id;
}

/** Why wood that a count found gets another price: it costs like the wood of the first day. */
const FORGOTTEN = "Wood of the first day was added";

type WoodArgs = { woodTypeId: number; tons: string; pricePerTon: string; ageUnit: AgeInputUnit; ageValue: number };

/** A pile without a truck. Wood that is in a kiln already gets its own pile, with nothing left on it. */
async function woodLot(q: Q, came: string, wood: WoodArgs, inKiln: boolean) {
  const weight = parseTons(wood.tons);
  if (weight <= 0n) throw new PlantError("INVALID_QTY", "Weight must be greater than zero.");
  const price = parseCents(wood.pricePerTon);
  if (price < 0n) throw new PlantError("INVALID_AMOUNT", "Price cannot be negative.");
  const value = tonsTimesPrice(weight, price);
  const age = normalizeCutAge({ receiptDate: came, unit: wood.ageUnit, value: wood.ageValue });
  const lot = await one<{ id: number }>(
    q,
    `insert into wood_lots
      (wood_type_id, unit_cost, tons_original, tons_remaining, doc_date, age_input_unit, age_input_value, cut_date,
       age_days_at_receipt, age_assumed, stage, ready_on, value_piastres, origin)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Ready',$5,$11,'Opening') returning id`,
    [
      wood.woodTypeId, formatCents(price), formatTons(weight), inKiln ? "0" : formatTons(weight), came, age.unit, age.value, age.cutDate,
      age.ageDaysAtReceipt, inKiln, inKiln ? "0" : value.toString(),
    ],
  );
  return { id: lot.id, weight, price, value };
}

export async function hadWood(q: Q, args: By & WoodArgs) {
  const lot = await woodLot(q, args.docDate, args, false);
  const quantity = formatTons(lot.weight);
  const id = await postItem(q, args, { kind: "Wood", refId: lot.id, quantity, value: lot.value, account: ACCOUNTS.WoodInventory });
  await repriceLikeFirstDay(q, { ...args, reason: FORGOTTEN });
  const count = await lastWoodCount(q, args.woodTypeId);
  return { id, said: count && count.docDate >= args.docDate ? ("countAgain" as const) : undefined };
}

export type KilnArgs = By & {
  chamberId: number;
  woods: { woodTypeId: number; tons: string; pricePerTon: string }[];
  /** How many days before the first day it was loaded. */
  daysAgo: number;
  step: BatchStatus;
  /** Wages, unloading and the like, spent on it before the first day. */
  spent: string;
};

/** A kiln that already holds wood. Its run goes on from here like any other. */
export async function hadKiln(q: Q, args: KilnArgs) {
  const chamber = await one<{ status: string }>(q, `select status from chambers where id = $1`, [args.chamberId]);
  if (chamber.status !== "Available") throw new PlantError("CHAMBER_BUSY", "Chamber is not available.");
  if (new Set(args.woods.map((w) => w.woodTypeId)).size !== args.woods.length) {
    throw new PlantError("VALIDATION", "The same wood is typed twice for this kiln.");
  }
  const spent = parseCents(args.spent);
  if (spent < 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  const started = daysBefore(args.docDate, args.daysAgo);
  const woods = [];
  for (const wood of args.woods) {
    woods.push({ ...wood, lot: await woodLot(q, started, { ...wood, ageUnit: "NOW", ageValue: 0 }, true) });
  }
  const weight = woods.reduce((sum, w) => sum + w.lot.weight, 0n);
  const cost = woods.reduce((sum, w) => sum + w.lot.value, 0n);
  // The run is listed under the species it holds most of.
  const main = woods.reduce((best, w) => (w.lot.weight > best.lot.weight ? w : best));
  const run = await one<{ id: number }>(
    q,
    `insert into production_batches
      (chamber_id, status, wood_type_id, wood_consumed_tons, fifo_wood_cost, total_direct_cost, start_doc_date, created_by)
     values ($1,'Loading',$2,$3,$4,$5,$6,$7) returning id`,
    [args.chamberId, main.woodTypeId, formatTons(weight), formatCents(cost), formatCents(spent), started, args.createdBy],
  );
  for (const { woodTypeId, lot } of woods) {
    await q(`insert into batch_species (batch_id, wood_type_id, tons, wood_cost) values ($1,$2,$3,$4)`, [
      run.id, woodTypeId, formatTons(lot.weight), formatCents(lot.value),
    ]);
    await q(`insert into batch_wood_layers (batch_id, wood_lot_id, take_tons, unit_cost, layer_cost) values ($1,$2,$3,$4,$5)`, [
      run.id, lot.id, formatTons(lot.weight), formatCents(lot.price), formatCents(lot.value),
    ]);
  }
  if (spent > 0n) {
    await q(
      `insert into batch_direct_costs (batch_id, category_id, amount, payment_method, doc_date, source_type, created_by)
       values ($1, (select id from expense_categories where code = 'Other' limit 1), $2, 'Owned', $3, 'Opening', $4)`,
      [run.id, formatCents(spent), args.docDate, args.createdBy],
    );
  }
  await q(`insert into batch_steps (batch_id, status, doc_date, created_by) values ($1,'Loading',$2,$3)`, [run.id, started, args.createdBy]);
  await q(`update chambers set status = 'Loading' where id = $1`, [args.chamberId]);
  for (const status of BATCH_FLOW.slice(1, BATCH_FLOW.indexOf(args.step) + 1)) {
    await setBatchStatus(q, { batchId: run.id, status, docDate: args.docDate, userId: args.createdBy });
  }
  // Wages typed on its line since then are shared with this kiln too.
  await shareLineWages(q, { from: args.docDate, createdBy: args.createdBy });
  const quantity = formatTons(weight);
  const id = await postItem(q, args, { kind: "Kiln", refId: run.id, quantity, value: cost + spent, account: ACCOUNTS.WIP });
  await repriceLikeFirstDay(q, { ...args, reason: FORGOTTEN });
  return { id };
}

export type CharcoalArgs = By & { gradeId: number; bagWeightKg: string; quantity: string; costEach: string };

export async function hadCharcoal(q: Q, args: CharcoalArgs) {
  const bags = parseBags3(args.quantity);
  if (bags <= 0n) throw new PlantError("INVALID_QTY", "Bags must be greater than zero.");
  const quantity = formatScaled(bags, 3);
  const kg = parseKg(args.bagWeightKg);
  const value = timesPrice(Number(quantity), parsePrice(args.costEach));
  const lot = await one<{ id: number }>(
    q,
    `insert into charcoal_lots
      (grade_id, bag_weight_kg, bags_original, bags_remaining, tons_original, tons_remaining, cost_per_bag, closed_doc_date,
       value_piastres, origin, wood_type_id)
     values ($1,$2,$3,$3,$4,$4,$5,$6,$7,'Opening',
       (select w.id from wood_types w join charcoal_grades g on g.code = w.code where g.id = $1)) returning id`,
    [
      args.gradeId, formatKg(kg), quantity, formatTons(bagsToTons(Number(quantity), kg)),
      formatRate6(costPerBag6(value, Number(quantity))), args.docDate, value.toString(),
    ],
  );
  const id = await postItem(q, args, { kind: "Charcoal", refId: lot.id, quantity, value, account: ACCOUNTS.CharcoalInventory });
  return { id, said: (await storeWasCounted(q, args.docDate, args)) ? ("countStoreAgain" as const) : undefined };
}

export async function hadBags(q: Q, args: By & { itemId: number; quantity: number; value: string }) {
  const value = parseCents(args.value);
  if (value < 0n) throw new PlantError("INVALID_AMOUNT", "Amount must be greater than zero.");
  const id = await postItem(q, args, {
    kind: "Bags", refId: args.itemId, quantity: String(args.quantity), value, account: ACCOUNTS.PackingMaterials,
  });
  await addOpeningBags(q, { docDate: args.docDate, documentId: id, itemId: args.itemId, quantity: args.quantity, value });
  return { id, said: (await storeWasCounted(q, args.docDate, args)) ? ("countStoreAgain" as const) : undefined };
}

/* ─────────────── names typed on the page ─────────────── */

const NAMED = { supplier: "suppliers", customer: "customers", worker: "workers", sack: "packing_items" } as const;

/** Letters that are written in more than one way are the same name: أحمد and احمد. */
const plainName = (column: string) => `translate(lower(regexp_replace(trim(${column}), '\\s+', ' ', 'g')), 'أإآةى', 'اااهي')`;

async function named(q: Q, kind: keyof typeof NAMED, name: string): Promise<number | null> {
  const [found] = await q<{ id: number }>(
    `select id from ${NAMED[kind]} where ${plainName("name")} = ${plainName("$1::text")} order by name = $1::text desc, id limit 1`,
    [name],
  );
  return found?.id ?? null;
}

/** The supplier or customer with this name, added when he is new. A worker needs his day rate, so he is added on his own page. */
async function partyNamed(q: Q, kind: "supplier" | "customer" | "worker", name: string): Promise<{ id: number; isNew: boolean }> {
  const known = await named(q, kind, name);
  if (known != null) return { id: known, isNew: false };
  if (kind === "worker") throw new PlantError("NOT_FOUND", `There is no worker named ${name}. Add him with his day rate first.`, 404);
  const made = await one<{ id: number }>(
    q,
    kind === "supplier"
      ? `insert into suppliers (name) values ($1) returning id`
      : `insert into customers (name, customer_type) values ($1, 'Local') returning id`,
    [name],
  );
  return { id: made.id, isNew: true };
}

/* ─────────────── the page ─────────────── */

export type Opening = {
  /** Null until the books are started. */
  startedOn: string | null;
  /** Something may still be added: the month of the first day is open. */
  open: boolean;
  /** The books had other documents before they were started here. */
  oldBooks: boolean;
  /** No month was closed yet, so the books may still be a test. */
  canEmpty: boolean;
};

export async function openingState(q: Q): Promise<Opening> {
  return one<Opening>(
    q,
    `select c.go_live_date::text as "startedOn",
            c.go_live_date is null or not exists
              (select 1 from fiscal_periods p where c.go_live_date between p.start_date and p.end_date and p.status <> 'Open') as open,
            exists (select 1 from journal_entries e where not ${OF_THE_FIRST_DAY}) as "oldBooks",
            not exists (select 1 from fiscal_periods where status = 'HardClosed' and closed_by is distinct from '${BY_THE_FIRST_DAY}') as "canEmpty"
       from company_settings c where c.id = 1`,
  );
}

/** Who closed the months before the first day. The others were closed by him. */
const BY_THE_FIRST_DAY = "first-day";

/**
 * The first day of the books. The months before it are locked, and raw charcoal is no longer cut
 * as dust when it is sold: from here on it is sorted.
 */
async function startBooks(q: Q, by: By, oldBooks: boolean) {
  assertDocumentDate(by.docDate);
  if (oldBooks && !by.docDate.endsWith("-01")) {
    throw new PlantError("INVALID_DATE", "These books have documents already, so they start on the first day of a month.");
  }
  await assertPeriodOpen(q, by.docDate);
  await q(`update company_settings set go_live_date = $1, sift_percent = 0 where id = 1`, [by.docDate]);
  await q(
    `update fiscal_periods set status = 'HardClosed', closed_at_utc = now(), closed_by = $2
      where end_date < date_trunc('month', $1::date) and status <> 'HardClosed'`,
    [by.docDate, BY_THE_FIRST_DAY],
  );
  await audit(q, by.createdBy, "CompanySettings", 1, "Update", null, { goLiveDate: by.docDate });
}

type Lists = { grades: Map<number, string>; bags: Map<number, string> };
type Made = { id: number; isNew?: boolean; said?: DayWarning["what"] };
type Page = { jobs: Job[]; problems: DayProblem[]; body: DayBody };

/** `docs` gets the document each line became, such as "OpeningStock:4". */
function readPage(by: By, body: DayBody, lists: Lists, docs: Map<string, string>): Page {
  const jobs: Job[] = [];
  const problems: DayProblem[] = [];
  const add = (lines: Line[], order: number, kind: OpeningItem["kind"], post: (q: Q) => Promise<Made>) => {
    const [first] = lines;
    if (!lines.every((line) => line.clean)) return;
    const run = async (q: Q) => {
      const made = await post(q);
      for (const line of lines) docs.set(`${line.section}:${line.row.key}`, `${kind}:${made.id}`);
      return [...(made.isNew ? ["newName" as const] : []), ...(made.said ? [made.said] : [])];
    };
    jobs.push({ section: first!.section, key: first!.row.key, order, run });
  };
  const linesOf = (section: DaySection) => typedRows(body, section).map((row) => new Line(section, row, problems));
  const nameOn = (line: Line) => line.pick("name").replace(/\s+/g, " ");
  const seen = new Set<string>();
  /** Two notebooks can know the same man. The books take one sum for him. */
  const once = (who: string) => {
    if (seen.has(who)) throw new PlantError("VALIDATION", "This one is on the page twice. Type one line with the sum of both.");
    seen.add(who);
  };

  for (const line of linesOf("hadCash")) {
    const wallet = line.pick("box") as Wallet;
    const amount = line.number("amount");
    add([line], 10, "Opening", async (q) => {
      once(wallet);
      const args = { ...by, partyType: wallet, partyId: null, accountCode: openingControlAccount(wallet) };
      return { id: await postOpening(q, { ...args, amount: parseCents(amount), direction: "Debit" }) };
    });
  }
  for (const line of linesOf("hadDebts")) {
    const kind = line.pick("what") as "supplier" | "customer" | "worker";
    const name = nameOn(line);
    const direction = line.pick("side") === "owesUs" ? "Debit" : "Credit";
    const amount = line.number("amount");
    add([line], 20, "Opening", async (q) => {
      const party = await partyNamed(q, kind, name);
      once(`${kind} ${party.id}`);
      const partyType = ({ supplier: "Supplier", customer: "Customer", worker: "Worker" } as const)[kind] satisfies PartyType;
      const args = { ...by, partyType, partyId: party.id, accountCode: openingControlAccount(partyType) };
      return { id: await postOpening(q, { ...args, amount: parseCents(amount), direction }), isNew: party.isNew };
    });
  }
  for (const line of linesOf("hadWood")) {
    const ageUnit = (line.text("ageUnit") || "NOW") as AgeInputUnit;
    const [kg, price] = [line.number("kg"), line.number("price")];
    const args = { ...by, woodTypeId: line.id("wood"), ageUnit, ageValue: ageUnit === "NOW" ? 0 : line.whole("age") };
    add([line], 30, "OpeningStock", (q) => hadWood(q, { ...args, tons: kgInputToTons(kg), pricePerTon: kgPriceToPerTon(price) }));
  }
  const kilns = new Map<number, { lines: Line[]; args: KilnArgs }>();
  for (const line of linesOf("hadKilns")) {
    const [chamberId, step] = [line.id("kiln"), line.pick("step") as BatchStatus];
    const [woodTypeId, kg, price] = [line.id("wood"), line.number("kg"), line.number("price")];
    const daysAgo = line.text("days") ? Number(line.zeroOrMore("days")) : 0;
    if (!Number.isInteger(daysAgo)) line.fault("days", "notWhole");
    const spent = line.zeroOrMore("spent");
    // Two lines with the same kiln are two woods in one kiln.
    const held = kilns.get(chamberId) ?? { lines: [], args: { ...by, chamberId, woods: [], daysAgo: 0, step, spent: "0" } };
    held.lines.push(line);
    if (line.clean) {
      held.args.woods.push({ woodTypeId, tons: kgInputToTons(kg), pricePerTon: kgPriceToPerTon(price) });
      held.args.spent = formatCents(parseCents(held.args.spent) + parseCents(spent));
      held.args.daysAgo = Math.max(held.args.daysAgo, daysAgo);
    }
    kilns.set(chamberId, held);
  }
  for (const { lines, args } of kilns.values()) add(lines, 40, "OpeningStock", (q) => hadKiln(q, args));
  for (const line of linesOf("hadCharcoal")) {
    const gradeId = line.id("grade");
    const sorted = isSortedGrade(lists.grades.get(gradeId) ?? "");
    const bagWeightKg = sorted ? KILO_BAG : kgInputToKg(lists.bags.get(line.id("bag")) ?? "0");
    const [quantity, costEach] = [line.number("quantity"), line.number("price")];
    add([line], 50, "OpeningStock", (q) => hadCharcoal(q, { ...by, gradeId, bagWeightKg, quantity, costEach }));
  }
  for (const line of linesOf("hadSacks")) {
    const name = nameOn(line);
    const [quantity, value] = [line.whole("quantity"), line.zeroOrMore("total")];
    add([line], 60, "OpeningStock", async (q) => {
      const known = await named(q, "sack", name);
      const itemId = known ?? (await savePackingItem(q, { name, bagTypeId: null })).id;
      return { ...(await hadBags(q, { ...by, itemId, quantity, value })), isNew: known == null };
    });
  }
  for (const line of linesOf("hadAssets")) {
    const args = {
      ...by, name: nameOn(line), center: line.pick("center") as "Factory" | "Trading", value: line.number("value"),
      startMonth: by.docDate.slice(0, 7), lifeMonths: line.text("months") ? line.whole("months") : null, paymentMethod: "Owned" as const, notes: "",
    };
    add([line], 70, "Asset", (q) => postAsset(q, args));
  }
  return { jobs, problems: fromTheTop(problems, body, OPENING_SECTIONS), body };
}

/* ─────────────── what was typed, and what is in the books ─────────────── */

type Typed = { day: string; body: DayBody };
export type OpeningPage = {
  /** Not posted yet. */
  draft: Typed | null;
  /** Every line that was posted, with its document in `doc`, to post it again after the books were emptied. */
  posted: DayBody;
};

export async function readOpeningPage(q: Q): Promise<OpeningPage> {
  const [row] = await q<{ page: OpeningPage | null }>(`select opening_page as page from company_settings where id = 1`);
  return row?.page ?? { draft: null, posted: {} };
}

export async function saveOpeningPage(q: Q, page: OpeningPage) {
  await q(`update company_settings set opening_page = $1::jsonb where id = 1`, [JSON.stringify(page)]);
}

const NOTHING: DayPage = { rows: [], book: "", page: "" };

const together = (a: DayBody, b: DayBody): DayBody =>
  Object.fromEntries(
    OPENING_SECTIONS.map((s) => {
      const [first, then] = [a[s], b[s]];
      return [s, { book: then?.book || first?.book || "", page: then?.page || first?.page || "", rows: [...typedRows(a, s), ...typedRows(b, s)] }];
    }),
  );

export type OpeningItem = {
  kind: "Opening" | "OpeningStock" | "Asset";
  id: number;
  section: (typeof OPENING_SECTIONS)[number];
  /** Empty for a cash box, which `wallet` names. */
  en: string;
  ar: string;
  wallet: Wallet | null;
  /** Kilograms, or pieces for bags. */
  quantity: string | null;
  /** Above zero is his, below zero he owes it. */
  value: string;
  notebook: string;
};

/** The figures of a posted line as he typed them, to put them right. */
export async function typedStock(q: Q): Promise<Record<number, { quantity: string; price: string }>> {
  const { posted } = await readOpeningPage(q);
  const lines = [...(posted.hadWood?.rows ?? []), ...(posted.hadCharcoal?.rows ?? [])];
  return Object.fromEntries(
    lines.map((row) => [Number(row.doc?.split(":")[1]), { quantity: row.kg ?? row.quantity ?? "", price: row.price ?? "" }]),
  );
}

/** What the page put in the books, and is not cancelled. Older books have openings of their own, from before the first day. */
export async function openingItems(q: Q): Promise<OpeningItem[]> {
  return q<OpeningItem>(
    `select * from (
       select 'Opening' as kind, o.id, case when o.party_id is null then 'hadCash' else 'hadDebts' end as section,
              coalesce(s.name, c.name, w.name, '') as en, coalesce(s.name, c.name, w.name, '') as ar,
              case when o.party_id is null then o.party_type end as wallet, null::text as quantity,
              (case o.direction when 'Debit' then o.amount else -o.amount end)::text as value, o.source_note as notebook
         from opening_balances o
         left join suppliers s on o.party_type = 'Supplier' and s.id = o.party_id
         left join customers c on o.party_type = 'Customer' and c.id = o.party_id
         left join workers w on o.party_type = 'Worker' and w.id = o.party_id
        where o.reversed_on is null and o.amount <> 0 and o.doc_date >= (select go_live_date from company_settings where id = 1)
       union all
       select 'OpeningStock', i.id, case i.kind when 'Wood' then 'hadWood' when 'Kiln' then 'hadKilns' when 'Charcoal' then 'hadCharcoal' else 'hadSacks' end,
              coalesce(t.name_en, k.en, g.name_en, p.name), coalesce(t.name_ar, k.ar, g.name_ar, p.name), null,
              case i.kind when 'Bags' then trim_scale(i.quantity) when 'Charcoal' then trim_scale(i.quantity * h.bag_weight_kg)
                   else trim_scale(i.quantity * 1000) end::text, i.value::text, i.source_note
         from opening_items i
         left join wood_lots l on i.kind = 'Wood' and l.id = i.ref_id
         left join wood_types t on t.id = l.wood_type_id
         left join charcoal_lots h on i.kind = 'Charcoal' and h.id = i.ref_id
         left join charcoal_grades g on g.id = h.grade_id
         left join packing_items p on i.kind = 'Bags' and p.id = i.ref_id
         left join lateral (
           select 'Chamber ' || b.chamber_id || ' · ' || string_agg(x.name_en, ' + ' order by s.id) as en,
                  'غرفة ' || b.chamber_id || ' · ' || string_agg(x.name_ar, ' + ' order by s.id) as ar
             from production_batches b join batch_species s on s.batch_id = b.id join wood_types x on x.id = s.wood_type_id
            where i.kind = 'Kiln' and b.id = i.ref_id group by b.chamber_id) k on true
        where i.reversed_on is null
       union all
       select 'Asset', a.id, 'hadAssets', a.name, a.name, null, null, a.value::text, a.source_note
         from fixed_assets a where a.payment_method = 'Owned' and a.reversed_on is null
     ) x order by array_position($1::text[], section), kind, id`,
    [[...OPENING_SECTIONS]],
  );
}

/** The page is kept as it was typed, so a corrected line gets its new figures and the number of its new document. */
async function keepCorrected(q: Q, was: string, now: { doc: string } & Record<string, string>) {
  const { draft, posted } = await readOpeningPage(q);
  const row = (r: DayRow) => (r.doc === was ? { ...r, ...now } : r);
  await saveOpeningPage(q, {
    draft,
    posted: Object.fromEntries(Object.entries(posted).map(([s, page]) => [s, { ...page, rows: page.rows.map(row) }])),
  });
}

async function assertFirstMonthOpen(q: Q) {
  if (!(await openingState(q)).open) {
    throw new PlantError("PERIOD_HARD_CLOSED", "The first month is closed. Nothing can be added to the first day.");
  }
}

/** Money or a debt of the first day with another amount. */
export async function correctFirstBalance(q: Q, args: { id: number; amount: string; createdBy: string }) {
  await assertFirstMonthOpen(q);
  const { id } = await correctOpening(q, args);
  await keepCorrected(q, `Opening:${args.id}`, { doc: `Opening:${id}`, amount: args.amount });
  return { id };
}

/**
 * Wood or charcoal of the first day with its right weight or number, and its right price. Kilns,
 * sales and counts that used some of it since get their part of the difference.
 */
export async function correctFirstStock(q: Q, args: { id: number; quantity: string; price: string; createdBy: string }) {
  await assertFirstMonthOpen(q);
  const item = await one<{ kind: ItemKind; ref: number; value: string; quantity: string; type: number; grade: number; kg: string }>(
    q,
    `select i.kind, i.ref_id as ref, i.value::text as value, i.quantity::text as quantity, w.wood_type_id as type,
            c.grade_id as grade, c.bag_weight_kg::text as kg
       from opening_items i
       left join wood_lots w on i.kind = 'Wood' and w.id = i.ref_id
       left join charcoal_lots c on i.kind = 'Charcoal' and c.id = i.ref_id
      where i.id = $1`,
    [args.id],
  );
  if (item.kind !== "Wood" && item.kind !== "Charcoal") throw new PlantError("VALIDATION", "Cancel this line, and type it again.");
  const { id } = await correctOpeningItem(q, args, async (t, entry) => {
    await reverseEntries(t, { ...entry, sourceType: "OpeningStock", sourceId: args.id });
    const by = { docDate: entry.docDate, createdBy: args.createdBy };
    const write = async (quantity: string, value: Cents, account: string) => {
      const id = await postItem(t, by, { kind: item.kind, refId: item.ref, quantity, value, account });
      return { id, source: { ...by, sourceType: "OpeningCorrection", sourceId: id }, reason: entry.reason };
    };
    if (item.kind === "Wood") {
      const [weight, price] = [parseTons(kgInputToTons(args.quantity)), parseCents(kgPriceToPerTon(args.price))];
      if (weight <= 0n) throw new PlantError("INVALID_QTY", "Weight must be greater than zero.");
      if (price < 0n) throw new PlantError("INVALID_AMOUNT", "Price cannot be negative.");
      const value = tonsTimesPrice(weight, price);
      const made = await write(formatTons(weight), value, ACCOUNTS.WoodInventory);
      await recostFirstWood(t, item.ref, { tons: weight, price, value }, made);
      return { id: made.id };
    }
    const bags = parseBags3(args.quantity);
    if (bags <= 0n) throw new PlantError("INVALID_QTY", "Bags must be greater than zero.");
    const quantity = formatScaled(bags, 3);
    const value = timesPrice(Number(quantity), parsePrice(args.price));
    if (value < 0n) throw new PlantError("INVALID_AMOUNT", "Price cannot be negative.");
    const made = await write(quantity, value, ACCOUNTS.CharcoalInventory);
    await recostFirstCharcoal(t, item.ref, { bags, value }, { ...made, was: parseCents(item.value) });
    return { id: made.id };
  });
  const field = item.kind === "Wood" ? "kg" : "quantity";
  await keepCorrected(q, `OpeningStock:${args.id}`, { doc: `OpeningStock:${id}`, [field]: args.quantity, price: args.price });
  const [now] = await q<{ day: string; other: boolean }>(
    `select doc_date::text as day, quantity <> $2::numeric as other from opening_items where id = $1`,
    [id, item.quantity],
  );
  const day = now!.day.slice(0, 10);
  const counted = item.kind === "Wood"
    ? ((await lastWoodCount(q, item.type))?.docDate ?? "") >= day
    : await storeWasCounted(q, day, { gradeId: item.grade, bagWeightKg: item.kg });
  return { id, said: now!.other && counted ? (item.kind === "Wood" ? ("countAgain" as const) : ("countStoreAgain" as const)) : null };
}

type Side = { code: string; ar: string; amount: string };
/** `profit` is what older books had earned before that day. */
export type OpeningWorth = { has: Side[]; owes: Side[]; profit: string; hasTotal: string; owesTotal: string };

/** What he has and what he owes in the morning of the first day. */
export async function openingWorth(q: Q, day: string): Promise<OpeningWorth> {
  const sides = await balanceSides(q, day, "morning");
  const plain = (rows: { code: string; ar: string; amount: Cents }[]) => rows.map((r) => ({ code: r.code, ar: r.ar, amount: formatCents(r.amount) }));
  return {
    has: plain(sides.has), owes: plain(sides.owes), profit: formatCents(sides.netProfit),
    hasTotal: formatCents(sides.hasTotal), owesTotal: formatCents(sides.owesTotal),
  };
}

/** A second click, or a second window, does not find these lines in the draft any more, and posts nothing. */
export async function assertNotPosted(q: Q, body: DayBody) {
  const keys = (of: DayBody) => OPENING_SECTIONS.flatMap((s) => typedRows(of, s).map((row) => row.key));
  const waiting = new Set(keys((await readOpeningPage(q)).draft?.body ?? {}));
  if (keys(body).some((key) => !waiting.has(key))) throw new PlantError("ALREADY_POSTED", "These lines were posted a moment ago.");
}

export type OpeningResult = {
  problems: DayProblem[];
  warnings: DayWarning[];
  /** Null when a line was refused. */
  worth: OpeningWorth | null;
};

/**
 * Post the lines of the page, and start the books when they were not. Nothing is saved when a
 * line is refused: the caller rolls back.
 */
export async function postOpeningPage(q: Q, args: By & { body: DayBody }): Promise<OpeningResult> {
  const state = await openingState(q);
  if (!state.open) throw new PlantError("PERIOD_HARD_CLOSED", "The first month is closed. Nothing can be added to the first day.");
  const by = { docDate: state.startedOn?.slice(0, 10) ?? args.docDate, createdBy: args.createdBy };
  if (!state.startedOn) await startBooks(q, by, state.oldBooks);
  const grades = await q<{ id: number; code: string }>(`select id, code from charcoal_grades`);
  const bags = await q<{ id: number; kg: string }>(`select id, weight_kg::text as kg from bag_types`);
  const lists = { grades: new Map(grades.map((g) => [g.id, g.code])), bags: new Map(bags.map((b) => [b.id, b.kg])) };
  const docs = new Map<string, string>();
  const said = await postAndCheck(q, () => readPage(by, args.body, lists, docs));
  if (said.problems.length) return { ...said, worth: null };
  const { posted } = await readOpeningPage(q);
  const typed = Object.fromEntries(
    OPENING_SECTIONS.map((s) => [s, { ...(args.body[s] ?? NOTHING), rows: typedRows(args.body, s).map((row) => ({ ...row, doc: docs.get(`${s}:${row.key}`) ?? "" })) }]),
  );
  await saveOpeningPage(q, { draft: null, posted: together(posted, typed) });
  return { ...said, worth: await openingWorth(q, by.docDate) };
}

/**
 * Empty the books after a test. Names, prices and settings stay, and so does what was typed on
 * the page of the first day. Every number starts at 1 again. The caller saves the books first.
 */
export async function emptyBooks(q: Q, userId: string) {
  if (!(await openingState(q)).canEmpty) {
    throw new PlantError("PERIOD_HARD_CLOSED", "A month was closed in these books, so they cannot be emptied.");
  }
  const { draft, posted } = await readOpeningPage(q);
  // Lines he cancelled since stay out. An asset may have been corrected on its own page.
  const live = new Set((await openingItems(q)).map((i) => `${i.kind}:${i.id}`));
  const assets = await q<{ key: string; name: string; center: string; value: string; months: string }>(
    `select id::text as key, name, center, value::text as value, coalesce(life_months::text, '') as months
       from fixed_assets where payment_method = 'Owned' and reversed_on is null order by id`,
  );
  const kept: DayBody = Object.fromEntries(
    OPENING_SECTIONS.map((s) => {
      const rows = s === "hadAssets" ? assets : (posted[s]?.rows ?? []).filter((r) => live.has(r.doc ?? "")).map(({ doc: _doc, ...row }) => row);
      return [s, { ...(posted[s] ?? NOTHING), rows: rows as DayRow[] }];
    }),
  );
  const [start] = await q<{ day: string | null }>(`select go_live_date::text as day from company_settings where id = 1`);
  await clearMovements(q);
  await restartNumbers(q);
  await q(`update fiscal_periods set status = 'Open', closed_at_utc = null, closed_by = null`);
  await q(`update company_settings set go_live_date = null where id = 1`);
  const body = together(kept, draft?.body ?? {});
  await saveOpeningPage(q, { draft: { day: draft?.day || start?.day?.slice(0, 10) || "", body }, posted: {} });
  await audit(q, userId, "Books", 1, "Empty", null, null);
}
