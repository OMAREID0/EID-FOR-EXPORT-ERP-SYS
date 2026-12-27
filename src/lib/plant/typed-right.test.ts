/**
 * The same two months are typed twice. In one book every price is right from the start. In the
 * other one, a price of March is typed wrong and corrected later. The money must end in the same
 * places and in the same months. Then the same again, corrected after March was closed: March
 * stays as it is, and April's own work must not carry the mistake.
 * TYPED_RIGHT_SEEDS makes it run longer, and TYPED_RIGHT_TELL prints the steps.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { centerPnl } from "./center-pnl.ts";
import { PlantError } from "./errors.ts";
import { runStructuralChecks } from "./invariants.ts";
import { closePeriod } from "./periods.ts";
import {
  addPurchaseCost,
  buyPacking,
  cancelDocument,
  cancelLoad,
  correctCharcoalPurchase,
  correctPacking,
  correctPlain,
  correctWoodDelivery,
  countCharcoal,
  countPacking,
  createContainer,
  finishBatch,
  postCharcoalPurchase,
  postExportInvoice,
  postLaborLog,
  postOpening,
  postSale,
  postSortingOrder,
  postWoodDelivery,
  reopenBatch,
  savePackingItem,
  settleWoodPile,
  shipContainer,
  startLine,
  unshipContainer,
} from "./posting.ts";
import { saveRate } from "./rates.ts";
import { giveRates, makeTestDb } from "./test-db.ts";
import { WALLETS, walletAccount } from "./types.ts";

const SEEDS = (process.env.TYPED_RIGHT_SEEDS ?? "1,2,3").split(",").map(Number);
/** Every document rounds to a piastre, so a few of them may lie on the other side. */
const ROUNDING = 40n;

function random(seed: number) {
  let s = seed;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { below, pick: <T>(list: readonly T[]): T => list[below(list.length)]! };
}

const by = { createdBy: "test", notes: "" };
const march = { from: "2026-03-01", to: "2026-03-31" };
const april = { from: "2026-04-01", to: "2026-04-30" };
const dayOf = (n: number) => new Date(Date.UTC(2026, 2, 2 + n)).toISOString().slice(0, 10);

async function world() {
  const { q } = await makeTestDb();
  await giveRates(q, "137.77");
  await saveRate(q, { kind: "Overhead", key: "", fromDate: "2026-03-01", value: "33.333333", createdBy: "test" });
  await q(`update company_settings set sift_percent = 0 where id = 1`);
  for (const wallet of WALLETS) {
    await postOpening(q, {
      partyType: wallet, partyId: null, accountCode: walletAccount(wallet), docDate: "2026-03-01",
      amount: 9_000_000_00n, direction: "Debit", createdBy: "test",
    });
  }
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  return {
    q,
    supplier: await id(`insert into suppliers (name) values ('S') returning id`),
    buyer: await id(`insert into customers (name, customer_type) values ('B', 'Export') returning id`),
    worker: await id(`insert into workers (name, base_daily_rate) values ('W', 211.11) returning id`),
    item: (await savePackingItem(q, { name: "sack", bagTypeId: null })).id,
    lemon: await id(`select id from wood_types where code = 'lemon'`),
    raw: await id(`select id from charcoal_grades where code = 'lemon'`),
    natural: await id(`select id from charcoal_grades where code = 'natural'`),
    bag: await id(`select id from bag_types where weight_kg = 20 order by id limit 1`),
  };
}
type World = Awaited<ReturnType<typeof world>>;

type Typed = { id: number };
/** A document with a price. `wrong` is what was typed by mistake, and `correct` puts the right one in its place. */
type Priced = {
  right: (w: World) => Promise<Typed>;
  wrong: (w: World) => Promise<Typed>;
  correct: (w: World, id: number) => Promise<unknown>;
};
type Step = { name: string; day: number; act: (w: World) => Promise<unknown>; priced?: Priced };

/** The row a number points at, among the ones that stand at that moment. */
async function nth(w: World, sql: string, n: number): Promise<number | undefined> {
  const rows = await w.q<{ id: number }>(sql);
  return rows.length ? rows[n % rows.length]!.id : undefined;
}
const OPEN_RUNS = `select id from production_batches where status <> 'Closed' order by id`;

function plan(seed: number): { steps: Step[]; target: number; fixAt: number } {
  const r = random(seed);
  const steps: Step[] = [];
  const add = (name: string, day: number, act: Step["act"]) => steps.push({ name, day, act });
  const priced = (name: string, day: number, p: Priced) => steps.push({ name, day, act: p.right, priced: p });
  const money = (from: number, to: number) => (from + r.below((to - from) * 100) / 100).toFixed(2);
  // The oldest wood burns first, so no two trucks bring wood that was cut on the same day.
  const cutDays = new Set<number>();
  const purchases: string[] = [];

  const deliver = (day: number) => {
    const args = (w: World, pricePerTon: string, unloadingCost: string) => ({
      ...by, docDate: dayOf(day), supplierId: w.supplier, woodTypeId: w.lemon, weightTons: tons, pricePerTon, ageUnit: "DAYS",
      ageValue: age, unloadingCost, unloadingMethod: "CreditOnAccount" as const,
    });
    const tons = (5 + r.below(150_000) / 10_000).toFixed(4);
    const [price, unloading, badPrice, badUnloading] = [money(800, 1700), money(0, 400), money(100, 9000), money(0, 900)];
    let age = r.below(60);
    while (cutDays.has(day - age)) age += 1;
    cutDays.add(day - age);
    priced("deliver", day, {
      right: (w) => postWoodDelivery(w.q, args(w, price, unloading)),
      wrong: (w) => postWoodDelivery(w.q, args(w, badPrice, badUnloading)),
      correct: (w, id) => correctWoodDelivery(w.q, id, args(w, price, unloading)),
    });
  };
  const buy = (day: number) => {
    const [price, badPrice, bags] = [money(60, 150), money(1, 900), 10 + r.below(80)];
    const name = `purchase ${purchases.length + 1}`;
    purchases.push(name);
    const args = (w: World, pricePerBag: string) => ({
      createdBy: "test", notes: name, docDate: dayOf(day), supplierId: w.supplier, gradeId: w.raw, bagWeightKg: "20", bags,
      pricePerBag, paymentMethod: "CreditOnAccount" as const,
    });
    priced("buy", day, {
      right: (w) => postCharcoalPurchase(w.q, args(w, price)),
      wrong: (w) => postCharcoalPurchase(w.q, args(w, badPrice)),
      correct: (w, id) => correctCharcoalPurchase(w.q, id, args(w, price)),
    });
  };
  const buySacks = (day: number) => {
    const [total, badTotal, quantity] = [money(200, 900), money(1, 9000), 50 + r.below(150)];
    const args = (w: World, totalAmount: string) => ({
      ...by, docDate: dayOf(day), itemId: w.item, quantity, totalAmount, paymentMethod: "CreditOnAccount" as const, supplierId: w.supplier,
    });
    priced("sacks", day, {
      right: (w) => buyPacking(w.q, args(w, total)),
      wrong: (w) => buyPacking(w.q, args(w, badTotal)),
      correct: (w, id) => correctPacking(w.q, id, args(w, total)),
    });
  };
  const truck = (day: number) => {
    const [amount, badAmount, name] = [money(10, 300), money(10, 3000), r.pick(purchases)];
    const args = async (w: World, value: string) => {
      const [purchase] = await w.q<{ id: number }>(`select id from charcoal_purchases where notes = $1 and reversed_on is null`, [name]);
      return {
        purchaseId: purchase!.id, docDate: dayOf(day), amount: value, paymentMethod: "CreditOnAccount" as const,
        description: "", createdBy: "test",
      };
    };
    priced("truck", day, {
      right: async (w) => addPurchaseCost(w.q, await args(w, amount)),
      wrong: async (w) => addPurchaseCost(w.q, await args(w, badAmount)),
      correct: async (w, id) => correctPlain(w.q, "PurchaseCost", id, await args(w, amount), addPurchaseCost),
    });
  };

  deliver(0);
  deliver(1);
  buy(1);
  buySacks(1);
  for (let i = 0; i < 26; i += 1) {
    const day = 2 + i * 2;
    const docDate = dayOf(day);
    const [a, c, d] = [r.below(1000), r.below(1000), 1 + r.below(8)];
    const kind = r.pick([
      "deliver", "buy", "sacks", "truck", "load", "load", "load", "finish", "finish", "finish", "countWood", "countStore",
      "countSacks", "sell", "sell", "sellKilos", "unsell", "reopen", "wage", "wage", "unload", "sort", "sort", "unsort", "ship",
      "ship", "invoice", "unship",
    ]);
    const sacks = async (w: World, most: number) => {
      const [item] = await w.q<{ n: number }>(`select quantity as n from packing_items where id = $1`, [w.item]);
      const quantity = Math.min(item!.n, c % most);
      return quantity > 0 ? [{ itemId: w.item, quantity }] : [];
    };
    if (kind === "deliver") deliver(day);
    else if (kind === "buy") buy(day);
    else if (kind === "sacks") buySacks(day);
    else if (kind === "truck") truck(day);
    else if (kind === "load") {
      add(kind, day, (w) => startLine(w.q, {
        chamberIds: [d], species: [{ woodTypeId: w.lemon, tons: (1 + a / 150).toFixed(4) }], startDocDate: docDate, createdBy: "test",
      }));
    } else if (kind === "finish") {
      add(kind, day, async (w) => {
        const batchId = await nth(w, OPEN_RUNS, a);
        return batchId && finishBatch(w.q, {
          batchId, totalBags: 10 + (c % 90), bagTypeId: w.bag, endDocDate: docDate, closedBy: "test", packing: await sacks(w, 90),
        });
      });
    } else if (kind === "countWood") {
      add(kind, day, async (w) => {
        const [pile] = await w.q<{ t: number }>(`select coalesce(sum(tons_remaining), 0)::float8 as t from wood_lots`);
        const tonsCounted = Math.max(0, pile!.t + (a / 1000 - 0.6) * 4).toFixed(4);
        return settleWoodPile(w.q, { ...by, docDate, woodTypeId: w.lemon, tonsCounted });
      });
    } else if (kind === "countStore") {
      add(kind, day, async (w) => {
        const [store] = await w.q<{ n: number }>(`select coalesce(sum(bags_remaining), 0)::float8 as n from charcoal_lots where grade_id = $1`, [w.raw]);
        const counted = String(Math.max(0, store!.n + (a % 21) - 12));
        return countCharcoal(w.q, { docDate, gradeId: w.raw, bagWeightKg: "20", counted, userId: "test", role: "Admin" });
      });
    } else if (kind === "countSacks") {
      add(kind, day, async (w) => {
        const [item] = await w.q<{ n: number }>(`select quantity as n from packing_items where id = $1`, [w.item]);
        return countPacking(w.q, { docDate, itemId: w.item, counted: Math.max(0, item!.n + (a % 21) - 12), createdBy: "test" });
      });
    } else if (kind === "sell" || kind === "sellKilos") {
      add(kind, day, async (w) => postSale(w.q, {
        ...by, docDate, customerId: w.buyer, amountPaid: "0", paymentMethod: "CreditOnAccount", packing: await sacks(w, 30),
        ...(kind === "sell"
          ? { gradeId: w.raw, bagWeightKg: "20", quantityBags: 1 + (a % 45), unitPrice: "200" }
          : { gradeId: w.natural, bagWeightKg: "1", quantityBags: 10 + (a % 400), unitPrice: "17" }),
      }));
    } else if (kind === "unsell") {
      add(kind, day, async (w) => {
        const id = await nth(w, `select id from sales_transactions where reversed_on is null order by id`, a);
        return id && cancelDocument(w.q, { kind: "Sale", id, createdBy: "test", reason: "" });
      });
    } else if (kind === "reopen") {
      add(kind, day, async (w) => {
        const batchId = await nth(w, `select id from production_batches where status = 'Closed' order by id`, a);
        return batchId && reopenBatch(w.q, { batchId, reason: "x", userId: "test" });
      });
    } else if (kind === "wage") {
      add(kind, day, async (w) => {
        const run = await nth(w, OPEN_RUNS, a);
        const kinds = [run ? { kind: "Kiln" as const, id: run } : { kind: "General" as const }, { kind: "Sorting" as const }, { kind: "Line" as const, id: 1 }];
        return postLaborLog(w.q, { ...by, docDate, workerId: w.worker, attendance: "Full", targets: [kinds[c % 3]!] });
      });
    } else if (kind === "unload") {
      add(kind, day, async (w) => {
        const batchId = await nth(w, OPEN_RUNS, a);
        return batchId && cancelLoad(w.q, { batchId, userId: "test" });
      });
    } else if (kind === "sort") {
      add(kind, day, async (w) => {
        const lots = await w.q<{ id: number; bags: number; kg: number }>(
          `select id, bags_remaining::float8 as bags, (tons_original * 1000 / bags_original)::float8 as kg
             from charcoal_lots where bags_remaining > 0 and grade_id = $1 order by id`,
          [w.raw],
        );
        const lot = lots[a % Math.max(1, lots.length)];
        if (!lot) return undefined;
        const bags = c % 2 ? lot.bags : Math.ceil(lot.bags / 2);
        const part = (share: number) => (bags * lot.kg * share).toFixed(3);
        const kilos = { natural: part(0.8), dars: part(0.1), sinn: "0", turaab: part(0.1) };
        return postSortingOrder(w.q, { ...by, docDate, inputs: [{ lotId: lot.id, bags }], kilos });
      });
    } else if (kind === "unsort") {
      add(kind, day, async (w) => {
        const id = await nth(w, `select id from preparation_batches where status = 'Closed' order by id`, a);
        return id && cancelDocument(w.q, { kind: "Sorting", id, createdBy: "test", reason: "" });
      });
    } else if (kind === "ship") {
      add(kind, day, async (w) => {
        const box = await createContainer(w.q, {
          ...by, customerId: w.buyer, docDate, containerNo: "", containerType: "20'", sealNo: "", booking: "", vesselBl: "",
          loadingPort: "", dischargePort: "", incoterm: "FOB", laborNotes: "",
          lines: [{ packSizeKg: "5", bags: 1 + (a % 60), unitPrice: "90" }],
        });
        return shipContainer(w.q, { shipmentId: box.id, shipDate: docDate, createdBy: "test" });
      });
    } else if (kind === "invoice") {
      add(kind, day, async (w) => {
        const shipmentId = await nth(
          w,
          `select e.id from export_shipments e where e.status = 'Shipped'
              and not exists (select 1 from export_invoices i where i.shipment_id = e.id and i.reversed_on is null) order by e.id`,
          a,
        );
        return shipmentId && postExportInvoice(w.q, { shipmentId, docDate, createdBy: "test" });
      });
    } else {
      add(kind, day, async (w) => {
        const shipmentId = await nth(w, `select id from export_shipments where status = 'Shipped' order by id`, a);
        return shipmentId && unshipContainer(w.q, { shipmentId, createdBy: "test" });
      });
    }
  }
  const marchSteps = steps.map((s, i) => (s.priced && s.day < 30 ? i : -1)).filter((i) => i >= 0);
  const target = r.pick(marchSteps);
  return { steps, target, fixAt: target + 1 + r.below(steps.length - target) };
}

async function play(seed: number, how: { mistake: boolean; closeMarch: boolean }) {
  const { steps, target, fixAt } = plan(seed);
  const w = await world();
  const log: string[] = [];
  let document = 0;
  let marchAtClose: unknown;
  const firstOfApril = steps.findIndex((s) => s.day >= 30);
  const fixBefore = how.closeMarch ? Math.max(fixAt, firstOfApril) : fixAt;
  const fix = async (i: number) => {
    if (how.mistake && i === fixBefore) await steps[target]!.priced!.correct(w, document);
  };
  for (const [i, step] of steps.entries()) {
    if (how.closeMarch && i === firstOfApril) {
      marchAtClose = await centerPnl(w.q, march);
      const [period] = await w.q<{ id: number }>(`select id from fiscal_periods where code = '2026-03'`);
      await closePeriod(w.q, { periodId: period!.id, mode: "HardClosed", closedBy: "test" });
    }
    await fix(i);
    await w.q("begin");
    try {
      const done = await (how.mistake && i === target ? step.priced!.wrong(w) : step.act(w));
      if (i === target) document = (done as Typed).id;
      await w.q("commit");
      log.push(done ? step.name : `(${step.name})`);
    } catch (e) {
      await w.q("rollback");
      if (!(e instanceof PlantError)) throw e;
      log.push(`${step.name}: ${e.code}`);
    }
  }
  await fix(steps.length);
  assert.deepEqual((await runStructuralChecks(w.q)).filter((c) => !c.ok), []);
  if (how.closeMarch) assert.deepEqual(await centerPnl(w.q, march), marchAtClose, "March stays as it was closed");

  const accounts = await w.q<{ code: string; v: string }>(
    `select account_code as code, (sum(debit - credit) * 100)::bigint::text as v from journal_lines group by 1 order by 1`,
  );
  const ownWork = async (range: typeof march) => {
    const c = await centerPnl(w.q, range);
    return { factory: c.factory.profit, trading: c.trading.profit, unsold: c.internalChange, company: c.company };
  };
  return {
    log,
    typo: steps[target]!.name,
    march: await ownWork(march),
    april: await ownWork(april),
    accounts: Object.fromEntries(accounts.map((a) => [a.code, BigInt(a.v)])),
  };
}

function assertClose(got: Record<string, bigint>, want: Record<string, bigint>, about: string) {
  const off = Object.keys({ ...got, ...want }).filter((k) => {
    const gap = (got[k] ?? 0n) - (want[k] ?? 0n);
    return gap > ROUNDING || gap < -ROUNDING;
  });
  assert.deepEqual(off.map((k) => `${k}: ${got[k] ?? 0n} instead of ${want[k] ?? 0n}`), [], about);
}

describe("a price put right gives the books of a price typed right", () => {
  for (const seed of SEEDS) {
    for (const closeMarch of [false, true]) {
      it(`in the random months ${seed}${closeMarch ? ", after March was closed" : ""}`, async () => {
        const right = await play(seed, { mistake: false, closeMarch });
        const fixed = await play(seed, { mistake: true, closeMarch });
        if (process.env.TYPED_RIGHT_TELL) console.log(`${seed}, wrong ${right.typo}: ${right.log.join(", ")}`);
        assert.deepEqual(fixed.log, right.log);
        assertClose(fixed.accounts, right.accounts, `accounts, wrong ${right.typo}`);
        assertClose(fixed.april, right.april, `April, wrong ${right.typo}`);
        if (!closeMarch) assertClose(fixed.march, right.march, `March, wrong ${right.typo}`);
      });
    }
  }
});
