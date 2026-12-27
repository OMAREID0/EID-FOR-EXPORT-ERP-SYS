/**
 * Types months of random work in a random order and checks the books after every document:
 * no check may fail, stock and work in progress must equal the ledger to the piastre, and
 * Factory + Trading must add up to the company in every month. A refused document must leave
 * no trace. RANDOM_BOOKS_SEEDS and RANDOM_BOOKS_STEPS make it run longer.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { centerPnl } from "./center-pnl.ts";
import { PlantError } from "./errors.ts";
import { runStructuralChecks } from "./invariants.ts";
import type { LaborTarget } from "./labor-targets.ts";
import {
  accountBalance,
  addBatchDirectCost,
  closeBatch,
  createContainer,
  deleteContainer,
  postAdjustment,
  postLaborLog,
  postOpening,
  postPayroll,
  postSale,
  postWoodDelivery,
  type Q,
  reopenBatch,
  reverseContainer,
  setBatchOutput,
  setBatchStatus,
  settleWoodPile,
  shipContainer,
  startBatch,
  workerWagesAccrued,
} from "./posting.ts";
import { saveRate } from "./rates.ts";
import { assertBooksSurviveBackup, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A, BATCH_FLOW, type BatchStatus } from "./types.ts";

const SEEDS = (process.env.RANDOM_BOOKS_SEEDS ?? "1,2").split(",").map(Number);
const STEPS = Number(process.env.RANDOM_BOOKS_STEPS ?? "70");

/** mulberry32: the same seed always types the same months. */
function random(seed: number) {
  let s = seed;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return {
    below,
    chance: (p: number) => next() < p,
    pick: <T>(list: readonly T[]): T => list[below(list.length)]!,
    money: (max: number) => (below(max * 100) / 100).toFixed(2),
    tons: (max: number) => ((1 + below(max * 10_000)) / 10_000).toFixed(4),
  };
}
type Random = ReturnType<typeof random>;

const by = { createdBy: "test", notes: "" };
const dayOf = (n: number) => new Date(Date.UTC(2026, 2, 2 + n)).toISOString().slice(0, 10);

async function world(r: Random) {
  const { q } = await makeTestDb();
  await giveRates(q, "137.77");
  await q(`update company_settings set sift_percent = $1 where id = 1`, [r.pick(["0", "15"])]);
  await saveRate(q, { kind: "Overhead", key: "", fromDate: "2026-03-01", value: "33.333333", createdBy: "test" });
  await saveRate(q, { kind: "Overhead", key: "", fromDate: "2026-04-05", value: "71.07", createdBy: "test" });
  await saveRate(q, { kind: "MarketPrice", key: "lemon:20.000", fromDate: "2026-03-20", value: "3.33", createdBy: "test" });
  await postOpening(q, {
    partyType: "Vault", partyId: null, accountCode: A.CashVault, docDate: "2026-03-01",
    amount: 9_000_000_00n, direction: "Debit", createdBy: "test",
  });
  const id = async (sql: string, args: unknown[] = []) => (await q<{ id: number }>(sql, args))[0]!.id;
  const workers = [];
  for (const name of ["a", "b", "c"]) {
    workers.push(await id(
      `insert into workers (name, base_daily_rate, night_rate) values ($1,$2,$3) returning id`,
      [name, (100 + r.below(30_000) / 100).toFixed(2), r.money(90)],
    ));
  }
  return {
    q,
    workers,
    supplier: await id(`insert into suppliers (name) values ('S') returning id`),
    buyer: await id(`insert into customers (name, customer_type) values ('C', 'Export') returning id`),
    fuel: await id(`select id from expense_categories where code = 'Fuel'`),
    woods: (await q<{ id: number }>(`select id from wood_types order by id limit 2`)).map((w) => w.id),
    grades: (await q<{ id: number }>(
      `select g.id from charcoal_grades g join wood_types w on w.code = g.code order by w.id limit 2`,
    )).map((g) => g.id),
  };
}
type World = Awaited<ReturnType<typeof world>>;

type Action = (w: World, r: Random, docDate: string) => Promise<unknown>;

const rows = <T>(q: Q, sql: string) => q<T>(sql);

async function targets(w: World, r: Random): Promise<LaborTarget[]> {
  const runs = await rows<{ id: number }>(w.q, `select id from production_batches where status <> 'Closed'`);
  const boxes = await rows<{ id: number }>(w.q, `select id from export_shipments where status = 'Preparing'`);
  const all: LaborTarget[] = [
    { kind: "General" }, { kind: "Sorting" }, { kind: "Line", id: 1 }, { kind: "Line", id: 2 },
    ...runs.map((b) => ({ kind: "Kiln" as const, id: b.id })),
    ...boxes.map((c) => ({ kind: "Container" as const, id: c.id })),
  ];
  const chosen = new Map<string, LaborTarget>();
  for (let i = 0; i <= r.below(3); i += 1) {
    const t = r.pick(all);
    chosen.set(`${t.kind}:${t.id}`, t);
  }
  return [...chosen.values()];
}

const ACTIONS: Record<string, Action> = {
  deliver: (w, r, docDate) =>
    postWoodDelivery(w.q, {
      ...by, docDate, supplierId: w.supplier, woodTypeId: r.pick(w.woods), weightTons: r.tons(20),
      pricePerTon: (500 + r.below(200_000) / 100).toFixed(2), ageUnit: "DAYS", ageValue: r.below(90),
      stage: r.pick(["Ready", "Ready", "Drying"] as const), unloadingCost: r.money(500),
      unloadingMethod: r.pick(["CashVault", "CreditOnAccount"] as const),
    }),
  load: (w, r, docDate) =>
    startBatch(w.q, {
      chamberId: 1 + r.below(8), startDocDate: docDate, createdBy: "test",
      species: (r.chance(0.4) ? w.woods : [r.pick(w.woods)]).map((woodTypeId) => ({ woodTypeId, tons: r.tons(6) })),
    }),
  countWood: (w, r) =>
    settleWoodPile(w.q, {
      ...by, docDate: "2026-06-30", woodTypeId: r.pick(w.woods), tonsCounted: r.tons(30), pricePerTon: "777.77",
    }),
  cost: async (w, r, docDate) => {
    const run = r.pick(await rows<{ id: number }>(w.q, `select id from production_batches where status <> 'Closed'`));
    return run && addBatchDirectCost(w.q, {
      batchId: run.id, categoryId: w.fuel, amount: (0.01 + r.below(90_000) / 100).toFixed(2),
      paymentMethod: r.pick(["CashVault", "CreditOnAccount"] as const), supplierId: w.supplier, docDate,
      description: "", createdBy: "test",
    });
  },
  labor: async (w, r, docDate) =>
    postLaborLog(w.q, {
      ...by, docDate, workerId: r.pick(w.workers), attendance: r.pick(["Full", "Half", "Absent"] as const),
      nightShift: r.chance(0.3), bonus: r.money(50), deduction: r.chance(0.2) ? "5.55" : "0", targets: await targets(w, r),
    }),
  laborAgain: async (w, r) => {
    const log = r.pick(await rows<{ d: string; worker_id: number }>(
      w.q, `select doc_date::text as d, worker_id from daily_labor_logs`,
    ));
    return log && postLaborLog(w.q, {
      ...by, docDate: log.d, workerId: log.worker_id, attendance: r.pick(["Full", "Half", "Absent"] as const),
      bonus: r.money(50), ...(r.chance(0.4) ? { targets: await targets(w, r) } : {}),
    });
  },
  finish: async (w, r, docDate) => {
    const run = r.pick(await rows<{ id: number; status: BatchStatus }>(
      w.q, `select id, status from production_batches where status <> 'Closed'`,
    ));
    if (!run) return;
    for (const status of BATCH_FLOW.slice(BATCH_FLOW.indexOf(run.status) + 1)) {
      if (status !== "Closed") await setBatchStatus(w.q, { batchId: run.id, status, userId: "test" });
    }
    await setBatchOutput(w.q, {
      batchId: run.id, totalBags: 1 + r.below(300), bagWeightKg: "20", averageBagKg: (18 + r.below(4000) / 1000).toFixed(3),
      endDocDate: docDate,
    });
    await closeBatch(w.q, { batchId: run.id, closedBy: "test", acceptAbnormalYield: true, endDocDate: docDate });
  },
  reopen: async (w, r, docDate) => {
    const run = r.pick(await rows<{ id: number }>(w.q, `select id from production_batches where status = 'Closed'`));
    return run && reopenBatch(w.q, { batchId: run.id, reason: "x", userId: "test", docDate });
  },
  sell: (w, r, docDate) =>
    postSale(w.q, {
      ...by, docDate, customerId: w.buyer, gradeId: r.pick(w.grades), bagWeightKg: "20", quantityBags: 1 + r.below(150),
      unitPrice: r.money(300), amountPaid: "0", paymentMethod: "CreditOnAccount",
    }),
  countBags: async (w, r, docDate) => {
    const lot = r.pick(await rows<{ id: number }>(w.q, `select id from charcoal_lots where cancelled_on is null`));
    return lot && postAdjustment(w.q, {
      docDate, lotId: lot.id, bagsDelta: r.below(21) - 10, reason: "count", userId: "test", role: "Admin",
    });
  },
  box: (w, r, docDate) =>
    createContainer(w.q, {
      ...by, customerId: w.buyer, docDate, containerNo: "", containerType: "20'", sealNo: "", booking: "", vesselBl: "",
      loadingPort: "", dischargePort: "", incoterm: "FOB", sourceBagWeightKg: "20", laborNotes: "",
      lines: [{ packSizeKg: r.pick(["5.000", "20.000"]), bags: 1 + r.below(60), unitPrice: r.money(200) }],
    }),
  ship: async (w, r, docDate) => {
    const box = r.pick(await rows<{ id: number }>(w.q, `select id from export_shipments where status = 'Preparing'`));
    return box && shipContainer(w.q, { shipmentId: box.id, shipDate: docDate, createdBy: "test" });
  },
  unship: async (w, r, docDate) => {
    const box = r.pick(await rows<{ id: number }>(w.q, `select id from export_shipments where status = 'Shipped'`));
    return box && reverseContainer(w.q, { shipmentId: box.id, docDate, userId: "test", role: "Admin" });
  },
  dropBox: async (w, r, docDate) => {
    const box = r.pick(await rows<{ id: number }>(w.q, `select id from export_shipments where status <> 'Void'`));
    return box && deleteContainer(w.q, {
      shipmentId: box.id, docDate, userId: "test", role: "Admin", reverseCosts: r.chance(0.5),
    });
  },
  pay: (w, r, docDate) =>
    postPayroll(w.q, {
      periodFrom: docDate, periodTo: docDate, workerId: r.pick(w.workers), amount: (0.01 + r.below(90_000) / 100).toFixed(2),
      paymentMethod: "CashVault", docDate, createdBy: "test", advance: true,
    }),
};

/** How often each kind of document is typed. */
const DIARY = [
  "deliver", "deliver", "load", "load", "load", "countWood", "cost", "labor", "labor", "labor", "laborAgain",
  "finish", "finish", "finish", "reopen", "sell", "sell", "countBags", "box", "ship", "unship", "dropBox", "pay",
];

async function assertExact(w: World, step: string) {
  assert.deepEqual((await runStructuralChecks(w.q)).filter((c) => !c.ok), [], step);
  const [stock] = await w.q<{ wood: string; bad: number }>(
    `select (select coalesce(sum(value_piastres), 0) from wood_lots)::text as wood,
            ((select count(*) from wood_lots
               where tons_remaining < 0 or value_piastres < 0 or (tons_remaining = 0 and value_piastres <> 0))
           + (select count(*) from charcoal_lots
               where bags_remaining < 0 or (bags_remaining = 0 and (value_piastres <> 0 or internal_piastres <> 0))))::int as bad`,
  );
  assert.equal(await accountBalance(w.q, A.WoodInventory), BigInt(stock!.wood), `${step}: wood`);
  assert.equal(stock!.bad, 0, `${step}: a lot is below zero, or empty with money left`);
  let owed = 0n;
  for (const id of w.workers) owed += await workerWagesAccrued(w.q, id);
  assert.equal(await accountBalance(w.q, A.WagesPayable), -owed, `${step}: wages`);
  for (const month of ["2026-03", "2026-04"]) {
    const c = await centerPnl(w.q, { from: `${month}-01`, to: `${month}-30` });
    assert.equal(c.factory.profit + c.trading.profit - c.admin - c.internalChange, c.company, `${step}: ${month}`);
  }
}

describe("random months", () => {
  for (const seed of SEEDS) {
    it(`stays exact after every document (seed ${seed})`, async () => {
      const r = random(seed);
      const w = await world(r);
      let posted = 0;
      for (let step = 0; step < STEPS; step += 1) {
        const action = r.pick(DIARY);
        const docDate = dayOf(Math.max(0, Math.floor((step * 55) / STEPS) + r.below(5) - 2));
        await w.q("begin");
        try {
          await ACTIONS[action]!(w, r, docDate);
          await w.q("commit");
          posted += 1;
        } catch (e) {
          await w.q("rollback");
          if (!(e instanceof PlantError)) throw new Error(`step ${step} ${action}: ${e instanceof Error ? e.stack : String(e)}`);
          continue;
        }
        await assertExact(w, `step ${step} ${action}`);
      }
      assert.ok(posted > STEPS / 2, `only ${posted} of ${STEPS} documents were accepted`);
      await assertBooksSurviveBackup(w.q);
    });
  }
});
