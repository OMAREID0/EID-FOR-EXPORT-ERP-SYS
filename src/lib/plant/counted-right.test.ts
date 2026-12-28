/**
 * The same random weeks twice. In one book every document is typed right and on its day. In the
 * other one some are typed wrong, twice, or late: another number, another kind, another day. Both
 * are counted with the same numbers. When the mistakes are put right, the stock and the money of
 * every month must be the same, whatever was burned, sold, counted or closed since, and no count
 * has to be done again.
 * COUNTED_RIGHT_SEEDS makes it run longer, and COUNTED_RIGHT_TELL prints the steps.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { letCountsStand, oldCounts } from "./counts.ts";
import { PlantError } from "./errors.ts";
import { runStructuralChecks } from "./invariants.ts";
import { closePeriod } from "./periods.ts";
import {
  buyPacking,
  cancelDocument,
  correctCharcoalPurchase,
  correctLoad,
  correctPacking,
  correctSale,
  correctWoodDelivery,
  countCharcoal,
  countPacking,
  finishBatch,
  postCharcoalPurchase,
  postSale,
  postWoodDelivery,
  reopenBatch,
  savePackingItem,
  settleWoodPile,
  startBatch,
} from "./posting.ts";
import { assertBooksSurviveBackup, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A } from "./types.ts";

const SEEDS = (process.env.COUNTED_RIGHT_SEEDS ?? "1,2,3,4").split(",").map(Number);
/** Every document rounds to a piastre. */
const ROUNDING = 40n;
const by = { createdBy: "test", notes: "" };
const dayOf = (n: number) => new Date(Date.UTC(2026, 2, 2 + n)).toISOString().slice(0, 10);

function random(seed: number) {
  let s = seed;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { below, chance: (p: number) => next() < p, pick: <T>(list: readonly T[]): T => list[below(list.length)]! };
}

async function world() {
  const { q } = await makeTestDb();
  await giveRates(q, "137.77");
  await q(`update company_settings set sift_percent = 0 where id = 1`);
  await q(`insert into suppliers (name) values ('S')`);
  await q(`insert into customers (name, customer_type) values ('C', 'Export')`);
  const ids = async (sql: string) => (await q<{ id: number }>(sql)).map((r) => r.id);
  return {
    q,
    woods: await ids(`select id from wood_types where code in ('lemon', 'mango') order by id`),
    // The kilns make neither of them.
    grades: await ids(`select id from charcoal_grades where code in ('casuarina', 'guava') order by id`),
    bag: (await ids(`select id from bag_types where weight_kg = 20 order by id limit 1`))[0]!,
    sacks: [(await savePackingItem(q, { name: "small", bagTypeId: null })).id, (await savePackingItem(q, { name: "big", bagTypeId: null })).id],
  };
}
type World = Awaited<ReturnType<typeof world>>;
/** Wood, bought charcoal or empty bags: what was typed, and how it is corrected. A kind has one price. */
type Goods = "wood" | "bags" | "sacks";
type Came = { goods: Goods; kind: number; much: number; docDate: string };

const PRICE = { wood: ["1300", "900"], bags: ["95.50", "120"], sacks: [7, 11] } as const;

function documents(w: World, { goods, kind, much, docDate }: Came) {
  const credit = { ...by, docDate, supplierId: 1, paymentMethod: "CreditOnAccount" as const };
  if (goods === "wood") {
    const args = { ...credit, woodTypeId: w.woods[kind]!, weightTons: String(much), pricePerTon: PRICE.wood[kind]!, ageUnit: "WEEKS", ageValue: 3 };
    return { post: () => postWoodDelivery(w.q, args), correct: (id: number) => correctWoodDelivery(w.q, id, args), cancel: "WoodDelivery" as const };
  }
  if (goods === "bags") {
    const args = { ...credit, gradeId: w.grades[kind]!, bagWeightKg: "20", bags: much, pricePerBag: PRICE.bags[kind]! };
    return { post: () => postCharcoalPurchase(w.q, args), correct: (id: number) => correctCharcoalPurchase(w.q, id, args), cancel: "CharcoalPurchase" as const };
  }
  const args = { ...credit, itemId: w.sacks[kind]!, quantity: much, totalAmount: String(much * PRICE.sacks[kind]!) };
  return { post: () => buyPacking(w.q, args), correct: (id: number) => correctPacking(w.q, id, args), cancel: "PackingPurchase" as const };
}

async function held(w: World, goods: Goods, kind: number): Promise<number> {
  const sql = {
    wood: `select sum(tons_remaining)::float8 as n from wood_lots where wood_type_id = ${w.woods[kind]}`,
    bags: `select sum(bags_remaining)::float8 as n from charcoal_lots where grade_id = ${w.grades[kind]}`,
    sacks: `select quantity::float8 as n from packing_items where id = ${w.sacks[kind]}`,
  }[goods];
  return (await w.q<{ n: number | null }>(sql))[0]?.n ?? 0;
}

function count(w: World, goods: Goods, kind: number, docDate: string, much: number) {
  if (goods === "wood") return settleWoodPile(w.q, { ...by, docDate, woodTypeId: w.woods[kind]!, tonsCounted: much.toFixed(1) });
  if (goods === "sacks") return countPacking(w.q, { docDate, itemId: w.sacks[kind]!, counted: much, createdBy: "test" });
  return countCharcoal(w.q, { docDate, gradeId: w.grades[kind]!, bagWeightKg: "20", counted: String(much), userId: "test", role: "Admin" });
}

type Sold = { docDate: string; kind: number; bags: number; sacks: { kind: number; much: number } | null };
const saleOf = (w: World, { docDate, kind, bags, sacks }: Sold) => ({
  ...by, docDate, customerId: 1, gradeId: w.grades[kind]!, bagWeightKg: "20", quantityBags: bags, unitPrice: "210", amountPaid: "0",
  paymentMethod: "CreditOnAccount" as const, packing: sacks ? [{ itemId: w.sacks[sacks.kind]!, quantity: sacks.much }] : [],
});

/** Why the last work was refused. */
let refusal = "";
/** One piece of work, as in the program. What is refused leaves nothing behind, and neither does a trial. */
async function done<T>(w: World, work: () => Promise<T>, trial = false): Promise<T | null> {
  await w.q("begin");
  try {
    const { value } = await letCountsStand(w.q, "test", async () => ({ value: await work() }));
    await w.q(trial ? "rollback" : "commit");
    return value;
  } catch (e) {
    await w.q("rollback");
    if (!(e instanceof PlantError)) throw e;
    refusal = e.message;
    return null;
  }
}

/** The stock, the balances, and what every month earned and lost. A correction belongs to the month it puts right. */
async function figures(w: World, together: boolean) {
  const rows = await w.q<{ of: string; v: string }>(
    `select case when a.report_class = 'balance' then '' else to_char(coalesce(e.corrects_on, e.doc_date), 'YYYY-MM ') end || l.account_code as of,
            (sum(l.debit - l.credit) * 100)::bigint::text as v
       from journal_lines l join journal_entries e on e.id = l.entry_id join accounts a on a.code = l.account_code group by 1 order by 1`,
  );
  const stock: Record<string, string> = {};
  for (const goods of ["wood", "bags", "sacks"] as const) {
    for (const kind of [0, 1]) stock[`${goods} ${kind}`] = (await held(w, goods, kind)).toFixed(3);
  }
  const money = new Map<string, bigint>();
  for (const { of, v } of rows) {
    const key = together ? of.replace(A.StockCount, A.SalesCOGS) : of;
    money.set(key, (money.get(key) ?? 0n) + BigInt(v));
  }
  return { stock, money };
}

describe("goods typed wrong, counted, and put right", () => {
  for (const seed of SEEDS) {
    it(`give the books of goods typed right (weeks ${seed})`, async () => {
      const r = random(seed);
      const [right, wrong] = [await world(), await world()];
      const told: string[] = [];
      const story = () => told.join("\n");
      type Finish = { totalBags: number; endDocDate: string };
      const runs: { ids: (number | null)[]; finished?: Finish }[] = [];
      const finish = (w: World, batchId: number, how: Finish) => finishBatch(w.q, { batchId, ...how, bagTypeId: w.bag, closedBy: "test" });
      /** What stands wrong in the second book, and how it is put right. */
      const mistakes: { what: string; fix: () => Promise<unknown>; advice?: (n: number, price: string) => Promise<unknown>; beforeSale?: boolean }[] = [];
      let closed = false;
      let advised = false;
      /** What one of the books cannot take, because of a mistake, is typed in neither of them. */
      const both = async <T>(what: string, work: (w: World, side: 0 | 1) => Promise<T>, late = false): Promise<(T | null)[] | null> => {
        if ((await done(right, () => work(right, 0), true)) == null) return null;
        if (!late && (await done(wrong, () => work(wrong, 1), true)) == null) return null;
        told.push(what);
        return [await done(right, () => work(right, 0)), late ? null : await done(wrong, () => work(wrong, 1))];
      };
      const putRight = async (n: number, today: string) => {
        const { what, fix, advice } = mistakes[n]!;
        if ((await done(wrong, async () => ((await fix()), true))) == null) {
          // Another mistake in the same goods can stand in the way. Bags that the books sold before
          // they really came keep the day that was typed. Or more bags were sold than came, and the
          // program names the price that is right on the number that was typed.
          if (today === "end" && refusal.includes("cannot have come later than that")) {
            told.push(`end: keeps its day, ${what}`);
            mistakes.splice(n, 1);
            return true;
          }
          const named = /Keep the number (\d+) and type the price ([\d.]+) instead/.exec(refusal);
          if (today !== "end" || !named || !advice) return false;
          if ((await done(wrong, async () => ((await advice(Number(named[1]), named[2]!)), true))) == null) return false;
          advised = true;
        }
        told.push(`${today}: put right, ${what}`);
        mistakes.splice(n, 1);
        return true;
      };

      for (let step = 0; step < 45; step += 1) {
        const n = Math.floor((step * 50) / 45);
        const today = dayOf(n);
        const [goods, kind] = [r.pick(["wood", "wood", "bags", "bags", "sacks"] as const), r.below(2)];
        const act = r.pick(["come", "come", "come", "use", "use", "use", "use", "finish", "count", "count", "right"]);
        if (!closed && today > "2026-04-05") {
          // What was not typed at all cannot be typed in a closed month any more. Another mistake can stand in the way.
          const late = () => mistakes.filter((m) => m.what.includes("late")).map((m) => m.what);
          for (let turn = 0; late().length && turn < 9; turn += 1) {
            for (let i = mistakes.length - 1; i >= 0; i -= 1) if (turn || mistakes[i]!.what.includes("late")) await putRight(i, today);
          }
          assert.deepEqual(late(), [], `${refusal}\n${story()}`);
          for (const w of [right, wrong]) {
            const [march] = await w.q<{ id: number }>(`select id from fiscal_periods where code = '2026-03'`);
            await closePeriod(w.q, { periodId: march!.id, closedBy: "test" });
          }
          closed = true;
          told.push("March is closed");
        }
        const first = closed ? "2026-04-01" : "2026-03-02";
        const other = dayOf(Math.max(0, n - 1 - r.below(5)));
        const earlier = other < first ? first : other;
        if (act === "come") {
          const much = goods === "wood" ? 4 + r.below(80) / 10 : 20 + r.below(80);
          const truth: Came = { goods, kind, much, docDate: today };
          const slip = r.pick(["none", "none", "much", "much", "kind", "day", "twice", "late"]);
          const typed: Came = {
            ...truth,
            ...(slip === "much" ? { much: Math.max(1, goods === "wood" ? much + r.below(9) / 2 - 1 : much + r.below(40) - 10) } : {}),
            ...(slip === "kind" ? { kind: 1 - kind } : {}),
            ...(slip === "day" ? { docDate: earlier } : {}),
          };
          const what = `${JSON.stringify(truth)}, ${slip} ${JSON.stringify(typed)}`;
          const papers = await both(`${today}: ${what}`, (w, side) => documents(w, side ? typed : truth).post(), slip === "late");
          if (!papers || slip === "none") continue;
          const paper = documents(wrong, truth);
          const id = papers[1]?.id ?? 0;
          if (slip === "late") mistakes.push({ what, fix: () => paper.post() });
          else if (slip === "twice") {
            const second = await done(wrong, () => paper.post());
            mistakes.push({
              what, beforeSale: goods === "bags",
              fix: () => cancelDocument(wrong.q, { kind: paper.cancel, id: second!.id, createdBy: "test", reason: "typed twice" }),
            });
          } else {
            mistakes.push({
              // Bags that were sold keep their kind, so he sees this one before he sells any.
              what, beforeSale: goods === "bags" && slip === "kind", fix: () => paper.correct(id),
              advice: goods !== "bags" ? undefined : (bags, pricePerBag) =>
                correctCharcoalPurchase(wrong.q, id, {
                  ...by, docDate: truth.docDate, supplierId: 1, gradeId: wrong.grades[kind]!, bagWeightKg: "20", bags, pricePerBag,
                  paymentMethod: "CreditOnAccount",
                }),
            });
          }
        } else if (act === "count") {
          const off = r.chance(0.4) ? 0 : r.below(5) * (r.chance(0.8) ? -1 : 1) * (goods === "wood" ? 0.1 : 1);
          const much = Math.max(0, (await held(right, goods, kind)) + off);
          await both(`${today}: ${goods} ${kind} counted, ${much.toFixed(1)}`, async (w) => (await count(w, goods, kind, today, much)) != null);
        } else if (act === "use" && goods === "wood") {
          const tons = Math.min(await held(right, "wood", kind), 1 + r.below(40) / 10).toFixed(1);
          const chamberId = 1 + r.below(8);
          if (Number(tons) <= 0) continue;
          const truth = { chamberId, kind, tons, startDocDate: today };
          const slip = r.pick(["none", "none", "none", "none", "late", "much", "kind", "day"]);
          const typed = {
            chamberId: slip === "none" || r.chance(0.7) ? chamberId : (chamberId % 8) + 1,
            kind: slip === "kind" ? 1 - kind : kind,
            tons: slip === "much" ? (Number(tons) + r.below(20) / 10 - 0.5).toFixed(1) : tons,
            startDocDate: slip === "day" ? earlier : today,
          };
          if (Number(typed.tons) <= 0) continue;
          const loadOf = (w: World, l: typeof truth) =>
            ({ chamberId: l.chamberId, species: [{ woodTypeId: w.woods[l.kind]!, tons: l.tons }], startDocDate: l.startDocDate, createdBy: "test" });
          const what = `${JSON.stringify(truth)} burned, ${slip} ${JSON.stringify(typed)}`;
          const papers = await both(`${today}: ${what}`, (w, side) => startBatch(w.q, loadOf(w, side ? typed : truth)), slip === "late");
          if (!papers) continue;
          const run: (typeof runs)[number] = { ids: papers.map((p) => p?.id ?? null) };
          runs.push(run);
          if (slip === "late") mistakes.push({ what, fix: async () => (run.ids[1] = (await startBatch(wrong.q, loadOf(wrong, truth))).id) });
          else if (slip !== "none") {
            mistakes.push({
              what,
              fix: async () => {
                const batchId = run.ids[1]!;
                if (run.finished) await reopenBatch(wrong.q, { batchId, reason: "The load was wrong", userId: "test" });
                await correctLoad(wrong.q, { ...loadOf(wrong, truth), batchId });
                if (run.finished) await finish(wrong, batchId, run.finished);
              },
            });
          }
        } else if (act === "use") {
          for (let i = mistakes.length - 1; i >= 0; i -= 1) if (mistakes[i]!.beforeSale) assert.ok(await putRight(i, today), `${refusal}\n${story()}`);
          const [bags, sacks] = [Math.min(await held(right, "bags", kind), goods === "bags" ? 1 + r.below(25) : 1), Math.min(await held(right, "sacks", kind), 1 + r.below(25))];
          if (bags < 1) continue;
          const truth: Sold = { docDate: today, kind, bags, sacks: goods === "sacks" && sacks >= 1 ? { kind, much: sacks } : null };
          const slip = r.pick(["none", "none", "none", "none", "much", "late", "twice"]);
          const typed = slip === "much" ? { ...truth, bags: bags + r.below(9) - 3 } : truth;
          if (typed.bags < 1) continue;
          const what = `${JSON.stringify(truth)} sold, ${slip} ${typed.bags}`;
          const papers = await both(`${today}: ${what}`, (w, side) => postSale(w.q, saleOf(w, side ? typed : truth)), slip === "late");
          if (!papers || slip === "none") continue;
          const id = papers[1]?.id ?? 0;
          if (slip === "late") mistakes.push({ what, fix: () => postSale(wrong.q, saleOf(wrong, truth)) });
          else if (slip === "much") mistakes.push({ what, fix: () => correctSale(wrong.q, id, saleOf(wrong, truth)) });
          else {
            const second = await done(wrong, () => postSale(wrong.q, saleOf(wrong, truth)));
            if (second) mistakes.push({ what, fix: () => cancelDocument(wrong.q, { kind: "Sale", id: second.id, createdBy: "test", reason: "typed twice" }) });
          }
        } else if (act === "finish") {
          const run = r.pick(runs.filter((x) => !x.finished && x.ids[1] != null));
          if (!run) continue;
          const how = { totalBags: 10 + r.below(60), endDocDate: today };
          if (await both(`${today}: run ${run.ids[0]} finished`, (w, side) => finish(w, run.ids[side]!, how))) run.finished = how;
        } else if (act === "right" && mistakes.length) await putRight(r.below(mistakes.length), today);
      }
      for (let turn = 0; mistakes.length && turn < 9; turn += 1) {
        for (let n = mistakes.length - 1; n >= 0; n -= 1) await putRight(n, "end");
      }
      if (process.env.COUNTED_RIGHT_TELL) console.log(story());
      assert.deepEqual(mistakes.map((m) => m.what), [], `${refusal}\n${story()}`);
      assert.deepEqual((await oldCounts(wrong.q)).map((c) => `${c.name.en}, ${c.day}, ${c.gap}`), [], story());

      // Bags that never came stay missing, and the ones that were sold cost as much less.
      const [a, b] = [await figures(right, advised), await figures(wrong, advised)];
      assert.deepEqual(b.stock, a.stock, story());
      const off = [...new Set([...a.money.keys(), ...b.money.keys()])].sort().flatMap((key) => {
        const [should, is] = [a.money.get(key) ?? 0n, b.money.get(key) ?? 0n];
        const gap = should > is ? should - is : is - should;
        return gap > ROUNDING ? [`${key}: ${is} instead of ${should}`] : [];
      });
      assert.deepEqual(off, [], story());
      assert.deepEqual((await runStructuralChecks(wrong.q)).filter((c) => !c.ok), []);
      await assertBooksSurviveBackup(wrong.q);
    });
  }
});
