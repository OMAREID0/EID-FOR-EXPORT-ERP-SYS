/**
 * The day page. A whole day is typed as lines, checked together, and posted in one piece: every
 * document goes into the books or none does. The order of posting is fixed, so the order of the
 * notebooks does not matter: what comes in, then kilns, wages and costs, then bags out, sorting,
 * sales, money, and last what is left.
 */
import {
  type DayBody,
  type DayFigures,
  type DayProblem,
  type DayRow,
  type DaySection,
  type DayWarning,
  DAY_FIELDS,
  DAY_SECTIONS,
  typedRows,
} from "./day-rows.ts";
import {
  type Cents,
  dustBagsFor,
  formatCents,
  formatKg,
  formatScaled,
  parseCents,
  parseKg,
  parsePct4,
  parseScaled,
  plainNumber,
} from "./decimal.ts";
import { PlantError } from "./errors.ts";
import { runStructuralChecks } from "./invariants.ts";
import { type LaborTarget, parseLaborTargets } from "./labor-targets.ts";
import { assertPeriodOpen } from "./periods.ts";
import {
  addBatchDirectCost,
  assertNoWalletBelowZero,
  audit,
  buyPacking,
  countCharcoal,
  countPacking,
  finishBatch,
  loadSiftPercent,
  money,
  one,
  postCharcoalPurchase,
  postContainerCost,
  postCustomerPayment,
  postExpense,
  postExportInvoice,
  postExportPayment,
  postLaborLog,
  postOwnerMove,
  postPayroll,
  postReconciliation,
  postSale,
  postSortingOrder,
  postSupplierPayment,
  postTransfer,
  postWoodDelivery,
  type Q,
  setBatchStatus,
  settleWoodPile,
  shipContainer,
  startLine,
  tons,
  walletBalance,
  withSetting,
  workerWagesAccrued,
} from "./posting.ts";
import { saleAmounts } from "./sale-math.ts";
import {
  type Attendance,
  BATCH_FLOW,
  type BatchStatus,
  type CashMethod,
  type ContainerCostKind,
  isSortedGrade,
  KILO_BAG,
  type PaymentMethod,
  type SaleChannel,
  SORTED_GRADES,
  type Wallet,
  WALLETS,
} from "./types.ts";
import { kgInputToKg, kgInputToTons, kgPriceToPerTon } from "./units.ts";
import type { AgeInputUnit } from "./wood-age.ts";

type Said = DayWarning["what"] | { what: DayWarning["what"]; text: string };
type Job = {
  section: DaySection;
  key: string;
  order: number;
  /** Returns what is worth a second look. */
  run: (q: Q) => Promise<Said[] | void>;
};
type Day = { docDate: string; createdBy: string; body: DayBody; lists: Lists };

type Lists = {
  grades: Map<number, string>;
  /** Kilograms of each bag type. */
  bags: Map<number, string>;
  sift: string;
};

async function loadLists(q: Q): Promise<Lists> {
  const grades = await q<{ id: number; code: string }>(`select id, code from charcoal_grades`);
  const bags = await q<{ id: number; kg: string }>(`select id, weight_kg::text as kg from bag_types`);
  return {
    grades: new Map(grades.map((g) => [g.id, g.code])),
    bags: new Map(bags.map((b) => [b.id, b.kg])),
    sift: await loadSiftPercent(q),
  };
}

/** Reads one line, and notes every field that is empty or is not a number. */
class Line {
  readonly section: DaySection;
  readonly row: DayRow;
  private readonly problems: DayProblem[];
  private ok = true;

  constructor(section: DaySection, row: DayRow, problems: DayProblem[]) {
    this.section = section;
    this.row = row;
    this.problems = problems;
  }

  get clean() {
    return this.ok;
  }
  /** One fault for each field is enough. */
  fault(field: string, what: DayProblem["what"]) {
    const { section, problems, row: { key } } = this;
    if (!problems.some((p) => p.section === section && p.key === key && p.field === field)) {
      problems.push({ section, key, field, what });
    }
    this.ok = false;
  }
  text(field: string) {
    return this.row[field]?.trim() ?? "";
  }
  pick(field: string) {
    const value = this.text(field);
    if (!value) this.fault(field, "missing");
    return value;
  }
  id(field: string) {
    return Number(this.pick(field));
  }
  /** Above zero, without its thousands signs. */
  number(field: string): string {
    if (!this.text(field)) {
      this.fault(field, "missing");
      return "0";
    }
    const value = this.zeroOrMore(field);
    if (Number(value) === 0) this.fault(field, "notNumber");
    return value;
  }
  zeroOrMore(field: string): string {
    if (!this.text(field)) return "0";
    try {
      const plain = plainNumber(this.text(field));
      if (parseScaled(plain, 6) < 0n) throw new Error("below zero");
      return plain;
    } catch {
      this.fault(field, "notNumber");
      return "0";
    }
  }
  whole(field: string): number {
    const value = Number(this.number(field));
    if (this.ok && !Number.isInteger(value)) this.fault(field, "notWhole");
    return value;
  }
}

/** The run that was in a kiln on a day. He writes "kiln 5" in the notebook, not a run number. */
async function runInKiln(q: Q, kiln: number, docDate: string): Promise<number> {
  const [run] = await q<{ id: number }>(
    `select id from production_batches
      where chamber_id = $1 and start_doc_date <= $2::date and not reopened
        and (status <> 'Closed' or end_doc_date >= $2::date)
      order by start_doc_date desc, id desc limit 1`,
    [kiln, docDate],
  );
  if (!run) throw new PlantError("NOT_FOUND", `Kiln ${kiln} had no wood in it on ${docDate}.`, 404);
  return run.id;
}

/** "Chamber:5" is the run that was in kiln 5. The other kinds of work are as on the Labor screen. */
async function workOf(q: Q, typed: string, docDate: string): Promise<LaborTarget[]> {
  const targets: LaborTarget[] = [];
  for (const part of typed.split(",").filter(Boolean)) {
    const kiln = /^Chamber:(\d+)$/.exec(part);
    if (kiln) targets.push({ kind: "Kiln", id: await runInKiln(q, Number(kiln[1]), docDate) });
    else targets.push(...parseLaborTargets(part));
  }
  return targets;
}

/** Raw bags for a sorting order, oldest first. */
async function rawBags(q: Q, gradeId: number, kg: string, bags: string, docDate: string) {
  const lots = await q<{ id: number; left: string }>(
    `select id, bags_remaining::text as left from charcoal_lots
      where grade_id = $1 and bag_weight_kg = $2::numeric and bags_remaining > 0 and closed_doc_date <= $3::date
      order by closed_doc_date, id`,
    [gradeId, kg, docDate],
  );
  let need = parseScaled(bags, 3);
  const inputs: { lotId: number; bags: number }[] = [];
  for (const lot of lots) {
    if (need === 0n) break;
    const left = parseScaled(lot.left, 3);
    const take = left < need ? left : need;
    inputs.push({ lotId: lot.id, bags: Number(formatScaled(take, 3)) });
    need -= take;
  }
  if (need > 0n) {
    throw new PlantError("INSUFFICIENT_BAGS", `${Number(formatScaled(need, 3))} bags are missing in the store.`);
  }
  return inputs;
}

const LINES: Record<string, number[]> = { L1: [1, 2, 3, 4], L2: [5, 6, 7, 8] };
const kilnsOf = (typed: string) => LINES[typed] ?? [Number(typed)];

/** Every document of the day, in the order it has to be posted. */
function readDay(day: Day): { jobs: Job[]; problems: DayProblem[] } {
  const { docDate, createdBy, lists, body } = day;
  const by = { docDate, createdBy, notes: "" };
  const problems: DayProblem[] = [];
  const jobs: Job[] = [];
  const add = (line: Line, order: number, run: Job["run"]) => {
    if (line.clean) jobs.push({ section: line.section, key: line.row.key, order, run });
  };
  const linesOf = (section: DaySection) => typedRows(body, section).map((row) => new Line(section, row, problems));
  const supplierIfOwed = (line: Line, paid: string) => (paid === "CreditOnAccount" ? line.id("supplier") : null);
  const packing = (line: Line) =>
    line.text("item") && line.text("sacks") ? [{ itemId: line.id("item"), quantity: line.whole("sacks") }] : [];

  for (const line of linesOf("wood")) {
    const unit = (line.text("ageUnit") || "NOW") as AgeInputUnit;
    const [kg, price] = [line.number("kg"), line.number("price")];
    const args = {
      ...by,
      supplierId: line.id("supplier"),
      woodTypeId: line.id("wood"),
      ageUnit: unit,
      ageValue: unit === "NOW" ? 0 : line.whole("age"),
      unloadingCost: line.zeroOrMore("unloading"),
      unloadingMethod: (line.text("unloadingPaid") || "CashVault") as PaymentMethod,
    };
    add(line, 10, async (q) => {
      const saved = await postWoodDelivery(q, { ...args, weightTons: kgInputToTons(kg), pricePerTon: kgPriceToPerTon(price) });
      return saved.countAgain ? ["countAgain"] : [];
    });
  }

  for (const line of linesOf("charcoal")) {
    const gradeId = line.id("grade");
    const sorted = isSortedGrade(lists.grades.get(gradeId) ?? "");
    const bagWeightKg = sorted ? KILO_BAG : kgInputToKg(lists.bags.get(line.id("bag")) ?? "0");
    const args = {
      ...by, supplierId: line.id("supplier"), gradeId, bagWeightKg, bags: Number(line.number("quantity")),
      pricePerBag: line.number("price"), paymentMethod: line.pick("paid") as PaymentMethod,
    };
    add(line, 11, async (q) => void (await postCharcoalPurchase(q, args)));
  }

  for (const line of linesOf("sacks")) {
    const args = {
      ...by, supplierId: line.id("supplier"), itemId: line.id("item"), quantity: line.whole("quantity"),
      totalAmount: line.number("total"), paymentMethod: line.pick("paid") as PaymentMethod,
    };
    add(line, 12, async (q) => void (await buyPacking(q, args)));
  }

  // A kiln that was emptied and filled again on the same day is emptied first.
  const emptied = new Set(typedRows(body, "finished").map((row) => Number(row.kiln)));
  const loads = new Map<string, { line: Line; woods: { woodTypeId: number; kg: string }[] }>();
  for (const line of linesOf("loads")) {
    const wood = { woodTypeId: line.id("wood"), kg: line.number("kg") };
    const kiln = line.pick("kiln");
    if (!line.clean) continue;
    // Two lines with the same kiln are two woods in one kiln.
    const held = loads.get(kiln);
    if (held) held.woods.push(wood);
    else loads.set(kiln, { line, woods: [wood] });
  }
  for (const [kiln, { line, woods }] of loads) {
    const chamberIds = kilnsOf(kiln);
    const species = woods.map((w) => ({ woodTypeId: w.woodTypeId, tons: kgInputToTons(w.kg) }));
    add(line, chamberIds.some((id) => emptied.has(id)) ? 45 : 20, async (q) => {
      const started = await startLine(q, { chamberIds, species, startDocDate: docDate, createdBy });
      return [...(started.countAgain ? ["countAgain" as const] : []), ...(started.tooEarly ? ["tooEarly" as const] : [])];
    });
  }

  for (const line of linesOf("steps")) {
    const [kiln, step] = [line.id("kiln"), line.pick("step") as BatchStatus];
    add(line, 25, async (q) => {
      const batchId = await runInKiln(q, kiln, docDate);
      const { status } = await one<{ status: BatchStatus }>(q, `select status from production_batches where id = $1`, [batchId]);
      const [from, to] = [BATCH_FLOW.indexOf(status), BATCH_FLOW.indexOf(step)];
      if (to <= from) throw new PlantError("BAD_TRANSITION", `Kiln ${kiln} is already past this step.`);
      for (const next of BATCH_FLOW.slice(from + 1, to + 1)) {
        await setBatchStatus(q, { batchId, status: next, docDate, userId: createdBy });
      }
    });
  }

  for (const line of linesOf("labor")) {
    const args = {
      ...by, workerId: line.id("worker"), attendance: line.pick("attendance") as Attendance, nightShift: line.text("night") === "1",
      bonus: line.text("bonus") ? line.zeroOrMore("bonus") : undefined,
      deduction: line.text("deduction") ? line.zeroOrMore("deduction") : undefined,
    };
    const work = line.text("work");
    add(line, 30, async (q) => void (await postLaborLog(q, { ...args, targets: await workOf(q, work, docDate) })));
  }

  for (const line of linesOf("spent")) {
    const paymentMethod = line.pick("paid") as PaymentMethod;
    const args = {
      docDate, createdBy, categoryId: line.id("category"), amount: line.number("amount"), paymentMethod,
      supplierId: supplierIfOwed(line, paymentMethod), description: line.text("note"),
    };
    const [what, kiln] = line.text("kiln").split(":");
    add(line, 31, async (q) => {
      if (what === "run") await addBatchDirectCost(q, { ...args, batchId: await runInKiln(q, Number(kiln), docDate) });
      else await postExpense(q, { ...args, batchId: null, chamberId: what === "fix" ? Number(kiln) : null });
    });
  }

  for (const line of linesOf("finished")) {
    const kiln = line.id("kiln");
    const args = {
      totalBags: line.whole("bags"), bagTypeId: line.id("bag"), averageBagKg: line.text("average") ? line.number("average") : undefined,
      packing: packing(line),
    };
    const price = line.text("price") ? line.number("price") : "";
    add(line, 40, async (q) => {
      const batchId = await runInKiln(q, kiln, docDate);
      const woods = await q<{ id: number }>(`select wood_type_id as id from batch_species where batch_id = $1`, [batchId]);
      if (price && woods.length > 1) {
        throw new PlantError("VALIDATION", "This kiln holds more than one wood. Set the price of each one in Settings.");
      }
      const marketPrices = price ? woods.map((w) => ({ woodTypeId: w.id, price })) : undefined;
      const done = await finishBatch(q, { ...args, batchId, marketPrices, endDocDate: docDate, closedBy: createdBy });
      const limits = await one<{ low: string; high: string }>(
        q,
        `select yield_warn_min::text as low, yield_warn_max::text as high from company_settings where id = 1`,
      );
      const yielded = parsePct4(done.yieldPercent);
      const odd = yielded < parsePct4(limits.low) || yielded > parsePct4(limits.high);
      return odd ? [{ what: "yieldOutside", text: `${Number(done.yieldPercent).toFixed(1)}%` }] : [];
    });
  }

  for (const line of linesOf("sorted")) {
    const [gradeId, kg] = line.pick("raw").split(":");
    const bags = line.number("bags");
    const kilos = Object.fromEntries(SORTED_GRADES.map((g) => [g, line.zeroOrMore(g)])) as Record<(typeof SORTED_GRADES)[number], string>;
    add(line, 50, async (q) => {
      const inputs = await rawBags(q, Number(gradeId), kg ?? "0", bags, docDate);
      const done = await postSortingOrder(q, { ...by, inputs, kilos });
      return done.warn ? ["sortGap"] : [];
    });
  }

  for (const section of ["shop", "sales"] as const) {
    for (const line of linesOf(section)) {
      const gradeId = line.id("grade");
      const sorted = isSortedGrade(lists.grades.get(gradeId) ?? "");
      const bagTypeId = line.id("bag");
      const listedKg = lists.bags.get(bagTypeId) ?? "0";
      const count = line.whole("bags");
      const averageKg = line.text("average") ? line.number("average") : listedKg;
      const price = line.number("price");
      const how = line.pick("how");
      const wallet = (how === "none" ? "Vault" : line.pick("box")) as Wallet;
      const part = how === "part" ? line.number("part") : "0";
      const transport = line.text("transport") ? line.number("transport") : "";
      const transportPaid = (line.text("transportPaid") || "CashVault") as CashMethod;
      const args = {
        ...by, customerId: line.id("customer"), gradeId, bagTypeId, unitPrice: price, packing: packing(line),
        channel: (section === "shop" ? "Shop" : "Local") as SaleChannel,
        costs: transport ? [{ kind: "Transport" as const, amount: transport, paymentMethod: transportPaid }] : [],
      };
      add(line, section === "shop" ? 60 : 61, async (q) => {
        const dust = sorted ? 0 : dustBagsFor(count, lists.sift);
        const { quantity, total } = saleAmounts({ sorted, bags: count, averageKg, price, dust });
        const { type } = await one<{ type: string }>(q, `select customer_type as type from customers where id = $1`, [args.customerId]);
        const sold = await postSale(q, {
          ...args,
          channel: section === "sales" && type === "Export" ? "Export" : args.channel,
          bagWeightKg: sorted ? KILO_BAG : kgInputToKg(listedKg),
          quantityBags: quantity,
          bagCount: sorted ? count : null,
          averageBagKg: sorted ? averageKg : null,
          amountPaid: how === "none" ? "0" : how === "full" ? formatCents(total) : part,
          paymentMethod: how === "none" ? "CreditOnAccount" : how === "part" ? "Mixed" : wallet === "Vault" ? "CashVault" : wallet,
          paidWallet: how === "part" ? wallet : undefined,
        });
        return sold.tooEarly ? ["tooEarly"] : [];
      });
    }
  }

  for (const line of linesOf("boxes")) {
    const shipmentId = line.id("box");
    const what = line.text("what");
    if (what === "ship") {
      add(line, 62, async (q) => {
        const shipped = await shipContainer(q, { shipmentId, shipDate: docDate, createdBy });
        return shipped.tooEarly ? ["tooEarly"] : [];
      });
    } else if (what === "invoice") {
      const fxRate = line.text("rate") ? line.number("rate") : null;
      const pricePerTon = line.text("perTon") ? line.number("perTon") : null;
      add(line, 63, async (q) => void (await postExportInvoice(q, { shipmentId, docDate, createdBy, fxRate, pricePerTon })));
    } else if (what === "cost") {
      const paymentMethod = line.pick("paid") as PaymentMethod;
      const args = {
        ...by, shipmentId, kind: line.pick("kind") as ContainerCostKind, amount: line.number("amount"), paymentMethod,
        supplierId: supplierIfOwed(line, paymentMethod),
      };
      add(line, 35, async (q) => void (await postContainerCost(q, args)));
    } else {
      const paid = line.pick("paid");
      const wallet = (paid === "CashVault" ? "Vault" : paid) as Wallet;
      const args = { ...by, shipmentId, amount: line.number("amount"), received: line.zeroOrMore("egp"), wallet };
      add(line, 70, async (q) => void (await postExportPayment(q, args)));
    }
  }

  for (const line of linesOf("cash")) {
    const what = line.text("what");
    const amount = line.number("amount");
    const paid = line.pick("box") as CashMethod;
    const wallet = (paid === "CashVault" ? "Vault" : paid) as Wallet;
    const args = { ...by, notes: line.text("note"), amount, paymentMethod: paid };
    if (what === "supplier" || what === "customer" || what === "wages") {
      const who = line.id("who");
      add(line, 70, async (q) => {
        if (what === "supplier") await postSupplierPayment(q, { ...args, supplierId: who });
        else if (what === "customer") await postCustomerPayment(q, { ...args, customerId: who });
        else {
          const advance = parseCents(amount) > (await workerWagesAccrued(q, who));
          await postPayroll(q, { ...args, workerId: who, periodFrom: `${docDate.slice(0, 7)}-01`, periodTo: docDate, advance });
          return advance ? ["advance"] : [];
        }
      });
    } else if (what === "move") {
      const to = line.pick("toBox");
      const toWallet = (to === "CashVault" ? "Vault" : to) as Wallet;
      add(line, 70, async (q) => void (await postTransfer(q, { ...args, fromWallet: wallet, toWallet })));
    } else {
      const direction = what === "putIn" ? "PutIn" : what === "tax" ? "Tax" : "Took";
      add(line, 70, async (q) => void (await postOwnerMove(q, { ...args, direction, wallet })));
    }
  }

  for (const line of linesOf("counts")) {
    const [what, id, kg] = line.text("what").split(":");
    if (!line.text("counted")) line.fault("counted", "missing");
    const counted = line.zeroOrMore("counted");
    if (what === "wood") {
      const woodTypeId = Number(id);
      const toLoad = [...loads].reduce((sum, [kiln, load]) => {
        const each = load.woods.filter((w) => w.woodTypeId === woodTypeId).reduce((t, w) => t + tons(kgInputToTons(w.kg)), 0n);
        return sum + each * BigInt(kilnsOf(kiln).length);
      }, 0n);
      const settle = async (q: Q, tonsToLoad: bigint): Promise<Said[]> => {
        const done = await settleWoodPile(q, {
          ...by, woodTypeId, tonsCounted: kgInputToTons(counted), tonsToLoad: formatScaled(tonsToLoad, 4),
        });
        return done.warn ? [{ what: "woodGap", text: String(Number(done.tonsDifference)) }] : [];
      };
      let done = false;
      // More wood than the books know has to be there before the kilns take it.
      add(line, 15, async (q) => {
        const held = await one<{ t: string }>(q, `select coalesce(sum(tons_remaining), 0)::text as t from wood_lots where wood_type_id = $1`, [woodTypeId]);
        if (tons(kgInputToTons(counted)) <= tons(held.t) - toLoad) return;
        done = true;
        return settle(q, toLoad);
      });
      add(line, 80, async (q) => (done ? [] : settle(q, 0n)));
    } else if (what === "store") {
      const args = { docDate, gradeId: Number(id), bagWeightKg: kg ?? KILO_BAG, counted, userId: createdBy, role: "Admin" as const };
      add(line, 81, async (q) => void (await countCharcoal(q, args)));
    } else if (what === "sacks") {
      add(line, 82, async (q) => void (await countPacking(q, { docDate, itemId: Number(id), counted: Number(counted), createdBy })));
    } else {
      // The cash counted tonight is what the next day starts with.
      const next = new Date(`${docDate}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      const args = { ...by, docDate: next.toISOString().slice(0, 10), wallet: id as Wallet, countedCash: counted };
      add(line, 90, async (q) => {
        const { variance } = await postReconciliation(q, args);
        return money(variance) === 0n ? [] : [{ what: "cashGap", text: variance }];
      });
    }
  }
  return { jobs: jobs.sort((a, b) => a.order - b.order), problems: problems.sort((a, b) => placeOf(body, a) - placeOf(body, b)) };
}

/** Where a problem stands on the page, from the top down. */
function placeOf(body: DayBody, p: DayProblem): number {
  const section = DAY_SECTIONS.indexOf(p.section);
  const row = (body[p.section]?.rows ?? []).findIndex((r) => r.key === p.key);
  const field = DAY_FIELDS[p.section].findIndex((f) => f.key === p.field);
  return section * 1_000_000 + row * 100 + field;
}

/** The notebook and page of a section, for example "Wood book, page 12". */
function noteOf(body: DayBody, section: DaySection): string {
  const page = body[section];
  return [page?.book.trim(), page?.page.trim()].filter(Boolean).join(" · ");
}

export type DayResult = { problems: DayProblem[]; warnings: DayWarning[]; figures: DayFigures | null; empty: DaySection[] };

/** Posts every line. A line the books refuse leaves nothing behind, and the next one is still tried. */
async function postLines(q: Q, day: Day): Promise<Pick<DayResult, "problems" | "warnings">> {
  const { jobs, problems } = readDay(day);
  const warnings: DayWarning[] = [];
  await withSetting(q, "app.defer_wallets", "on", async () => {
    for (const { section, key, run } of jobs) {
      await q("savepoint day_line");
      try {
        const said = (await withSetting(q, "app.source_note", noteOf(day.body, section), () => run(q))) ?? [];
        for (const w of said) warnings.push({ section, key, ...(typeof w === "string" ? { what: w } : w) });
      } catch (e) {
        await q("rollback to savepoint day_line");
        problems.push({ section, key, what: "refused", text: e instanceof Error ? e.message : String(e) });
      }
      await q("release savepoint day_line");
    }
  });
  if (!problems.length) {
    try {
      await assertNoWalletBelowZero(q);
    } catch (e) {
      problems.push({ section: "cash", key: "", what: "refused", text: (e as Error).message });
    }
  }
  return { problems, warnings };
}

const failingChecks = async (q: Q) => (await runStructuralChecks(q)).filter((c) => !c.ok).map((c) => c.id);

/**
 * Post the lines of a day. Nothing is saved when a line is refused: the caller rolls back. The
 * book checks run once at the end. One that failed before this day does not stop it.
 */
export async function postDay(q: Q, args: { docDate: string; createdBy: string; body: DayBody }): Promise<DayResult> {
  await assertPeriodOpen(q, args.docDate);
  const day: Day = { ...args, lists: await loadLists(q) };
  const empty = DAY_SECTIONS.filter((s) => !typedRows(args.body, s).length);
  await q("savepoint day");
  let done = await postLines(q, day);
  if (!done.problems.length) {
    const failing = await failingChecks(q);
    if (failing.length) {
      await q("rollback to savepoint day");
      const old = await failingChecks(q);
      const broken = failing.filter((id) => !old.includes(id));
      if (broken.length) {
        const text = `The book check ${broken.join(", ")} would fail after this day. Nothing was posted.`;
        return { problems: [{ section: "counts", key: "", what: "refused", text }], warnings: [], figures: null, empty };
      }
      done = await postLines(q, day);
    }
  }
  return { ...done, figures: done.problems.length ? null : await dayFigures(q, args.docDate), empty };
}

/** What all documents of a day add up to, also the ones typed on other screens. */
export async function dayFigures(q: Q, docDate: string): Promise<DayFigures> {
  const boxes = [];
  for (const wallet of WALLETS) {
    const [row] = await q<{ came: string; went: string; later: string }>(
      `select coalesce(sum(amount) filter (where direction = 'Inflow' and doc_date = $2::date), 0)::text as came,
              coalesce(sum(amount) filter (where direction = 'Outflow' and doc_date = $2::date), 0)::text as went,
              coalesce(sum(case direction when 'Inflow' then amount else -amount end) filter (where doc_date > $2::date), 0)::text as later
         from treasury_ledger where wallet = $1`,
      [wallet, docDate],
    );
    const end: Cents = (await walletBalance(q, wallet)) - money(row!.later);
    boxes.push({ wallet, came: row!.came, went: row!.went, end: formatCents(end) });
  }
  const sum = async (sql: string) => (await one<{ v: string }>(q, `select coalesce(sum(${sql}`, [docDate])).v;
  const inKg = (value: string) => formatKg(parseKg(value));
  return {
    boxes,
    woodInKg: inKg(await sum(`weight_tons) * 1000, 0)::numeric(18,3)::text as v from wood_deliveries where doc_date = $1 and reversed_on is null`)),
    woodLoadedKg: inKg(await sum(`wood_consumed_tons) * 1000, 0)::numeric(18,3)::text as v from production_batches where start_doc_date = $1`)),
    bagsMade: await sum(`total_bags_produced), 0)::text as v from production_batches where end_doc_date = $1 and status = 'Closed'`),
    sortedKg: inKg(await sum(`input_kg), 0)::numeric(18,3)::text as v from preparation_batches where doc_date = $1 and status = 'Closed'`)),
    sales: await sum(`revenue), 0)::text as v from sales_transactions where doc_date = $1 and reversed_on is null`),
    wages: await sum(`computed_pay), 0)::text as v from daily_labor_logs where doc_date = $1`),
    spent: await sum(
      `amount), 0)::text as v from (
         select amount from expenses_ledger where doc_date = $1 and reversed_on is null
         union all select amount from batch_direct_costs where doc_date = $1 and reversed_on is null and source_type = 'Direct') x`,
    ),
  };
}

/** What can be chosen on the page of a day, beside the lists every screen has. */
export async function dayLists(q: Q, docDate: string) {
  const kilns = await q<{ id: number; run: number | null; woods: number[] | null; since: string | null; status: string }>(
    `select c.id, b.id as run, c.status, b.start_doc_date::text as since,
            (select json_agg(s.wood_type_id order by s.id) from batch_species s where s.batch_id = b.id) as woods
       from chambers c left join production_batches b on b.chamber_id = c.id and b.status <> 'Closed' and not b.reopened
      order by c.id`,
  );
  const stock = await q<{ grade_id: number; kg: string; bags: number }>(
    `select l.grade_id, l.bag_weight_kg::text as kg, sum(l.bags_remaining)::float8 as bags
       from charcoal_lots l join charcoal_grades g on g.id = l.grade_id
      where l.cancelled_on is null and g.code <> 'fines'
      group by l.grade_id, l.bag_weight_kg having sum(l.bags_remaining) > 0 or max(l.closed_doc_date) > $1::date - 60
      order by l.grade_id, l.bag_weight_kg`,
    [docDate],
  );
  const items = await q<{ id: number; name: string; quantity: number }>(`select id, name, quantity from packing_items order by name`);
  const boxes = await q<{ id: number; number: string; customer: string; status: string; currency: string; invoiced: boolean }>(
    `select e.id, coalesce(nullif(e.container_number, ''), '#' || e.id) as number, c.name as customer, e.status, e.currency,
            exists (select 1 from export_invoices i where i.shipment_id = e.id and i.reversed_on is null) as invoiced
       from export_shipments e join customers c on c.id = e.customer_id where e.status <> 'Void' order by e.id desc limit 60`,
  );
  // The work of his last day before this one, with a kiln run named by its kiln.
  const workers = await q<{ id: number; work: string | null; typed: boolean }>(
    `select w.id,
            (select string_agg(case when t.kind = 'Kiln' then 'Chamber:' || b.chamber_id
                                    when t.id is null then t.kind else t.kind || ':' || t.id end, ',' order by t.place)
               from (select l.targets from daily_labor_logs l
                      where l.worker_id = w.id and l.doc_date < $1::date and l.attendance <> 'Absent'
                      order by l.doc_date desc limit 1) last
               cross join lateral (select split_part(x, ':', 1) as kind, nullif(split_part(x, ':', 2), '')::int as id, place
                                     from unnest(string_to_array(last.targets, ',')) with ordinality as u(x, place)) t
               left join production_batches b on t.kind = 'Kiln' and b.id = t.id) as work,
            exists (select 1 from daily_labor_logs l where l.worker_id = w.id and l.doc_date = $1::date) as typed
       from workers w where w.is_active order by w.name`,
    [docDate],
  );
  return { kilns, stock, items, boxes, workers };
}

export type DayStatus = "Posted" | "Draft" | "NoWork" | "Empty";

/** How far each day is typed. Documents of any screen count, not only the ones of the day page. */
export async function dayStatuses(q: Q, from: string, to: string): Promise<{ day: string; status: DayStatus }[]> {
  return q(
    `select d::date::text as day,
            case when exists (select 1 from day_drafts x where x.doc_date = d::date and x.status = 'Draft') then 'Draft'
                 when exists (select 1 from journal_entries e where e.doc_date = d::date and e.reversal_of_id is null
                                 and e.corrects_on is null and e.source_type not in ('Opening', 'Depreciation', 'IncomeTax'))
                   or exists (select 1 from daily_labor_logs l where l.doc_date = d::date)
                   or exists (select 1 from day_drafts x where x.doc_date = d::date and x.status = 'Posted') then 'Posted'
                 when exists (select 1 from day_drafts x where x.doc_date = d::date and x.status = 'NoWork') then 'NoWork'
                 else 'Empty' end as status
       from generate_series($1::date, $2::date, interval '1 day') d order by d`,
    [from, to],
  );
}

/** Keep what was typed so far. It is not in the books. */
export async function saveDraft(q: Q, args: { docDate: string; createdBy: string; body: DayBody }) {
  if (DAY_SECTIONS.every((s) => !typedRows(args.body, s).length)) {
    await q(`delete from day_drafts where doc_date = $1 and status = 'Draft'`, [args.docDate]);
    return;
  }
  await q(
    `insert into day_drafts (doc_date, status, body, created_by) values ($1, 'Draft', $2::jsonb, $3)
     on conflict (doc_date) where status = 'Draft' do update set body = excluded.body`,
    [args.docDate, JSON.stringify(args.body), args.createdBy],
  );
}

/** Mark a day the factory did not work, or take the mark away. */
export async function markNoWork(q: Q, args: { days: string[]; noWork: boolean; createdBy: string }) {
  for (const day of args.days) {
    if (args.noWork) {
      await q(
        `insert into day_drafts (doc_date, status, created_by) values ($1, 'NoWork', $2)
         on conflict (doc_date) where status = 'NoWork' do nothing`,
        [day, args.createdBy],
      );
    } else {
      await q(`delete from day_drafts where doc_date = $1 and status = 'NoWork'`, [day]);
    }
  }
}

/** The draft becomes a posted day. A second click finds no draft and posts nothing. */
export async function closeDraft(q: Q, args: { docDate: string; createdBy: string }) {
  const [row] = await q<{ id: number }>(
    `update day_drafts set status = 'Posted', posted_at_utc = now() where doc_date = $1 and status = 'Draft' returning id`,
    [args.docDate],
  );
  if (!row) throw new PlantError("ALREADY_POSTED", "This day was posted a moment ago.");
  await markNoWork(q, { days: [args.docDate], noWork: false, createdBy: args.createdBy });
  await audit(q, args.createdBy, "DayPage", row.id, "Post", null, { docDate: args.docDate });
}
