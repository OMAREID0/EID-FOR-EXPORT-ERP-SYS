/**
 * What was counted in a box stays true after its month is closed, whatever is put right later. The
 * random books here are checked day by day against a few lines of plain arithmetic.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { giveUpDebt } from "./bad-debt.ts";
import { heldOn, postCashCount } from "./cash-count.ts";
import { CLOSE_ITEMS, type CloseItem } from "./close-checks.ts";
import { companyPnl } from "./company-pnl.ts";
import { formatCents } from "./decimal.ts";
import { closeMonth } from "./month-close.ts";
import { ensureFiscalYear, openMonths } from "./periods.ts";
import {
  cancelDocument,
  type CorrectKind,
  correctPlain,
  createContainer,
  money,
  postContainerCost,
  postCustomerPayment,
  postExpense,
  postOpening,
  postOwnerMove,
  postSupplierPayment,
  postTransfer,
  voidContainer,
  walletBalance,
} from "./posting.ts";
import { assertBooksSurviveBackup, assertReportsAgree, makeTestDb, noBankFee } from "./test-db.ts";
import { ACCOUNTS as A, type PaymentMethod, type Wallet, walletAccount } from "./types.ts";

const by = { createdBy: "test", notes: "" };
const BOXES = ["Vault", "Shop", "Bank"] as const satisfies Wallet[];
type Box = (typeof BOXES)[number];
const START = 1_000_000;
const lastDay = (code: string) => new Date(Date.UTC(Number(code.slice(0, 4)), Number(code.slice(5)), 0)).toISOString().slice(0, 10);

/** Three boxes with a million each. No tax, no machines and no bank fees, so the sums are easy. */
async function books(start = "2026-03") {
  const { q } = await makeTestDb();
  await noBankFee(q);
  await ensureFiscalYear(q, Number(start.slice(0, 4)));
  await q(`update company_settings set go_live_date = $1, sift_percent = 0 where id = 1`, [`${start}-01`]);
  const id = async (sql: string) => (await q<{ id: number }>(sql))[0]!.id;
  const supplier = await id(`insert into suppliers (name) values ('S') returning id`);
  const buyer = await id(`insert into customers (name, customer_type) values ('B', 'Local') returning id`);
  const fuel = await id(`select id from expense_categories where code = 'Fuel'`);
  for (const wallet of BOXES) {
    await postOpening(q, {
      partyType: wallet, partyId: null, accountCode: walletAccount(wallet), docDate: `${start}-01`, amount: BigInt(START) * 100n, direction: "Debit",
      createdBy: "test",
    });
  }
  const reasons = Object.fromEntries(CLOSE_ITEMS.map((item) => [item, "test"])) as Record<CloseItem, string>;
  const close = async (code: string) => {
    const month = (await openMonths(q)).find((m) => m.code === code)!;
    return closeMonth(q, { periodId: month.id, reasons, createdBy: "test", appVersion: "11.2.0" });
  };
  const count = (evening: string, wallet: Box, counted: number) =>
    postCashCount(q, { ...by, docDate: evening, wallet, countedCash: String(counted) });
  const bill = (docDate: string, amount: string | number, box: Box = "Vault") => ({
    createdBy: "test", docDate, categoryId: fuel, amount: String(amount), paymentMethod: methodOf(box), description: "", chamberId: null, batchId: null,
  });
  return { q, supplier, buyer, close, count, bill };
}
type Books = Awaited<ReturnType<typeof books>>;
const methodOf = (box: Box) => (box === "Vault" ? "CashVault" : box) as Exclude<PaymentMethod, "Mixed" | "CreditOnAccount">;

/* ─────────────── papers ─────────────── */

const KINDS = ["Expense", "OwnerMove", "CustomerPayment", "SupplierPayment", "Transfer"] as const satisfies CorrectKind[];
type Paper = { kind: (typeof KINDS)[number]; day: string; amount: number; box: Box; to: Box };

/** What a paper does to a box. */
const moves = (p: Paper, box: Box) =>
  p.kind === "CustomerPayment" ? (p.box === box ? p.amount : 0) : (p.kind === "Transfer" && p.to === box ? p.amount : 0) - (p.box === box ? p.amount : 0);

/** Post it, or put `old` right with it. `day` is the day he types. */
async function type(b: Books, p: Paper, day = p.day, old?: number): Promise<number> {
  const said = { ...by, docDate: day, amount: String(p.amount), paymentMethod: methodOf(p.box) };
  const save = async <T extends { docDate: string; createdBy: string }>(args: T, post: (q: Books["q"], args: T) => Promise<{ id: number }>) =>
    (await (old == null ? post(b.q, args) : correctPlain(b.q, p.kind, old, args, post))).id;
  switch (p.kind) {
    case "Expense": return save(b.bill(day, p.amount, p.box), postExpense);
    case "OwnerMove": return save({ ...by, docDate: day, amount: String(p.amount), direction: "Took" as const, wallet: p.box }, postOwnerMove);
    case "CustomerPayment": return save({ ...said, customerId: b.buyer, advance: true }, postCustomerPayment);
    case "SupplierPayment": return save({ ...said, supplierId: b.supplier, advance: true }, postSupplierPayment);
    case "Transfer": return save({ ...by, docDate: day, amount: String(p.amount), fromWallet: p.box, toWallet: p.to }, postTransfer);
  }
}

const TABLE = {
  Expense: "expenses_ledger", OwnerMove: "owner_moves", CustomerPayment: "customer_payments", SupplierPayment: "supplier_payments", Transfer: "cash_transfers",
} as const;
/** The day that the books show for it. After its month closed that is not its real day. */
const shownDay = async (b: Books, kind: Paper["kind"], id: number) =>
  (await b.q<{ d: string }>(`select doc_date::text as d from ${TABLE[kind]} where id = $1`, [id]))[0]!.d.slice(0, 10);

function dice(seed: number) {
  let state = seed * 7919;
  const upTo = (n: number) => {
    state = (state * 48271) % 2147483647;
    return state % n;
  };
  const one = <T>(list: readonly T[]) => list[upTo(list.length)]!;
  const paper = (code: string): Paper => {
    const box = one(BOXES);
    const day = `${code}-${String(1 + upTo(Number(lastDay(code).slice(8)))).padStart(2, "0")}`;
    return { kind: one(KINDS), day, amount: 1 + upTo(5000), box, to: one(BOXES.filter((other) => other !== box)) };
  };
  return { upTo, one, paper };
}

const seeds = (process.env.CASH_SEEDS ?? "1,2,3").split(",").map(Number);
const MONTHS = ["2026-03", "2026-04", "2026-05", "2026-06", "2026-07"];

describe("a box after its month is closed", () => {
  for (const seed of seeds) {
    it(`holds what was counted and what came since, on every day, with seed ${seed}`, async () => {
      const { upTo, one, paper } = dice(seed);
      const b = await books();
      const live: (Paper & { id: number })[] = [];
      /** The last count of a closed month, or the money of the first day. */
      const from = new Map(BOXES.map((box) => [box, { day: "", held: START }]));
      const holds = (box: Box, day: string) =>
        live.reduce((sum, p) => (p.day > from.get(box)!.day && p.day <= day ? sum + moves(p, box) : sum), from.get(box)!.held);
      let earned = 0;
      for (const [m, code] of MONTHS.entries()) {
        const [open, end] = [`${code}-01`, lastDay(code)];
        const counted = new Map<Box, { day: string; held: number }>();
        const agree = async (what: string) => {
          for (const box of BOXES) {
            for (const day of [open, `${code}-15`, end]) assert.equal(await heldOn(b.q, box, day), BigInt(holds(box, day)) * 100n, `${what}: ${box} on ${day}`);
          }
          const own = live.reduce((sum, p) => (p.kind === "Expense" && p.day >= open && p.day <= end ? sum - p.amount : sum), 0);
          assert.equal((await companyPnl(b.q, { from: open, to: end })).operatingProfit, BigInt(own) * 100n, `${what}: the profit of ${code}`);
        };
        for (let i = 0; i < 14; i += 1) {
          const what = upTo(9);
          const old = live.length ? one(live) : null;
          if (what < 4 || !old) {
            const p = paper(code);
            live.push({ ...p, id: await type(b, p) });
          } else if (what < 6) {
            // Another amount or another box. The day on the form is the one that the books show.
            const shown = await shownDay(b, old.kind, old.id);
            const box = upTo(3) ? old.box : one(BOXES);
            const next = { ...old, amount: 1 + upTo(5000), box, to: one(BOXES.filter((other) => other !== box)) };
            Object.assign(old, next, { id: await type(b, next, shown, old.id) });
          } else if (what < 8) {
            const day = paper(MONTHS[upTo(m + 1)]!).day;
            if (day === (await shownDay(b, old.kind, old.id))) continue;
            Object.assign(old, { day, id: await type(b, old, day, old.id) });
          } else {
            await cancelDocument(b.q, { kind: old.kind, id: old.id, reason: "test", createdBy: "test" });
            live.splice(live.indexOf(old), 1);
          }
          if (upTo(4) === 0) {
            const [box, day] = [one(BOXES), paper(code).day];
            if ((counted.get(box)?.day ?? "") <= day) {
              const held = holds(box, day) + upTo(4000) - 2000;
              await b.count(day, box, held);
              counted.set(box, { day, held });
            }
          }
          await agree(`${code}, step ${i}, ${what}`);
        }
        const f = await b.close(code);
        for (const [box, count] of counted) from.set(box, count);
        // All the months together: the bills, and what the boxes hold more or less than their papers say.
        earned += Number(f.operatingProfit) + Number(f.corrections);
        const found = BOXES.reduce((sum, box) => {
          const { day, held } = from.get(box)!;
          return sum + held - START - live.reduce((all, p) => (p.day <= day ? all + moves(p, box) : all), 0);
        }, 0);
        const bills = live.reduce((sum, p) => (p.kind === "Expense" && p.day <= end ? sum + p.amount : sum), 0);
        assert.equal(earned.toFixed(2), (found - bills).toFixed(2), `everything until ${code}`);
      }
      await assertReportsAgree(b.q);
      await assertBooksSurviveBackup(b.q);
    });
  }
});

/**
 * Here the counts are the truth. In March and May he types some papers wrong, twice or not at all.
 * In the month after, all of it is put right. That month then has its own result, and nothing else.
 */
describe("a month after one with mistakes", () => {
  for (const seed of seeds) {
    it(`has its own result with seed ${seed}`, async () => {
      const { upTo, one, paper } = dice(seed + 100);
      const b = await books();
      const real: Paper[] = [];
      const holds = (box: Box, day: string) => real.reduce((sum, p) => (p.day <= day ? sum + moves(p, box) : sum), START);
      let earned = 0;
      for (const [bad, good] of [["2026-03", "2026-04"], ["2026-05", "2026-06"]] as const) {
        const repairs: (() => Promise<unknown>)[] = [];
        const evening = `${bad}-${String(20 + upTo(11)).padStart(2, "0")}`;
        let late = 0;
        for (let i = 0; i < 9; i += 1) {
          const p = paper(bad);
          real.push(p);
          const mistake = upTo(7);
          if (mistake === 0 && p.kind !== "CustomerPayment") {
            // Forgotten. It is typed with a day of the next month, and a bill is a cost of that month.
            const day = paper(good).day;
            repairs.push(() => type(b, p, day));
            if (p.kind === "Expense") late += p.amount;
            continue;
          }
          if (mistake === 1) {
            const twice = await type(b, p);
            repairs.push(() => cancelDocument(b.q, { kind: p.kind, id: twice, reason: "twice", createdBy: "test" }));
          }
          const [amount, day] = [mistake === 2 ? 1 + upTo(5000) : p.amount, mistake === 3 ? paper(bad).day : mistake === 4 ? paper(good).day : p.day];
          const box = mistake === 5 ? one(BOXES) : p.box;
          const typed = { ...p, amount, day, box, to: p.to === box ? BOXES.find((other) => other !== box)! : p.to };
          const id = await type(b, typed);
          if (mistake > 1 && mistake < 6) repairs.push(async () => type(b, p, p.day, id));
        }
        for (const box of BOXES) await b.count(evening, box, holds(box, evening));
        const first = await b.close(bad);

        const own: Paper[] = [paper(good), paper(good), paper(good), paper(good)];
        real.push(...own);
        const [before, after] = [own.slice(0, 2), own.slice(2)];
        for (const p of before) await type(b, p);
        const count = async () => {
          for (const box of BOXES) await b.count(lastDay(good), box, holds(box, lastDay(good)));
        };
        // The order does not matter: what the count misses is looked at when the month closes.
        if (upTo(2)) await count();
        while (repairs.length) await repairs.splice(upTo(repairs.length), 1)[0]!();
        for (const p of after) await type(b, p);
        await count();
        const second = await b.close(good);
        const bills = own.reduce((sum, p) => (p.kind === "Expense" ? sum + p.amount : sum), late);
        assert.deepEqual([second.operatingProfit, second.counts], [(-bills).toFixed(2), "0.00"], `the result of ${good}`);
        earned += [first, second].reduce((sum, f) => sum + Number(f.operatingProfit) + Number(f.corrections), 0);
        const all = real.reduce((sum, p) => (p.kind === "Expense" ? sum + p.amount : sum), 0);
        assert.equal(earned.toFixed(2), (-all).toFixed(2), `everything until ${good}`);
        for (const box of BOXES) assert.equal(await walletBalance(b.q, box), BigInt(holds(box, lastDay(good))) * 100n, box);
      }
      await assertReportsAgree(b.q);
    });
  }
});

/* ─────────────── cases that were wrong once ─────────────── */

describe("a count that a close has booked", () => {
  const net = (f: { operatingProfit: string; counts?: string; corrections: string }) => [f.operatingProfit, f.counts, f.corrections];

  it("stands from the first open day on when a bill turns out to be from before it", async () => {
    const b = await books();
    await b.count("2026-03-31", "Vault", 995_000);
    assert.deepEqual(net(await b.close("2026-03")), ["-5000.00", "-5000.00", "0.00"]);
    // April is over and counted, but not closed yet.
    await b.count("2026-04-30", "Vault", 995_000);
    const { id } = await postExpense(b.q, b.bill("2026-05-05", 5000));
    await correctPlain(b.q, "Expense", id, b.bill("2026-03-28", 5000), postExpense);
    assert.equal(await heldOn(b.q, "Vault", "2026-04-30"), 995_000_00n);
    assert.deepEqual(net(await b.close("2026-04")), ["0.00", "0.00", "0.00"]);
    assert.equal(await walletBalance(b.q, "Vault"), 995_000_00n);
  });

  it("stands when a paper that was put right already is put right again", async () => {
    const b = await books();
    const took = (docDate: string, amount: string) => ({ ...by, docDate, direction: "Took" as const, wallet: "Vault" as const, amount });
    const { id } = await postOwnerMove(b.q, took("2026-03-14", "5000"));
    await b.count("2026-03-31", "Vault", 995_000);
    await b.close("2026-03");
    const second = await correctPlain(b.q, "OwnerMove", id, took("2026-03-14", "6000"), postOwnerMove);
    await b.close("2026-04");
    // The list shows it on 1 April, and that day comes back with the form.
    await correctPlain(b.q, "OwnerMove", second.id, took(await shownDay(b, "OwnerMove", second.id), "7000"), postOwnerMove);
    assert.equal(await walletBalance(b.q, "Vault"), 995_000_00n);
  });

  it("stands when a container is cancelled and its costs were never paid", async () => {
    const b = await books();
    const container = await createContainer(b.q, {
      ...by, customerId: b.buyer, docDate: "2026-03-05", containerNo: "", containerType: "20'", sealNo: "", booking: "", vesselBl: "", loadingPort: "",
      dischargePort: "", incoterm: "FOB", laborNotes: "", currency: "USD", lines: [{ packSizeKg: "5", bags: 200, unitPrice: "25" }],
    });
    await postContainerCost(b.q, {
      ...by, shipmentId: container.id, docDate: "2026-03-06", kind: "Broker", amount: "5000", paymentMethod: "CashVault", supplierId: null,
    });
    await b.count("2026-03-31", "Vault", 995_000);
    await b.close("2026-03");
    await voidContainer(b.q, { shipmentId: container.id, docDate: "2026-04-05", createdBy: "test", keepCosts: false });
    assert.equal(await walletBalance(b.q, "Vault"), 995_000_00n);
    await b.count("2026-04-30", "Vault", 995_000);
    // The 5,000 were gone in March, for another reason.
    const april = await b.close("2026-04");
    assert.deepEqual([april.operatingProfit, april.counts], ["0.00", "0.00"]);
  });

  it("stands when the last tax payment of a year is put right, and only that payment moves the box", async () => {
    const pay = { ...by, docDate: "2026-02-10", direction: "Tax" as const, wallet: "Vault" as const, lastOfYear: true };
    for (const [next, held] of [[{ amount: "1500" }, 998_500], [{ amount: "1500", docDate: "2026-02-11" }, 998_500], [null, 1_000_000]] as const) {
      const b = await books("2025-01");
      for (let m = 1; m <= 12; m += 1) await b.close(`2025-${String(m).padStart(2, "0")}`);
      await b.count("2026-01-31", "Vault", START);
      await b.close("2026-01");
      const { id } = await postOwnerMove(b.q, { ...pay, amount: "2000" });
      assert.equal(await walletBalance(b.q, "Vault"), 998_000_00n);
      if (next) await correctPlain(b.q, "OwnerMove", id, { ...pay, ...next }, postOwnerMove);
      else await cancelDocument(b.q, { kind: "OwnerMove", id, reason: "test", createdBy: "test" });
      assert.equal(await walletBalance(b.q, "Vault"), BigInt(held) * 100n);
      // There was no profit in 2025, so all of it is tax that nobody estimated.
      const february = await b.close("2026-02");
      assert.deepEqual([february.operatingProfit, february.corrections], ["0.00", formatCents(BigInt(held - START) * 100n)]);
    }
  });

  it("remembers what was missing in all boxes together, so a transfer that is typed late is no loss", async () => {
    const b = await books();
    // On 28 March 20,000 went from the shop to the vault, and nobody typed it.
    await b.count("2026-03-31", "Shop", 980_000);
    await b.count("2026-03-31", "Vault", 1_020_000);
    assert.deepEqual(net(await b.close("2026-03")), ["0.00", "0.00", "0.00"]);
    await postTransfer(b.q, { ...by, docDate: "2026-04-03", amount: "20000", fromWallet: "Shop", toWallet: "Vault" });
    await b.count("2026-04-30", "Shop", 980_000);
    await b.count("2026-04-30", "Vault", 1_020_000);
    assert.deepEqual(net(await b.close("2026-04")), ["0.00", "0.00", "0.00"]);
  });

  it("finds nothing when money went from one box to the other, also when some was lost long before", async () => {
    const b = await books();
    await b.count("2026-03-31", "Vault", 980_000);
    assert.deepEqual(net(await b.close("2026-03")), ["-20000.00", "-20000.00", "0.00"]);
    // On 28 April 20,000 go from the shop to the vault. He types it in May.
    for (const [code, day] of [["2026-04", "2026-04-30"], ["2026-05", "2026-05-31"]] as const) {
      if (code === "2026-05") await postTransfer(b.q, { ...by, docDate: "2026-05-03", amount: "20000", fromWallet: "Shop", toWallet: "Vault" });
      await b.count(day, "Shop", 980_000);
      await b.count(day, "Vault", START);
      assert.deepEqual(net(await b.close(code)), ["0.00", "0.00", "0.00"]);
    }
    // The money of March turns up.
    await b.count("2026-06-30", "Vault", 1_020_000);
    assert.deepEqual(net(await b.close("2026-06")), ["0.00", "0.00", "20000.00"]);
  });

  it("is changed by a paper from before it, and the counts of later months are not", async () => {
    const wrong: ((b: Books) => Promise<() => Promise<unknown>>)[] = [
      // Typed twice in March, or typed on a day of March and paid in April.
      async (b) => {
        await postExpense(b.q, b.bill("2026-03-28", 5000));
        const { id } = await postExpense(b.q, b.bill("2026-03-28", 5000));
        return () => cancelDocument(b.q, { kind: "Expense", id, reason: "twice", createdBy: "test" });
      },
      async (b) => {
        const { id } = await postExpense(b.q, b.bill("2026-03-28", 5000));
        return () => correctPlain(b.q, "Expense", id, b.bill("2026-04-10", 5000), postExpense);
      },
    ];
    for (const [i, type] of wrong.entries()) {
      const b = await books();
      const repair = await type(b);
      await b.count("2026-03-31", "Vault", i ? START : 995_000);
      await b.close("2026-03");
      await b.count("2026-04-30", "Vault", 995_000);
      await b.close("2026-04");
      await repair();
      assert.equal(await walletBalance(b.q, "Vault"), 995_000_00n);
      // A bill of May is typed twice. The count finds that money in May, and nothing was missing before.
      for (let n = 0; n < 2; n += 1) await postExpense(b.q, b.bill("2026-05-12", 4000));
      await b.count("2026-05-31", "Vault", 991_000);
      assert.deepEqual(net(await b.close("2026-05")), ["-4000.00", "4000.00", "0.00"]);
    }
  });

  it("remembers nothing as missing when two corrections take each other back", async () => {
    const b = await books();
    await b.q(`update customers set customer_type = 'Local'`);
    await postOpening(b.q, { partyType: "Customer", partyId: b.buyer, accountCode: A.AR, docDate: "2026-03-01", amount: 15_000_00n, direction: "Debit", createdBy: "test" });
    await giveUpDebt(b.q, { customerId: b.buyer, docDate: "2026-03-20", notes: "", createdBy: "test" });
    await b.count("2026-03-31", "Vault", START);
    await b.close("2026-03");
    // He pays after all.
    const last = async (table: string) => (await b.q<{ id: number }>(`select max(id) as id from ${table}`))[0]!.id;
    await cancelDocument(b.q, { kind: "CustomerPayment", id: await last("customer_payments"), reason: "He pays", createdBy: "test" });
    await cancelDocument(b.q, { kind: "Expense", id: await last("expenses_ledger"), reason: "He pays", createdBy: "test" });
    // One bill of April is typed twice, and the count finds that money. It belongs beside the second bill.
    for (let i = 0; i < 2; i += 1) await postExpense(b.q, b.bill("2026-04-12", 5000));
    await b.count("2026-04-30", "Vault", 995_000);
    assert.deepEqual(net(await b.close("2026-04")), ["-5000.00", "5000.00", "15000.00"]);
    assert.equal(money(formatCents(await walletBalance(b.q, "Vault"))), 995_000_00n);
  });
});
