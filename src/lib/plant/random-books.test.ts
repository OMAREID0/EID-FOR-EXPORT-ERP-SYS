/**
 * Types months of random work in a random order and checks the books after every document:
 * no check may fail, stock and work in progress must equal the ledger to the piastre, and
 * Factory + Trading must add up to the company in every month. A refused document must leave
 * no trace. RANDOM_BOOKS_SEEDS and RANDOM_BOOKS_STEPS make it run longer, and RANDOM_BOOKS_TELL
 * prints what was accepted and what was refused.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { centerPnl } from "./center-pnl.ts";
import { containerFigures } from "./container-books.ts";
import { countDays, letCountsStand } from "./counts.ts";
import { PlantError } from "./errors.ts";
import { runStructuralChecks } from "./invariants.ts";
import type { LaborTarget } from "./labor-targets.ts";
import { correctFirstStock, postOpeningPage } from "./opening-stock.ts";
import { closePeriod } from "./periods.ts";
import {
  type AssetArgs,
  accountBalance,
  addBatchDirectCost,
  addPurchaseCost,
  buyPacking,
  cancelDocument,
  cancelLoad,
  type CorrectKind,
  correctAsset,
  correctBankFee,
  correctCharcoalPurchase,
  correctExportInvoice,
  correctLoad,
  correctPacking,
  correctPlain,
  correctSale,
  correctSorting,
  correctWoodDelivery,
  countCharcoal,
  countPacking,
  createContainer,
  disposeAsset,
  finishBatch,
  packContainerBags,
  postAsset,
  postCharcoalPurchase,
  postContainerCost,
  postCustomerPayment,
  postDepreciation,
  postExpense,
  postExportInvoice,
  postExportPayment,
  postLaborLog,
  postOpening,
  postOwnerMove,
  postPayroll,
  postRebate,
  postSale,
  postSalePayment,
  postSortingOrder,
  postSupplierPayment,
  postTransfer,
  postWoodDelivery,
  type Q,
  reopenBatch,
  savePackingItem,
  settleWoodPile,
  shipContainer,
  startLine,
  undoDisposal,
  unshipContainer,
  voidContainer,
  workerWagesAccrued,
} from "./posting.ts";
import { saveRate } from "./rates.ts";
import { assertBooksSurviveBackup, giveRates, makeTestDb } from "./test-db.ts";
import { ACCOUNTS as A, CONTAINER_COST_KINDS, type Currency, WALLETS, walletAccount } from "./types.ts";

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

/** Counts on this day come after every document. */
const LAST_DAY = "2026-06-30";
const by = { createdBy: "test", notes: "" };
const dayOf = (n: number) => new Date(Date.UTC(2026, 2, 2 + n)).toISOString().slice(0, 10);

/** What he had: two piles, a kiln that is full, raw bags, and lump by the kilo. */
async function firstDay(q: Q, r: Random) {
  const [k] = await q<Record<"wood" | "raw" | "lump" | "bag", string>>(
    `select (select min(id) from wood_types)::text as wood, (select id from charcoal_grades where code = 'natural')::text as lump,
            (select g.id from charcoal_grades g join wood_types w on w.code = g.code order by w.id limit 1)::text as raw,
            (select min(id) from bag_types where weight_kg = 20)::text as bag`,
  );
  const { wood, raw, lump, bag } = k!;
  const page = (...rows: Record<string, string>[]) => ({ book: "", page: "", rows: rows.map((row, i) => ({ key: String(i), ...row })) });
  const pile = () => ({ wood, kg: String(1000 + r.below(20_000)), price: amount(r, 4), ageUnit: "DAYS", age: String(1 + r.below(90)) });
  await q("begin");
  const done = await postOpeningPage(q, {
    docDate: "2026-03-01", createdBy: "test",
    body: {
      hadWood: page(pile(), pile()),
      hadKilns: page({ kiln: "8", wood, kg: String(1000 + r.below(5000)), price: amount(r, 4), days: "3", step: "Cooling", spent: r.money(500) }),
      hadCharcoal: page(
        { grade: raw, bag, quantity: String(1 + r.below(80)), price: amount(r, 200) },
        { grade: lump, bag: "", quantity: String(1 + r.below(900)), price: amount(r, 9) },
      ),
    },
  });
  await q("commit");
  assert.deepEqual(done.problems, []);
}

async function world(r: Random) {
  const { q } = await makeTestDb();
  await giveRates(q, "137.77");
  await saveRate(q, { kind: "Overhead", key: "", fromDate: "2026-03-01", value: "33.333333", createdBy: "test" });
  await saveRate(q, { kind: "Overhead", key: "", fromDate: "2026-04-05", value: "71.07", createdBy: "test" });
  await saveRate(q, { kind: "MarketPrice", key: "lemon:20.000", fromDate: "2026-03-20", value: "3.33", createdBy: "test" });
  for (const wallet of WALLETS) {
    await postOpening(q, {
      partyType: wallet, partyId: null, accountCode: walletAccount(wallet), docDate: "2026-03-01",
      amount: 9_000_000_00n, direction: "Debit", createdBy: "test",
    });
  }
  const id = async (sql: string, args: unknown[] = []) => (await q<{ id: number }>(sql, args))[0]!.id;
  const workers = [];
  for (const name of ["a", "b", "c"]) {
    workers.push(await id(
      `insert into workers (name, base_daily_rate, night_rate) values ($1,$2,$3) returning id`,
      [name, (100 + r.below(30_000) / 100).toFixed(2), r.money(90)],
    ));
  }
  const bags = [];
  for (const name of ["small", "big"]) bags.push((await savePackingItem(q, { name, bagTypeId: null })).id);
  await firstDay(q, r);
  await q(`update company_settings set sift_percent = $1 where id = 1`, [r.pick(["0", "15"])]);
  return {
    q,
    workers,
    bags,
    bag20: await id(`select id from bag_types where weight_kg = 20 order by id limit 1`),
    sorted: (await q<{ id: number }>(
      `select id from charcoal_grades where code in ('natural','dars','sinn','turaab') order by code = 'natural' desc, id`,
    )).map((g) => g.id),
    supplier: await id(`insert into suppliers (name) values ('S') returning id`),
    buyer: await id(`insert into customers (name, customer_type) values ('C', 'Export') returning id`),
    fuel: await id(`select id from expense_categories where code = 'Fuel'`),
    woods: (await q<{ id: number }>(`select id from wood_types order by id limit 2`)).map((w) => w.id),
    grades: (await q<{ id: number }>(
      `select g.id from charcoal_grades g join wood_types w on w.code = g.code order by w.id limit 2`,
    )).map((g) => g.id),
    dust: await id(`select id from charcoal_grades where code = 'fines'`),
  };
}
type World = Awaited<ReturnType<typeof world>>;

type Action = (w: World, r: Random, docDate: string) => Promise<unknown>;

const rows = <T>(q: Q, sql: string) => q<T>(sql);

async function targets(w: World, r: Random): Promise<LaborTarget[]> {
  const runs = await rows<{ id: number }>(w.q, `select id from production_batches where status <> 'Closed'`);
  const boxes = await rows<{ id: number }>(w.q, `select id from export_shipments where status <> 'Void'`);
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

const CASH = ["CashVault", "CreditOnAccount", "Bank"] as const;
const amount = (r: Random, max: number) => (0.01 + r.below(max * 100) / 100).toFixed(2);

/* What the owner types for each document. The same words are used to type it again. */

const delivery = (w: World, r: Random, docDate: string) => ({
  ...by, docDate, supplierId: w.supplier, woodTypeId: r.pick(w.woods), weightTons: r.tons(20),
  pricePerTon: (500 + r.below(200_000) / 100).toFixed(2), ageUnit: "DAYS", ageValue: r.below(90),
  stage: r.pick(["Ready", "Ready", "Drying"] as const), unloadingCost: r.money(500), unloadingMethod: r.pick(CASH),
});

const purchase = (w: World, r: Random, docDate: string) => {
  const sorted = r.chance(0.5);
  return {
    ...by, docDate, supplierId: w.supplier, gradeId: r.pick(sorted ? w.sorted : w.grades),
    bagWeightKg: sorted ? "1.000" : "20.000", bags: sorted ? (1 + r.below(900_000)) / 1000 : 1 + r.below(60),
    pricePerBag: amount(r, sorted ? 9 : 200), paymentMethod: r.pick(CASH),
  };
};

const costOfPurchase = (r: Random, docDate: string, purchaseId: number) => ({
  purchaseId, docDate, amount: amount(r, 300), paymentMethod: r.pick(CASH), description: "", createdBy: "test",
});

const bagsBought = (w: World, r: Random, docDate: string) => ({
  ...by, docDate, itemId: r.pick(w.bags), quantity: 1 + r.below(400), totalAmount: amount(r, 900),
  paymentMethod: r.pick(CASH), supplierId: w.supplier,
});

async function emptyBags(w: World, r: Random, most: number) {
  if (!r.chance(0.4)) return [];
  const items = await rows<{ id: number; quantity: number }>(w.q, `select id, quantity from packing_items where quantity > 0`);
  const item = r.pick(items);
  return item ? [{ itemId: item.id, quantity: Math.min(item.quantity, 1 + r.below(most)) }] : [];
}

async function sale(w: World, r: Random, docDate: string) {
  const sorted = r.chance(0.6);
  const packed = r.chance(0.7) ? { bagCount: 1 + r.below(30), averageBagKg: (4 + r.below(2000) / 1000).toFixed(3) } : {};
  return {
    ...by, docDate, customerId: w.buyer, gradeId: r.pick(sorted ? w.sorted : w.grades),
    bagWeightKg: sorted ? "1.000" : "20", quantityBags: 1 + r.below(sorted ? 300 : 90), unitPrice: r.money(sorted ? 30 : 300),
    ...(sorted ? packed : {}), channel: r.pick(["Shop", "Local", "Export"] as const),
    ...(r.chance(0.3)
      ? { amountPaid: "0.01", paymentMethod: "Mixed" as const, paidWallet: r.pick(["Vault", "Shop"] as const) }
      : { amountPaid: "0", paymentMethod: "CreditOnAccount" as const }),
    packing: await emptyBags(w, r, 20),
    costs: r.chance(0.3)
      ? [{ kind: "Transport" as const, amount: amount(r, 200), paymentMethod: r.pick(CASH), supplierId: w.supplier }]
      : [],
  };
}

const expense = (w: World, r: Random, docDate: string, batchId: number | null) => ({
  docDate, categoryId: w.fuel, amount: amount(r, 500), paymentMethod: r.pick(CASH), description: "", chamberId: null,
  batchId, createdBy: "test", supplierId: w.supplier,
});

type Box = { id: number; currency: Currency; open: string | null };

/** Containers, with what the customer still owes in the currency of each. */
const boxes = (w: World, where: string) =>
  rows<Box>(
    w.q,
    `select e.id, e.currency, (i.total_fc - (select coalesce(sum(p.amount_fc), 0) from export_payments p
                                              where p.shipment_id = e.id and p.reversed_on is null))::text as open
       from export_shipments e left join export_invoices i on i.shipment_id = e.id and i.reversed_on is null
      where ${where}`,
  );
const anyBox = async (w: World, r: Random, where = "true") => r.pick(await boxes(w, `e.status <> 'Void' and ${where}`));

const RATE: Record<Currency, number> = { USD: 50, EUR: 55, EGP: 1 };
const rateOf = (r: Random, currency: Currency) => (RATE[currency] * (0.85 + r.below(300_000) / 1_000_000)).toFixed(6);

const exportInvoice = (r: Random, docDate: string, box: Box) => ({
  shipmentId: box.id, docDate, createdBy: "test", fxRate: rateOf(r, box.currency),
  ...(r.chance(0.4) ? { pricePerTon: amount(r, 900) } : {}),
});

const receipt = (r: Random, docDate: string, box: Box) => {
  const typed = box.open && r.chance(0.4) ? box.open : amount(r, 400);
  return {
    ...by, shipmentId: box.id, docDate, amount: typed, received: (Number(typed) * Number(rateOf(r, box.currency))).toFixed(2),
    wallet: r.pick(WALLETS),
  };
};

const boxCost = (w: World, r: Random, docDate: string, shipmentId: number) => ({
  ...by, shipmentId, docDate, amount: amount(r, 400), kind: r.pick(CONTAINER_COST_KINDS), paymentMethod: r.pick(CASH),
  supplierId: w.supplier,
});

const transfer = (r: Random, docDate: string) => ({
  ...by, docDate, fromWallet: r.pick(WALLETS), toWallet: r.pick(WALLETS), amount: amount(r, 900),
});

const asset = (w: World, r: Random, docDate: string): AssetArgs => ({
  ...by, docDate, name: "Truck", center: r.pick(["Factory", "Trading"] as const), value: amount(r, 9000),
  startMonth: r.pick(["2026-02", "2026-03", "2026-04"]), lifeMonths: r.pick([null, 1, 2, 7, 60]),
  paymentMethod: r.pick([...CASH, "Owned"] as const), supplierId: w.supplier,
});

const openRun = async (w: World, r: Random) =>
  r.pick(await rows<{ id: number }>(w.q, `select id from production_batches where status <> 'Closed'`));

/** A document that still stands, of any kind that can be put right. */
async function anyDocument(w: World, r: Random) {
  const live = (kind: CorrectKind, table: string, where = "true") =>
    `select '${kind}' as kind, id, doc_date::text as doc_date from ${table} where reversed_on is null and ${where}`;
  return r.pick(await rows<{ kind: CorrectKind; id: number; doc_date: string }>(
    w.q,
    [
      live("WoodDelivery", "wood_deliveries"), live("CharcoalPurchase", "charcoal_purchases"),
      live("PurchaseCost", "purchase_costs"),
      live("PackingPurchase", "packing_purchases"), live("Sale", "sales_transactions"),
      live("SalePayment", "sale_payments", "not with_sale"), live("CustomerPayment", "customer_payments"),
      live("SupplierPayment", "supplier_payments", "purchase_id is null and packing_purchase_id is null"),
      live("Expense", "expenses_ledger"), live("RunCost", "batch_direct_costs", "source_type = 'Direct'"),
      live("Payroll", "payroll_payouts"), live("OwnerMove", "owner_moves"),
      live("ExportInvoice", "export_invoices"), live("ExportPayment", "export_payments"),
      live("ContainerCost", "export_container_costs", "payment_method <> 'Wages'"), live("Rebate", "export_rebates"),
      live("Transfer", "cash_transfers"), live("BankFee", "bank_fees"), live("Asset", "fixed_assets"),
    ].join(" union all "),
  ));
}

async function correct(w: World, r: Random, doc: { kind: CorrectKind; id: number; doc_date: string }, today: string) {
  const { q } = w;
  const docDate = r.chance(0.7) ? doc.doc_date.slice(0, 10) : today;
  const plain = { ...by, docDate, amount: amount(r, 500) };
  switch (doc.kind) {
    case "WoodDelivery": {
      const [old] = await q<{ wood: number; unit: string; value: number }>(
        `select wood_type_id as wood, age_input_unit as unit, age_input_value as value from wood_lots where delivery_id = $1 limit 1`,
        [doc.id],
      );
      const same = r.chance(0.7) && old ? { woodTypeId: old.wood, ageUnit: old.unit, ageValue: old.value } : {};
      return correctWoodDelivery(q, doc.id, { ...delivery(w, r, docDate), ...same });
    }
    case "CharcoalPurchase": {
      const [old] = await q<{ grade: number; kg: string; bags: number }>(
        `select grade_id as grade, bag_weight_kg::text as kg, bags::float8 as bags from charcoal_purchases where id = $1`,
        [doc.id],
      );
      const same = r.chance(0.7) ? { gradeId: old!.grade, bagWeightKg: old!.kg, bags: old!.bags + r.below(9) } : {};
      return correctCharcoalPurchase(q, doc.id, { ...purchase(w, r, docDate), ...same });
    }
    case "PurchaseCost": {
      const [old] = await q<{ purchase: number }>(`select purchase_id as purchase from purchase_costs where id = $1`, [doc.id]);
      return correctPlain(q, doc.kind, doc.id, costOfPurchase(r, docDate, old!.purchase), addPurchaseCost);
    }
    case "PackingPurchase":
      return correctPacking(q, doc.id, bagsBought(w, r, docDate));
    case "Sale":
      return correctSale(q, doc.id, await sale(w, r, docDate));
    case "SalePayment": {
      const [old] = await q<{ sale: number }>(`select sale_id as sale from sale_payments where id = $1`, [doc.id]);
      return correctPlain(q, doc.kind, doc.id, { ...plain, saleId: old!.sale, wallet: "Bank2" as const }, postSalePayment);
    }
    case "CustomerPayment":
      return correctPlain(q, doc.kind, doc.id, { ...plain, customerId: w.buyer, paymentMethod: "Bank" as const }, postCustomerPayment);
    case "SupplierPayment":
      return correctPlain(q, doc.kind, doc.id, { ...plain, supplierId: w.supplier, paymentMethod: "CashVault" as const }, postSupplierPayment);
    case "Expense":
      return correctPlain(q, doc.kind, doc.id, expense(w, r, docDate, null), postExpense);
    case "RunCost": {
      const [old] = await q<{ run: number }>(`select batch_id as run from batch_direct_costs where id = $1`, [doc.id]);
      const { batchId: _none, chamberId: _no, ...cost } = expense(w, r, docDate, null);
      return correctPlain(q, doc.kind, doc.id, { ...cost, batchId: old!.run }, addBatchDirectCost);
    }
    case "Payroll":
      return correctPlain(q, doc.kind, doc.id, {
        ...plain, periodFrom: docDate, periodTo: docDate, workerId: r.pick(w.workers), paymentMethod: "CashVault" as const, advance: true,
      }, postPayroll);
    case "OwnerMove":
      return correctPlain(q, doc.kind, doc.id, { ...plain, direction: "PutIn" as const, wallet: "Shop" as const }, postOwnerMove);
    case "ExportInvoice":
    case "ExportPayment":
    case "ContainerCost": {
      const table = { ExportInvoice: "export_invoices", ExportPayment: "export_payments", ContainerCost: "export_container_costs" }[doc.kind];
      const box = (await boxes(w, `e.id = (select shipment_id from ${table} where id = ${doc.id})`))[0]!;
      if (doc.kind === "ExportInvoice") return correctExportInvoice(q, doc.id, exportInvoice(r, docDate, box));
      if (doc.kind === "ExportPayment") return correctPlain(q, doc.kind, doc.id, receipt(r, docDate, box), postExportPayment);
      return correctPlain(q, doc.kind, doc.id, boxCost(w, r, docDate, box.id), postContainerCost);
    }
    case "Rebate":
      return correctPlain(q, doc.kind, doc.id, { ...plain, wallet: "Bank" as const }, postRebate);
    case "Transfer":
      return correctPlain(q, doc.kind, doc.id, transfer(r, docDate), postTransfer);
    case "BankFee":
      return correctBankFee(q, doc.id, { docDate, amount: amount(r, 20), createdBy: "test" });
    case "Asset":
      return correctAsset(q, doc.id, asset(w, r, docDate));
    default:
      return undefined;
  }
}

const ACTIONS: Record<string, Action> = {
  deliver: (w, r, docDate) => postWoodDelivery(w.q, delivery(w, r, docDate)),
  load: (w, r, docDate) => {
    const first = 1 + r.below(8);
    return startLine(w.q, {
      chamberIds: r.chance(0.3) ? [first, (first % 8) + 1] : [first], startDocDate: docDate, createdBy: "test",
      species: (r.chance(0.4) ? w.woods : [r.pick(w.woods)]).map((woodTypeId) => ({ woodTypeId, tons: r.tons(6) })),
    });
  },
  countWood: (w, r, docDate) =>
    settleWoodPile(w.q, {
      ...by, docDate: r.chance(0.5) ? docDate : LAST_DAY, woodTypeId: r.pick(w.woods), tonsCounted: r.tons(30), pricePerTon: "777.77",
    }),
  cancelLoad: async (w, r) => {
    const run = await openRun(w, r);
    return run && cancelLoad(w.q, { batchId: run.id, userId: "test" });
  },
  fixLoad: async (w, r, docDate) => {
    const run = await openRun(w, r);
    return run && correctLoad(w.q, {
      batchId: run.id, chamberId: 1 + r.below(8), startDocDate: docDate, createdBy: "test",
      species: (r.chance(0.4) ? w.woods : [r.pick(w.woods)]).map((woodTypeId) => ({ woodTypeId, tons: r.tons(6) })),
    });
  },
  cost: async (w, r, docDate) => {
    const run = await openRun(w, r);
    const { batchId: _none, chamberId: _no, ...typed } = expense(w, r, docDate, null);
    return run && addBatchDirectCost(w.q, { ...typed, batchId: run.id });
  },
  spend: async (w, r, docDate) => postExpense(w.q, expense(w, r, docDate, r.chance(0.4) ? ((await openRun(w, r))?.id ?? null) : null)),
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
      ...by, docDate: log.d.slice(0, 10), workerId: log.worker_id, attendance: r.pick(["Full", "Half", "Absent"] as const),
      bonus: r.money(50), ...(r.chance(0.2) ? { dayRate: r.money(300) } : {}), ...(r.chance(0.4) ? { targets: await targets(w, r) } : {}),
    });
  },
  finish: async (w, r, docDate) => {
    const run = await openRun(w, r);
    return run && finishBatch(w.q, {
      batchId: run.id, totalBags: 1 + r.below(300), bagTypeId: w.bag20, averageBagKg: (18 + r.below(4000) / 1000).toFixed(3),
      endDocDate: docDate, closedBy: "test", packing: await emptyBags(w, r, 90),
    });
  },
  reopen: async (w, r) => {
    const run = r.pick(await rows<{ id: number }>(w.q, `select id from production_batches where status = 'Closed'`));
    return run && reopenBatch(w.q, { batchId: run.id, reason: "x", userId: "test" });
  },
  sort: async (w, r, docDate) => {
    const lots = await rows<{ id: number; bags: number; kg: number }>(
      w.q,
      `select l.id, l.bags_remaining::float8 as bags, (l.tons_original * 1000 / l.bags_original)::float8 as kg
         from charcoal_lots l where l.bags_remaining > 0 and l.grade_id = any(array[${w.grades.join(",")}])`,
    );
    const chosen = lots.filter(() => r.chance(0.5)).slice(0, 3);
    if (!chosen.length) return undefined;
    const inputs = chosen.map((l) => ({ lotId: l.id, bags: r.chance(0.3) ? l.bags : Math.max(1, r.below(Math.floor(l.bags) + 1)) }));
    const kg = inputs.reduce((sum, i) => sum + i.bags * chosen.find((l) => l.id === i.lotId)!.kg, 0);
    const part = (share: number) => (kg * share * (0.9 + r.below(200) / 1000)).toFixed(3);
    return postSortingOrder(w.q, {
      ...by, docDate, inputs,
      kilos: { natural: part(0.8), dars: part(0.1), sinn: r.chance(0.8) ? part(0.06) : "0", turaab: part(0.04) },
    });
  },
  unsort: async (w, r) => {
    const order = r.pick(await rows<{ id: number }>(w.q, `select id from preparation_batches where status = 'Closed'`));
    return order && cancelDocument(w.q, { kind: "Sorting", id: order.id, createdBy: "test", reason: "x" });
  },
  fixSort: async (w, r, docDate) => {
    const [order] = [r.pick(await rows<{ id: number; lot: number; bags: number }>(
      w.q,
      `select b.id, i.lot_id as lot, i.bags::float8 as bags from preparation_batches b join preparation_inputs i on i.batch_id = b.id where b.status = 'Closed'`,
    ))];
    return order && correctSorting(w.q, order.id, {
      ...by, docDate, inputs: [{ lotId: order.lot, bags: Math.max(1, order.bags - r.below(3)) }],
      kilos: { natural: r.money(900), dars: r.money(90), sinn: "0", turaab: r.money(40) },
    });
  },
  sell: async (w, r, docDate) => postSale(w.q, await sale(w, r, docDate)),
  buyCharcoal: (w, r, docDate) => postCharcoalPurchase(w.q, purchase(w, r, docDate)),
  purchaseCost: async (w, r, docDate) => {
    const bought = r.pick(await rows<{ id: number }>(w.q, `select id from charcoal_purchases where reversed_on is null`));
    return bought && addPurchaseCost(w.q, costOfPurchase(r, docDate, bought.id));
  },
  buyBags: (w, r, docDate) => buyPacking(w.q, bagsBought(w, r, docDate)),
  countEmpty: (w, r, docDate) => countPacking(w.q, { docDate, itemId: r.pick(w.bags), counted: r.below(300), createdBy: "test" }),
  countStore: (w, r, docDate) => {
    const sorted = r.chance(0.6);
    return countCharcoal(w.q, {
      docDate: r.chance(0.5) ? docDate : LAST_DAY, gradeId: r.pick(sorted ? w.sorted : [...w.grades, w.dust]),
      bagWeightKg: sorted ? "1" : "20", counted: (r.below(600_000) / 1000).toFixed(3), userId: "test", role: "Admin",
    });
  },
  receive: (w, r, docDate) =>
    postCustomerPayment(w.q, { ...by, docDate, customerId: w.buyer, amount: amount(r, 300), paymentMethod: "Shop" }),
  paySale: async (w, r, docDate) => {
    const open = r.pick(await rows<{ id: number }>(
      w.q, `select id from sales_transactions where reversed_on is null and amount_paid < revenue`,
    ));
    return open && postSalePayment(w.q, { ...by, docDate, saleId: open.id, amount: amount(r, 200), wallet: "Bank" });
  },
  paySupplier: (w, r, docDate) =>
    postSupplierPayment(w.q, { ...by, docDate, supplierId: w.supplier, amount: amount(r, 900), paymentMethod: "CashVault" }),
  owner: (w, r, docDate) =>
    postOwnerMove(w.q, { ...by, docDate, direction: r.pick(["Took", "PutIn"] as const), wallet: r.pick(["Vault", "Shop"] as const), amount: amount(r, 400) }),
  correct: async (w, r, docDate) => {
    const doc = await anyDocument(w, r);
    return doc && correct(w, r, doc, docDate);
  },
  correctFirstDay: async (w, r) => {
    const had = r.pick(await rows<{ id: number; wood: boolean }>(
      w.q, `select id, kind = 'Wood' as wood from opening_items where kind in ('Wood', 'Charcoal') and reversed_on is null`,
    ));
    return had && correctFirstStock(w.q, {
      id: had.id, quantity: String(1 + r.below(had.wood ? 30_000 : 900)), price: amount(r, had.wood ? 4 : 100), createdBy: "test",
    });
  },
  cancel: async (w, r) => {
    const doc = await anyDocument(w, r);
    return doc && cancelDocument(w.q, { kind: doc.kind, id: doc.id, createdBy: "test", reason: "" });
  },
  box: (w, r, docDate) =>
    createContainer(w.q, {
      ...by, customerId: w.buyer, docDate, containerNo: "", containerType: "20'", sealNo: "", booking: "", vesselBl: "",
      loadingPort: "", dischargePort: "", incoterm: "FOB", laborNotes: "", currency: r.pick(["USD", "EUR", "EGP"] as const),
      lines: [
        { packSizeKg: r.pick(["5.000", "2.500"]), bags: 1 + r.below(60), unitPrice: r.money(200) },
        ...(r.chance(0.3) ? [{ packSizeKg: "10.000", bags: 1 + r.below(4), unitPrice: "9.99", gradeId: w.sorted[1 + r.below(3)] }] : []),
      ],
    }),
  boxBags: async (w, r, docDate) => {
    const box = await anyBox(w, r);
    const uses = await emptyBags(w, r, 60);
    return box && uses.length ? packContainerBags(w.q, { ...by, shipmentId: box.id, docDate, uses }) : undefined;
  },
  ship: async (w, r, docDate) => {
    const box = r.pick(await rows<{ id: number }>(w.q, `select id from export_shipments where status = 'Preparing'`));
    return box && shipContainer(w.q, { shipmentId: box.id, shipDate: docDate, createdBy: "test" });
  },
  unship: async (w, r) => {
    const box = r.pick(await rows<{ id: number }>(w.q, `select id from export_shipments where status = 'Shipped'`));
    return box && unshipContainer(w.q, { shipmentId: box.id, createdBy: "test" });
  },
  dropBox: async (w, r, docDate) => {
    const box = await anyBox(w, r);
    return box && voidContainer(w.q, {
      shipmentId: box.id, docDate, createdBy: "test", keepCosts: r.chance(0.5), refund: true,
    });
  },
  invoiceBox: async (w, r, docDate) => {
    const box = await anyBox(w, r, "e.status = 'Shipped' and i.id is null");
    return box && postExportInvoice(w.q, exportInvoice(r, docDate, box));
  },
  payBox: async (w, r, docDate) => {
    const box = await anyBox(w, r, r.chance(0.3) ? "i.id is null" : "i.id is not null");
    return box && postExportPayment(w.q, receipt(r, docDate, box));
  },
  boxCost: async (w, r, docDate) => {
    const box = await anyBox(w, r);
    return box && postContainerCost(w.q, boxCost(w, r, docDate, box.id));
  },
  rebate: async (w, r, docDate) => {
    const box = r.chance(0.7) ? await anyBox(w, r, "e.status = 'Shipped'") : null;
    return postRebate(w.q, { ...by, docDate, shipmentId: box?.id ?? null, amount: amount(r, 200), wallet: r.pick(WALLETS) });
  },
  transfer: (w, r, docDate) => postTransfer(w.q, transfer(r, docDate)),
  asset: (w, r, docDate) => postAsset(w.q, asset(w, r, docDate)),
  assetOut: async (w, r, docDate) => {
    const old = r.pick(await rows<{ id: number }>(w.q, `select id from fixed_assets where reversed_on is null and disposed_on is null`));
    return old && disposeAsset(w.q, { id: old.id, docDate, amount: r.chance(0.5) ? amount(r, 5000) : "", wallet: "Vault", createdBy: "test" });
  },
  assetBack: async (w, r) => {
    const old = r.pick(await rows<{ id: number }>(w.q, `select id from fixed_assets where disposed_on is not null`));
    return old && undoDisposal(w.q, { id: old.id, createdBy: "test" });
  },
  pay: (w, r, docDate) =>
    postPayroll(w.q, {
      periodFrom: docDate, periodTo: docDate, workerId: r.pick(w.workers), amount: amount(r, 900),
      paymentMethod: "CashVault", docDate, createdBy: "test", advance: true,
    }),
};

/** How often each kind of document is typed. */
const DIARY = [
  "deliver", "deliver", "load", "load", "load", "countWood", "cost", "spend", "labor", "labor", "labor", "laborAgain",
  "finish", "finish", "finish", "finish", "finish", "reopen", "reopen", "cancelLoad", "fixLoad", "fixLoad", "sort", "sort", "sort", "unsort", "fixSort", "sell", "sell", "sell",
  "buyCharcoal", "buyCharcoal", "purchaseCost", "purchaseCost", "buyBags", "countEmpty", "countStore", "countStore", "receive", "paySale",
  "paySupplier", "owner", "correct", "correct", "correct", "correct", "correctFirstDay", "correctFirstDay", "cancel", "cancel", "box", "box", "boxBags", "ship", "ship",
  "ship", "unship", "dropBox", "pay", "invoiceBox", "invoiceBox", "invoiceBox", "payBox", "payBox", "payBox", "boxCost", "boxCost",
  "rebate", "transfer", "asset", "assetOut", "assetBack",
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
  const exchange = [...(await containerFigures(w.q)).values()].reduce((sum, b) => sum + b.exchange, 0n);
  assert.equal(await accountBalance(w.q, A.FxRealised), -exchange, `${step}: exchange difference`);
  for (const month of ["2026-03", "2026-04"]) {
    const c = await centerPnl(w.q, { from: `${month}-01`, to: `${month}-30` });
    assert.equal(c.factory.profit + c.trading.profit - c.admin - c.internalChange, c.company, `${step}: ${month}`);
  }
}

/** What the store holds of everything that was counted, and by how much the last count of it is off. */
async function countsNow(w: World) {
  const stock = new Map((await w.q<{ key: string; held: number; ready: number }>(
    `select 'wood:' || wood_type_id || ':0' as key, sum(tons_remaining)::float8 as held,
            coalesce(sum(tons_remaining) filter (where stage = 'Ready'), 0)::float8 as ready from wood_lots group by wood_type_id
     union all select 'charcoal:' || grade_id || ':' || bag_weight_kg, sum(bags_remaining)::float8, sum(bags_remaining)::float8
                 from charcoal_lots group by grade_id, bag_weight_kg
     union all select 'bags:' || id || ':0', quantity::float8, quantity::float8 from packing_items`,
  )).map((s) => [s.key, s]));
  const last = new Map<string, { day: string; gap: number; held: number; ready: number; open: boolean }>();
  for (const c of await countDays(w.q)) {
    const key = `${c.what}:${c.id}:${c.kg}`;
    const { held, ready } = stock.get(key) ?? { held: 0, ready: 0 };
    last.set(key, { day: c.day, gap: Number(c.gap) / 10_000, held, ready, open: c.runsOpen > 0 });
  }
  return last;
}

/**
 * What was typed for a day up to a count does not change what is in the store: the count takes it.
 * Only what the store does not hold any more cannot be taken, and then the count does not fit.
 */
async function assertCountsFollow(
  w: World, before: Awaited<ReturnType<typeof countsNow>>, action: string, docDate: string, step: string, note: (action: string, how: string) => void,
) {
  const oneDay = ["deliver", "load", "finish", "sort", "sell", "buyCharcoal", "buyBags", "ship", "boxBags"].includes(action);
  for (const [key, now] of await countsNow(w)) {
    const was = before.get(key);
    if (now.gap !== 0 && now.gap !== was?.gap) note("a count", now.open ? "waits for its run" : "does not fit");
    if (action.startsWith("count")) {
      if (was?.day !== now.day || was.held !== now.held) assert.equal(now.gap, 0, `${step}: ${key} was counted just now`);
      continue;
    }
    if (!was || (!oneDay && now.day !== LAST_DAY)) continue;
    if (was.open && !now.open) {
      // It waited for a run that is finished now, on its old day or another one.
      assert.ok(now.gap === 0 || (now.gap > 0 && now.held === 0), `${step} on ${docDate}: ${key} waited for its run, and is off by ${now.gap}`);
      continue;
    }
    const moved = !oneDay || docDate <= now.day ? now.held - was.held : 0;
    assert.equal((now.gap - was.gap).toFixed(4), moved.toFixed(4), `${step} on ${docDate}: ${key}, counted on ${now.day}`);
    // More was used since the count than he saw then. A kiln does not burn wood that is still drying.
    if (now.gap > 0 && now.gap !== was.gap && !now.open) assert.ok(now.ready <= was.ready, `${step}: ${key} did not fit, and there is enough in the store`);
  }
}

describe("random months", () => {
  for (const seed of SEEDS) {
    it(`stays exact after every document (seed ${seed})`, async () => {
      const r = random(seed);
      const w = await world(r);
      const march = { from: "2026-03-01", to: "2026-03-31" };
      const tally = new Map<string, number>();
      const note = (action: string, how: string) => tally.set(`${action} ${how}`, (tally.get(`${action} ${how}`) ?? 0) + 1);
      let closed: unknown;
      let posted = 0;
      for (let step = 0; step < STEPS; step += 1) {
        if (step === Math.floor(STEPS * 0.7)) {
          const month = (await w.q<{ id: number }>(`select id from fiscal_periods where code = '2026-03'`))[0]!;
          await postDepreciation(w.q, { month: "2026-03-01", periodId: month.id, docDate: "2026-03-31", createdBy: "test" });
          await closePeriod(w.q, { periodId: month.id, closedBy: "test" });
          closed = await centerPnl(w.q, march);
        }
        const action = r.pick(DIARY);
        const docDate = dayOf(Math.max(0, Math.floor((step * 55) / STEPS) + r.below(5) - 2));
        const counts = await countsNow(w);
        await w.q("begin");
        try {
          await letCountsStand(w.q, "test", async () => {
            await ACTIONS[action]!(w, r, docDate);
            return {};
          });
          await w.q("commit");
          posted += 1;
          note(action, "posted");
        } catch (e) {
          await w.q("rollback");
          note(action, e instanceof PlantError ? e.code : "broken");
          if (!(e instanceof PlantError)) throw new Error(`step ${step} ${action}: ${e instanceof Error ? e.stack : String(e)}`);
          continue;
        }
        await assertExact(w, `step ${step} ${action}`);
        await assertCountsFollow(w, counts, action, docDate, `step ${step} ${action}`, note);
        if (closed) assert.deepEqual(await centerPnl(w.q, march), closed, `step ${step} ${action}: a closed month moved`);
      }
      if (process.env.RANDOM_BOOKS_TELL) console.log(JSON.stringify([...tally].sort(), null, 1));
      assert.ok(posted > STEPS / 2, `only ${posted} of ${STEPS} documents were accepted`);
      await assertBooksSurviveBackup(w.q);
    });
  }
});
