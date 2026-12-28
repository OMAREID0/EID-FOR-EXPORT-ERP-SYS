/**
 * The same random weeks twice. In one book every truck and purchase is typed right. In the other
 * one some are typed wrong: another weight or number, another kind, another day, or twice. Both are
 * counted with the same numbers. When the mistakes are put right, stock and money must be the same,
 * whatever was burned, sold, counted or closed since.
 * COUNTED_RIGHT_SEEDS makes it run longer, and COUNTED_RIGHT_TELL prints the steps.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { companyPnl } from "./company-pnl.ts";
import { PlantError } from "./errors.ts";
import { runStructuralChecks } from "./invariants.ts";
import { oldCounts } from "./old-counts.ts";
import { closePeriod } from "./periods.ts";
import {
  buyPacking,
  cancelDocument,
  correctCharcoalPurchase,
  correctPacking,
  correctWoodDelivery,
  countCharcoal,
  countPacking,
  finishBatch,
  postCharcoalPurchase,
  postSale,
  postWoodDelivery,
  savePackingItem,
  settleWoodPile,
  startLine,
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

/** Why the last work was refused. */
let refusal = "";
/** Refused work leaves nothing behind, as in the program. */
async function done<T>(w: World, work: () => Promise<T>): Promise<T | null> {
  await w.q("begin");
  try {
    const value = await work();
    await w.q("commit");
    return value;
  } catch (e) {
    await w.q("rollback");
    if (!(e instanceof PlantError)) throw e;
    refusal = e.message;
    return null;
  }
}

async function figures(w: World) {
  const accounts = await w.q<{ code: string; v: string }>(
    `select account_code as code, (sum(debit - credit) * 100)::bigint::text as v from journal_lines group by 1 order by 1`,
  );
  const stock: Record<string, string> = {};
  for (const goods of ["wood", "bags", "sacks"] as const) {
    for (const kind of [0, 1]) stock[`${goods} ${kind}`] = (await held(w, goods, kind)).toFixed(3);
  }
  return { stock, accounts: Object.fromEntries(accounts.map((a) => [a.code, BigInt(a.v)])) };
}

describe("goods typed wrong, counted, and put right", () => {
  for (const seed of SEEDS) {
    it(`give the books of goods typed right (weeks ${seed})`, async () => {
      const r = random(seed);
      const [right, wrong] = [await world(), await world()];
      const told: string[] = [];
      const runs: { ids: [number, number]; open: boolean }[] = [];
      /** What stands wrong in the second book, and its numbers there. */
      const mistakes: { truth: Came; ids: number[]; beforeSale: boolean }[] = [];
      let closed = false;
      let advised = false;
      const both = async (name: string, work: (w: World, side: 0 | 1) => Promise<unknown>) => {
        // What the second book cannot take because of its mistakes is typed in neither of them.
        await wrong.q("begin");
        const fits = await work(wrong, 1).catch((e: unknown) => (e instanceof PlantError ? null : Promise.reject(e)));
        await wrong.q("rollback");
        if (fits == null) return null;
        const values = [await done(right, () => work(right, 0)), await done(wrong, () => work(wrong, 1))];
        assert.equal(values[0] == null, values[1] == null, `${name}: only one of the books took it\n${told.join("\n")}`);
        if (values[0] != null) told.push(name);
        return values[0] == null ? null : (values as [unknown, unknown]);
      };
      const putRight = async (n: number, today: string) => {
        const { truth, ids } = mistakes[n]!;
        const paper = documents(wrong, truth);
        const work = async () => {
          for (const id of ids.slice(1)) await cancelDocument(wrong.q, { kind: paper.cancel, id, createdBy: "test", reason: "typed twice" });
          if (ids.length === 1) await paper.correct(ids[0]!);
          return true;
        };
        if ((await done(wrong, work)) == null) {
          // Another mistake in the same goods can stand in the way. Or more bags were sold than came,
          // and the program names the price that is right on the number that was typed.
          const advice = /Keep the number (\d+) and type the price ([\d.]+) instead/.exec(refusal);
          if (today !== "end" || !advice || truth.goods !== "bags") return false;
          await correctCharcoalPurchase(wrong.q, ids[0]!, {
            ...by, docDate: truth.docDate, supplierId: 1, gradeId: wrong.grades[truth.kind]!, bagWeightKg: "20", bags: Number(advice[1]),
            pricePerBag: advice[2]!, paymentMethod: "CreditOnAccount",
          });
          advised = true;
        }
        told.push(`${today}: put right ${JSON.stringify(truth)}`);
        mistakes.splice(n, 1);
        return true;
      };

      for (let step = 0; step < 45; step += 1) {
        const n = Math.floor((step * 50) / 45);
        const today = dayOf(n);
        const [goods, kind] = [r.pick(["wood", "wood", "bags", "bags", "sacks"] as const), r.below(2)];
        const act = r.pick(["come", "come", "come", "use", "use", "use", "use", "finish", "count", "count", "right"]);
        if (!closed && today > "2026-04-05") {
          for (const w of [right, wrong]) {
            const [march] = await w.q<{ id: number }>(`select id from fiscal_periods where code = '2026-03'`);
            await closePeriod(w.q, { periodId: march!.id, closedBy: "test" });
          }
          closed = true;
          told.push("March is closed");
        }
        if (act === "come") {
          const much = goods === "wood" ? 4 + r.below(80) / 10 : 20 + r.below(80);
          const truth: Came = { goods, kind, much, docDate: today };
          const slip = r.pick(["none", "none", "much", "much", "kind", "day", "twice"]);
          const first = closed ? "2026-04-01" : "2026-03-02";
          const other = dayOf(Math.max(0, n - 1 - r.below(5)));
          const typed: Came = {
            ...truth,
            ...(slip === "much" ? { much: Math.max(1, goods === "wood" ? much + r.below(9) / 2 - 1 : much + r.below(40) - 10) } : {}),
            ...(slip === "kind" ? { kind: 1 - kind } : {}),
            ...(slip === "day" && goods !== "sacks" ? { docDate: other < first ? first : other } : {}),
          };
          const papers = await both(`${today}: ${JSON.stringify(truth)}, ${slip} ${JSON.stringify(typed)}`, (w, side) =>
            documents(w, side ? typed : truth).post());
          if (!papers || slip === "none") continue;
          const ids = [(papers[1] as { id: number }).id];
          if (slip === "twice") ids.push((await done(wrong, () => documents(wrong, truth).post()))!.id);
          // Bags that were sold keep their kind, so he sees these mistakes before he sells any.
          mistakes.push({ truth, ids, beforeSale: goods === "bags" && (slip === "kind" || slip === "twice") });
        } else if (act === "use" || act === "count") {
          const there = Math.min(await held(right, goods, kind), act === "use" ? await held(wrong, goods, kind) : Infinity);
          if (act === "count") {
            const off = r.chance(0.4) ? 0 : r.below(5) * (r.chance(0.8) ? -1 : 1) * (goods === "wood" ? 0.1 : 1);
            const much = Math.max(0, there + off);
            await both(`${today}: ${goods} ${kind} counted, ${much.toFixed(1)}`, async (w) => (await count(w, goods, kind, today, much), true));
          } else if (goods === "wood") {
            const tons = Math.min(there, 1 + r.below(40) / 10).toFixed(1);
            if (Number(tons) <= 0) continue;
            const chamberId = 1 + r.below(8);
            const ids = await both(`${today}: ${tons} tons of ${kind} in kiln ${chamberId}`, async (w) =>
              (await startLine(w.q, { chamberIds: [chamberId], species: [{ woodTypeId: w.woods[kind]!, tons }], startDocDate: today, createdBy: "test" })).ids[0]);
            if (ids) runs.push({ ids: ids as [number, number], open: true });
          } else {
            const take = Math.min(there, 1 + r.below(25));
            if (take < 1) continue;
            const bags = goods === "bags" ? take : 1;
            for (let n = mistakes.length - 1; n >= 0; n -= 1) if (mistakes[n]!.beforeSale) assert.ok(await putRight(n, today), refusal);
            if ((await held(right, "bags", kind)) < bags || (await held(wrong, "bags", kind)) < bags) continue;
            await both(`${today}: ${bags} bags of ${kind} sold, with ${goods === "sacks" ? take : 0} sacks`, (w) => postSale(w.q, {
              ...by, docDate: today, customerId: 1, gradeId: w.grades[kind]!, bagWeightKg: "20", quantityBags: bags, unitPrice: "210",
              amountPaid: "0", paymentMethod: "CreditOnAccount", packing: goods === "sacks" ? [{ itemId: w.sacks[kind]!, quantity: take }] : [],
            }));
          }
        } else if (act === "finish") {
          const run = r.pick(runs.filter((x) => x.open));
          if (!run) continue;
          const totalBags = 10 + r.below(60);
          await both(`${today}: run ${run.ids[0]} finished`, (w, side) =>
            finishBatch(w.q, { batchId: run.ids[side], totalBags, bagTypeId: w.bag, endDocDate: today, closedBy: "test" }));
          run.open = false;
        } else if (mistakes.length) await putRight(r.below(mistakes.length), today);
      }
      for (let turn = 0; mistakes.length && turn < 9; turn += 1) {
        for (let n = mistakes.length - 1; n >= 0; n -= 1) await putRight(n, "end");
      }
      if (process.env.COUNTED_RIGHT_TELL) console.log(told.join("\n"));
      assert.deepEqual(mistakes, [], `${refusal}\n${told.join("\n")}`);

      // A count that found or missed something else than the mistakes has to be typed again.
      for (const old of await oldCounts(wrong.q)) {
        const [what, id] = [old.what === "charcoal" ? "bags" : old.what === "bags" ? "sacks" : "wood", Number(old.key.split(":")[1])] as const;
        const kind = { wood: wrong.woods, bags: wrong.grades, sacks: wrong.sacks }[what].indexOf(id);
        await both(`${what} ${kind} counted again`, async (w) => (await count(w, what, kind, "2026-05-02", await held(right, what, kind)), true));
      }
      const [a, b] = [await figures(right), await figures(wrong)];
      if (advised) {
        // Bags that never came stay missing, and the ones that were sold cost as much less.
        for (const { accounts } of [a, b]) {
          accounts[A.SalesCOGS] = (accounts[A.SalesCOGS] ?? 0n) + (accounts[A.StockCount] ?? 0n);
          delete accounts[A.StockCount];
        }
      }
      assert.deepEqual(b.stock, a.stock, told.join("\n"));
      const off = Object.keys({ ...a.accounts, ...b.accounts }).filter((code) => {
        const gap = (a.accounts[code] ?? 0n) - (b.accounts[code] ?? 0n);
        return gap > ROUNDING || gap < -ROUNDING;
      });
      assert.deepEqual(off.map((code) => `${code}: ${b.accounts[code] ?? 0n} instead of ${a.accounts[code] ?? 0n}`), [], told.join("\n"));
      const profit = async (w: World) => (await companyPnl(w.q, { from: null, to: null })).netProfit;
      assert.ok((await profit(right)) - (await profit(wrong)) <= ROUNDING);
      assert.deepEqual((await runStructuralChecks(wrong.q)).filter((c) => !c.ok), []);
      await assertBooksSurviveBackup(wrong.q);
    });
  }
});
