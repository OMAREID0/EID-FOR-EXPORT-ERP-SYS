import {
  DEMO,
  formatCents,
  parseCents,
  parsePct4,
  parseRate6,
  parseTons,
} from "./decimal.ts";
import { type Q, money, walletBalance, workerBalances } from "./posting.ts";
import { centerPnl, internalCorrected, internalHeld } from "./center-pnl.ts";
import { companyPnl } from "./company-pnl.ts";
import type { Name } from "./doc-names.ts";
import { partyTotals } from "./party-balance.ts";
import { balanceSides } from "./report-queries.ts";
import { WALLETS, walletAccount, ACCOUNTS } from "./types.ts";

export type CheckResult = { id: string; ok: boolean; detail: string };

/** What each check of the owner's own books says when it is good. */
export const CHECK_NAMES: Record<(typeof STRUCTURAL_CHECKS)[number], Name> = {
  T1: { en: "Wood is never below zero", ar: "الخشب لا يقل عن صفر" },
  T2: { en: "Charcoal is never below zero", ar: "الفحم لا يقل عن صفر" },
  T3: { en: "One open run in each kiln", ar: "تشغيلة مفتوحة واحدة لكل غرفة" },
  T8: { en: "Each day's pay is the day rate plus the bonus less the deduction", ar: "أجر كل يوم هو اليومية مع المكافأة بدون الخصم" },
  T9: { en: "Every entry is balanced", ar: "كل قيد متوازن" },
  T12: { en: "The wood cost of each run is the wood it took", ar: "تكلفة خشب كل تشغيلة هي الخشب الذي أخذته" },
  T13: { en: "The cost of each run is the sum of its parts", ar: "تكلفة كل تشغيلة هي مجموع أجزائها" },
  T14: { en: "The tons of each run are its bags by their weight", ar: "أطنان كل تشغيلة هي أكياسها في وزنها" },
  T15: { en: "The yield of each run is right", ar: "نسبة إنتاج كل تشغيلة صحيحة" },
  T18: { en: "What came out of sorting is what went in", ar: "ما خرج من الفرز هو ما دخل" },
  T19: { en: "Profit is what the company gained", ar: "الربح هو ما زاد في مال الشركة" },
  T20: { en: "Cash boxes and banks match the ledger", ar: "الخزن والبنوك مطابقة للحسابات" },
  T21: { en: "Wood, charcoal and open kilns match the ledger", ar: "الخشب والفحم والغرف المفتوحة مطابقة للحسابات" },
  T22: { en: "Every wage is charged once", ar: "كل أجر محسوب مرة واحدة" },
  T23: { en: "Factory, Trading and company profit agree", ar: "ربح المصنع والتجارة والشركة متفق" },
  T24: { en: "Containers without an invoice match the ledger", ar: "الحاويات بلا فاتورة مطابقة للحسابات" },
  T25: { en: "Empty bags match the ledger", ar: "الأكياس الفارغة مطابقة للحسابات" },
  T26: { en: "The balance sheet is balanced", ar: "الميزانية متوازنة" },
  T27: { en: "Statements match the ledger", ar: "كشوف الحساب مطابقة للحسابات" },
  T28: { en: "Assets match the ledger", ar: "الأصول مطابقة للحسابات" },
};

export async function runInvariantChecks(q: Q, wanted?: readonly string[]): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const push = (id: string, ok: boolean, detail: string) => out.push({ id, ok, detail });
  // Every account is added up once, for all the checks that compare with it.
  let ledger: Promise<Map<string, bigint>> | null = null;
  const ledgerOf = async (account: string) => {
    ledger ??= q<{ code: string; v: string }>(
      `select account_code as code, sum(debit - credit)::text as v from journal_lines group by account_code`,
    ).then((rows) => new Map(rows.map((r) => [r.code, money(r.v)])));
    return (await ledger).get(account) ?? 0n;
  };
  const check = async (id: string, run: () => Promise<void>) => {
    if (wanted && !wanted.includes(id)) return;
    try {
      await run();
    } catch (e) {
      push(id, false, String(e));
    }
  };

  await check("T1", async () => {
    const negWood = await q<{ n: number }>(
      `select count(*)::int as n from wood_lots where tons_remaining < 0`,
    );
    push("T1", (negWood[0]?.n ?? 1) === 0, "Wood on hand never negative");
  });

  await check("T2", async () => {
    const negBags = await q<{ n: number }>(
      `select count(*)::int as n from charcoal_lots where bags_remaining < 0`,
    );
    push("T2", (negBags[0]?.n ?? 1) === 0, "Bags on hand never negative");
  });

  await check("T3", async () => {
    const dups = await q<{ n: number }>(
      `select count(*)::int as n from (
         select chamber_id from production_batches where status <> 'Closed' and not reopened group by chamber_id having count(*) > 1
       ) x`,
    );
    push("T3", (dups[0]?.n ?? 1) === 0, "At most one non-closed batch per chamber");
  });

  await check("T6", async () => {
    const rows = await q<{
      name: string;
      opening: string;
      deliveries: string;
      payments: string;
    }>(
      `select s.name,
              coalesce((select sum(case when direction='Credit' then amount else -amount end)
                        from opening_balances o
                        where o.party_type='Supplier' and o.party_id=s.id),0) as opening,
              coalesce((select sum(total_amount) from wood_deliveries d where d.supplier_id=s.id and d.reversed_on is null),0) as deliveries,
              coalesce((select sum(amount) from supplier_payments p where p.supplier_id=s.id and p.reversed_on is null),0) as payments
       from suppliers s`,
    );
    let ok = true;
    let detail = "";
    for (const r of rows) {
      const bal = parseCents(r.opening) + parseCents(r.deliveries) - parseCents(r.payments);
      detail += `${r.name}=${formatCents(bal)}; `;
      if (r.name === "Green Wood Co" && bal !== DEMO.supplierBalanceAfterPay) ok = false;
    }
    push("T6", ok, detail || "supplier balances");
  });

  await check("T7", async () => {
    const rows = await q<{
      name: string;
      opening: string;
      revenue: string;
      paid: string;
      receipts: string;
    }>(
      `select c.name,
              coalesce((select sum(case when direction='Debit' then amount else -amount end)
                        from opening_balances o
                        where o.party_type='Customer' and o.party_id=c.id),0) as opening,
              coalesce((select sum(revenue) from sales_transactions s where s.customer_id=c.id and s.reversed_on is null),0)
                + coalesce((select sum(revenue_egp) from export_shipments e where e.customer_id=c.id),0) as revenue,
              coalesce((select sum(amount_paid) from sales_transactions s where s.customer_id=c.id and s.reversed_on is null),0)
                + coalesce((select sum(amount_paid) from export_shipments e where e.customer_id=c.id),0) as paid,
              coalesce((select sum(amount) from customer_payments p where p.customer_id=c.id and p.reversed_on is null),0) as receipts
       from customers c`,
    );
    let ok = true;
    let detail = "";
    for (const r of rows) {
      const bal =
        parseCents(r.opening) + parseCents(r.revenue) - parseCents(r.paid) - parseCents(r.receipts);
      detail += `${r.name}=${formatCents(bal)}; `;
      if (r.name === "Cairo Grill" && bal !== DEMO.ar) ok = false;
    }
    push("T7", ok, detail || "customer balances");
  });

  await check("T8", async () => {
    const rows = await q<{ n: number }>(
      `select count(*)::int as n from daily_labor_logs
        where computed_pay <> earned_rate + bonus - deduction`,
    );
    const n = rows[0]?.n ?? 1;
    push("T8", n === 0, n === 0 ? "Daily pay equals earned + bonus − deduction" : `${n} labor logs break the pay identity`);
  });

  await check("T9", async () => {
    const bad = await q<{ n: number }>(
      `select count(*)::int as n from (
         select e.id, sum(l.debit) as dr, sum(l.credit) as cr
         from journal_entries e
         join journal_lines l on l.entry_id = e.id
         group by e.id
         having sum(l.debit) <> sum(l.credit)
       ) x`,
    );
    push("T9", (bad[0]?.n ?? 1) === 0, "Every journal balances Dr=Cr");
  });

  await check("T10", async () => {
    const vault = await walletBalance(q, "Vault");
    const book = await ledgerOf(ACCOUNTS.CashVault);
    push(
      "T10",
      vault === book && vault === DEMO.vaultAfterSale,
      `vault treasury=${formatCents(vault)} book=${formatCents(book)} expected=${formatCents(DEMO.vaultAfterSale)}`,
    );
  });

  await check("T11", async () => {
    const rows = await q<{ sale_id: number; posted: string; summed: string }>(
      `select s.id as sale_id, s.revenue,
              (select coalesce(sum(cogs_amount),0) from sale_lines_consumed c where c.sale_id=s.id) as summed,
              (select coalesce(sum(debit),0) from journal_lines jl
                 join journal_entries je on je.id = jl.entry_id
                where je.source_type='Sale' and je.source_id=s.id and jl.account_code='4100') as posted
       from sales_transactions s`,
    );
    let ok = true;
    let detail = "";
    for (const r of rows) {
      if (String(r.posted) !== String(r.summed)) ok = false;
      detail += `sale ${r.sale_id} cogs=${r.summed}; `;
      if (parseCents(String(r.summed)) !== DEMO.saleCogsSifted) ok = false;
    }
    push("T11", ok && rows.length > 0, detail || "no sales");
  });

  await check("T12", async () => {
    const rows = await q<{ id: number; fifo: string; layers: string }>(
      `select b.id, b.fifo_wood_cost as fifo,
              (select coalesce(sum(layer_cost),0) from batch_wood_layers l where l.batch_id=b.id) as layers
       from production_batches b`,
    );
    const ok = rows.every((r) => String(r.fifo) === String(r.layers));
    push("T12", ok, rows.map((r) => `B${r.id} fifo=${r.fifo} layers=${r.layers}`).join("; "));
  });

  await check("T13", async () => {
    const rows = await q<{ id: number; total: string; fifo: string; direct: string }>(
      `select id, total_batch_cost as total, fifo_wood_cost as fifo, total_direct_cost as direct
       from production_batches where status='Closed'`,
    );
    const parts = await q<{ id: number }>(
      `select b.id from production_batches b
        where b.wood_consumed_tons <> (select coalesce(sum(s.tons), 0) from batch_species s where s.batch_id = b.id)
           or b.fifo_wood_cost <> (select coalesce(sum(s.wood_cost), 0) from batch_species s where s.batch_id = b.id)
           or (b.status = 'Closed' and (
                b.total_direct_cost <> (select coalesce(sum(s.shared_cost), 0) from batch_species s where s.batch_id = b.id)
             or b.total_bags_produced <> (select coalesce(sum(s.bags), 0) from batch_species s where s.batch_id = b.id)))`,
    );
    const ok =
      parts.length === 0 &&
      rows.every((r) => parseCents(r.total) === parseCents(r.fifo) + parseCents(r.direct));
    push("T13", ok, rows.length ? rows.map((r) => `B${r.id} total=${r.total}`).join("; ") : "no closed batches");
  });

  await check("T14", async () => {
    const rows = await q<{
      id: number;
      bags: number;
      kg: string;
      tons: string;
    }>(
      `select id, total_bags_produced as bags, coalesce(average_bag_kg, bag_weight_kg) as kg, total_output_tons as tons
       from production_batches where status='Closed'`,
    );
    let ok = true;
    for (const r of rows) {
      // bag kg is 3dp; parse as kg then bagsToTons
      const { bagsToTons, parseKg } = await import("./decimal.ts");
      const calc = bagsToTons(Number(r.bags), parseKg(String(r.kg)));
      if (parseTons(String(r.tons)) !== calc) ok = false;
    }
    push("T14", ok, rows.length ? rows.map((r) => `B${r.id} tons=${r.tons}`).join("; ") : "no closed batches");
  });

  await check("T15", async () => {
    const rows = await q<{
      id: number;
      y: string;
      out: string;
      wood: string;
    }>(
      `select id, yield_percent as y, total_output_tons as out, wood_consumed_tons as wood
       from production_batches where status='Closed'`,
    );
    const { yieldPercent } = await import("./decimal.ts");
    const ok = rows.every(
      (r) => yieldPercent(parseTons(String(r.out)), parseTons(String(r.wood))) === parsePct4(String(r.y)),
    );
    push("T15", ok, rows.length ? rows.map((r) => `B${r.id} yield=${r.y}`).join("; ") : "no closed batches");
  });

  await check("T16", async () => {
    const rows = await q<{ batch: number; lot_value: string; batch_cost: string }>(
      `select l.batch_id as batch,
              (l.bags_original::numeric * l.cost_per_bag) as lot_value,
              b.total_batch_cost as batch_cost
       from charcoal_lots l
       join production_batches b on b.id = l.batch_id`,
    );
    let ok = true;
    let detail = "";
    for (const r of rows) {
      const lv = Number(r.lot_value);
      const bc = Number(r.batch_cost);
      detail += `B${r.batch} lot≈${lv} batch=${bc}; `;
      if (Math.abs(lv - bc) > 0.000001) {
        // original lot value in 6dp * bags vs 2dp total — 150*153.333333=22999.99995 ≈ 23000
        if (Math.round(lv * 100) / 100 !== bc) ok = false;
      }
    }
    const charcoal = await ledgerOf(ACCOUNTS.CharcoalInventory);
    if (charcoal !== DEMO.charcoalAfterSaleSift) ok = false;
    detail += `inventory book=${formatCents(charcoal)}`;
    push("T16", ok, detail);
  });

  await check("T17", async () => {
    const issues: string[] = [];
    const woodHand = await q<{ t: string }>(
      `select coalesce(sum(tons_remaining),0) as t from wood_lots`,
    );
    if (parseTons(String(woodHand[0]?.t)) !== 0n) issues.push("citrus on hand not 0");

    const bags = await q<{ b: string }>(
      `select coalesce(sum(bags_remaining),0)::text as b from charcoal_lots`,
    );
    if (Number(bags[0]?.b ?? -1) !== DEMO.remainingBagsTotal) {
      issues.push(`bags remaining ${bags[0]?.b}`);
    }
    const yard = await q<{ b: string }>(
      `select coalesce(sum(l.bags_remaining),0)::text as b from charcoal_lots l
       join charcoal_grades g on g.id = l.grade_id
       where g.code <> 'fines'`,
    );
    if (Number(yard[0]?.b ?? -1) !== DEMO.remainingBags) issues.push(`yard bags ${yard[0]?.b}`);
    const dust = await q<{ b: string }>(
      `select coalesce(sum(l.bags_remaining),0)::text as b from charcoal_lots l
       join charcoal_grades g on g.id = l.grade_id
       where g.code = 'fines'`,
    );
    if (Number(dust[0]?.b ?? -1) !== DEMO.dustBags) issues.push(`dust bags ${dust[0]?.b}`);

    const lot = await q<{ cpb: string; bags: number }>(
      `select cost_per_bag as cpb, bags_remaining as bags from charcoal_lots where batch_id is not null`,
    );
    if (lot[0] && parseRate6(String(lot[0].cpb)) !== DEMO.costPerBag) {
      issues.push(`cost/bag ${lot[0].cpb}`);
    }

    const batch = await q<{
      fifo: string;
      direct: string;
      total: string;
      y: string;
      tons: string;
      cpb: string;
    }>(
      `select fifo_wood_cost as fifo, total_direct_cost as direct, total_batch_cost as total,
              yield_percent as y, total_output_tons as tons, cost_per_bag as cpb
       from production_batches where status='Closed' order by id limit 1`,
    );
    const b = batch[0];
    if (!b) issues.push("no closed batch");
    else {
      if (parseCents(b.fifo) !== DEMO.fifoWoodCost) issues.push(`fifo ${b.fifo}`);
      if (parseCents(b.direct) !== DEMO.totalDirect) issues.push(`direct ${b.direct}`);
      if (parseCents(b.total) !== DEMO.totalBatchCost) issues.push(`total ${b.total}`);
      if (parsePct4(String(b.y)) !== DEMO.yieldPct) issues.push(`yield ${b.y}`);
      if (parseTons(String(b.tons)) !== DEMO.outputTons) issues.push(`output ${b.tons}`);
      if (parseRate6(String(b.cpb)) !== DEMO.costPerBag) issues.push(`cpb ${b.cpb}`);
    }

    const sale = await q<{ revenue: string; paid: string }>(
      `select revenue, amount_paid as paid from sales_transactions order by id limit 1`,
    );
    if (!sale[0]) issues.push("no sale");
    else {
      if (parseCents(sale[0].revenue) !== DEMO.revenue) issues.push(`rev ${sale[0].revenue}`);
      if (parseCents(sale[0].paid) !== DEMO.amountPaid) issues.push(`paid ${sale[0].paid}`);
    }

    const vault = await walletBalance(q, "Vault");
    if (vault !== DEMO.vaultAfterSale) issues.push(`vault ${formatCents(vault)}`);

    const ar = await ledgerOf(ACCOUNTS.AR);
    if (ar !== DEMO.ar) issues.push(`AR ${formatCents(ar)}`);

    const ap = await ledgerOf(ACCOUNTS.AP);
    // AP is credit-normal: accountBalance is Dr-Cr so AP live is negative of liability
    const apCredit = -ap;
    if (apCredit !== DEMO.supplierBalanceAfterPay) issues.push(`AP ${formatCents(apCredit)}`);

    const wip = await ledgerOf(ACCOUNTS.WIP);
    if (wip !== 0n) issues.push(`WIP ${formatCents(wip)}`);

    push(
      "T17",
      issues.length === 0,
      issues.length ? issues.join("; ") : "Demo scenario matches to the piastre",
    );
  });

  await check("T18", async () => {
    const broken = await q<{ id: number }>(
      `select id from preparation_batches
        where good_kg + turaab_kg + sinn_kg + dars_kg <> input_kg`,
    );
    push(
      "T18",
      broken.length === 0,
      broken.length ? `Preparation mass broken on ${broken.map((r) => r.id).join(",")}` : "Preparation mass is conserved",
    );
  });

  await check("T19", async () => {
    const pnl = await companyPnl(q, { from: null, to: null });
    const rows = await q<{ v: string }>(
      `select coalesce(sum(jl.debit - jl.credit), 0)::text as v
         from journal_lines jl join accounts a on a.code = jl.account_code
        where a.report_class = 'balance'`,
    );
    const net = parseCents(String(rows[0]?.v ?? "0"));
    push("T19", net === pnl.netProfit, `Profit ${formatCents(pnl.netProfit)} equals the change in assets less debts ${formatCents(net)}`);
  });

  await check("T20", async () => {
    const parts: string[] = [];
    let ok = true;
    for (const wallet of WALLETS) {
      const screen = await walletBalance(q, wallet);
      const book = await ledgerOf(walletAccount(wallet));
      if (screen !== book) ok = false;
      parts.push(`${wallet} screen ${formatCents(screen)} ledger ${formatCents(book)}`);
    }
    push("T20", ok, parts.join("; "));
  });

  await check("T21", async () => {
    const wood = await q<{ v: string; n: number }>(
      `select coalesce(sum(value_piastres), 0)::text as v,
              (count(*) + (select count(*) from batch_wood_layers))::int as n
         from wood_lots`,
    );
    const woodBook = await ledgerOf(ACCOUNTS.WoodInventory);
    const woodStock = BigInt(String(wood[0]?.v ?? "0"));
    // Books from before lots carried a value rounded each lot and each issue, by up to a piastre.
    const gap = woodBook > woodStock ? woodBook - woodStock : woodStock - woodBook;
    const coal = await q<{ v: string }>(
      `select coalesce(sum(value_piastres), 0)::text as v from charcoal_lots`,
    );
    const coalStock = BigInt(String(coal[0]?.v ?? "0"));
    const coalBook = await ledgerOf(ACCOUNTS.CharcoalInventory);
    const open = await q<{ v: string }>(
      `select ((select coalesce(sum(fifo_wood_cost + total_direct_cost), 0) from production_batches where status <> 'Closed')
             + (select coalesce(sum(c.amount - c.expensed_piastres / 100.0), 0) from export_container_costs c
                 where c.asset_account = '1350' and c.reversed_on is null))::numeric(18,2)::text as v`,
    );
    const work = parseCents(String(open[0]?.v ?? "0"));
    const workBook = await ledgerOf(ACCOUNTS.WIP);
    push(
      "T21",
      gap <= BigInt(wood[0]?.n ?? 0) && coalStock === coalBook && work === workBook,
      `Wood stock ${formatCents(woodStock)} ledger ${formatCents(woodBook)}; charcoal stock ${formatCents(coalStock)} ledger ${formatCents(coalBook)}; open kilns and containers ${formatCents(work)} ledger ${formatCents(workBook)}`,
    );
  });

  await check("T22", async () => {
    const rows = await q<{ pay: number; kiln: number; container: number }>(
      `select
         (select count(*) from daily_labor_logs l
            left join (select log_id, sum(amount) as v from labor_shares group by log_id) s on s.log_id = l.id
           where l.computed_pay <> coalesce(s.v, 0))::int as pay,
         (select count(*) from production_batches b
            left join (select batch_id, sum(amount) as v from labor_shares group by batch_id) s on s.batch_id = b.id
            left join (select batch_id, sum(amount) as v from batch_direct_costs where source_type = 'Labor' group by batch_id) c
              on c.batch_id = b.id
           where coalesce(s.v, 0) <> coalesce(c.v, 0))::int as kiln,
         (select count(*) from export_shipments e
           where coalesce((select sum(s.amount) from labor_shares s where s.shipment_id = e.id), 0)
              <> coalesce((select sum(c.amount) from export_container_costs c
                            where c.shipment_id = e.id and c.payment_method = 'Wages' and c.reversed_on is null), 0))::int as container`,
    );
    const { pay = 1, kiln = 1, container = 1 } = rows[0] ?? {};
    push(
      "T22",
      pay === 0 && kiln === 0 && container === 0,
      pay || kiln || container
        ? `Wages do not match their work on ${pay} days, ${kiln} kiln runs, ${container} containers`
        : "Every wage is charged once to the work that was done",
    );
  });

  await check("T23", async () => {
    const c = await centerPnl(q, { from: null, to: null });
    const held = await internalHeld(q);
    const corrected = await internalCorrected(q);
    const lots = await q<{ id: number }>(
      `select l.id from charcoal_lots l
         left join (select lot_id, sum(internal_piastres) as v from internal_moves group by lot_id) m on m.lot_id = l.id
        where l.internal_piastres <> coalesce(m.v, 0)`,
    );
    // The hand-over of a closed run is its bags at the market price it was closed with. A run that
    // was finished before there were hand-overs, and opened again since, starts with a Reopen.
    const runs = await q<{ id: number }>(
      `select b.id from production_batches b
        join (select batch_id, sum(cost_piastres) as cost, sum(cost_piastres + internal_piastres) as price,
                     (array_agg(kind order by id))[1] as first
                from internal_moves where batch_id is not null and kind in ('HandOver', 'Reopen') group by batch_id) m on m.batch_id = b.id
        join (select batch_id, sum(round(bags * market_price * 100)) as price, bool_and(market_price is not null) as priced
                from batch_species group by batch_id) s on s.batch_id = b.id
        where b.status = 'Closed' and s.priced and m.first = 'HandOver'
          and (m.cost <> round(b.total_batch_cost * 100) or m.price <> s.price)`,
    );
    const split = c.factory.profit + c.trading.profit - c.admin - (held - corrected);
    push(
      "T23",
      lots.length === 0 && runs.length === 0 && split === c.company,
      runs.length ? `The hand-over of kiln runs ${runs.map((r) => r.id).join(", ")} does not match their price` : `Factory ${formatCents(c.factory.profit)} + Trading ${formatCents(c.trading.profit)} − Admin ${formatCents(c.admin)} − profit on unsold charcoal ${formatCents(held - corrected)} = company ${formatCents(c.company)}`,
    );
  });

  await check("T24", async () => {
    const [held] = await q<{ costs: string; goods: string }>(
      `with waiting as (
         select e.id from export_shipments e
          where e.cost_held and not exists
            (select 1 from export_invoices i where i.shipment_id = e.id and i.reversed_on is null))
       select (select coalesce(sum(round(c.amount * 100) - c.expensed_piastres), 0) from export_container_costs c
                where c.asset_account = '1420' and c.reversed_on is null)::bigint::text as costs,
              ((select coalesce(sum(round(c.cogs_amount * 100)), 0) from shipment_load_consumed c
                 where c.shipment_id in (select id from waiting))
             + (select coalesce(sum(l.amount_piastres), 0) from late_costs l
                 where l.asset_account = '1420' and not l.returned and not l.expensed))::bigint::text as goods`,
    );
    const costs = BigInt(held?.costs ?? "0");
    const goods = BigInt(held?.goods ?? "0");
    const book = await ledgerOf(ACCOUNTS.ContainersNotInvoiced);
    push(
      "T24",
      costs + goods === book,
      `Containers without an invoice: costs ${formatCents(costs)}, charcoal ${formatCents(goods)}, ledger ${formatCents(book)}`,
    );
  });

  await check("T25", async () => {
    const [stock] = await q<{ v: string; wrong: number }>(
      `select coalesce(sum(i.value_piastres), 0)::text as v,
              (count(*) filter (where i.quantity <> m.quantity or i.value_piastres <> m.value
                                   or (i.quantity = 0 and i.value_piastres <> 0) or i.value_piastres < 0))::int as wrong
         from packing_items i
         cross join lateral (select coalesce(sum(p.quantity), 0) as quantity, coalesce(sum(p.value_piastres), 0) as value
                               from packing_moves p where p.item_id = i.id) m`,
    );
    const value = BigInt(stock?.v ?? "0");
    const book = await ledgerOf(ACCOUNTS.PackingMaterials);
    push("T25", stock?.wrong === 0 && value === book, `Empty bags in stock ${formatCents(value)} ledger ${formatCents(book)}`);
  });

  await check("T26", async () => {
    const s = await balanceSides(q, "9999-12-31");
    const kinds = await q<{ code: string }>(
      `select code from accounts where report_class = 'balance' and kind not in ('asset', 'liability', 'equity')`,
    );
    push(
      "T26",
      s.hasTotal === s.owesTotal && !kinds.length,
      `Balance sheet: he has ${formatCents(s.hasTotal)}, debts and his own money ${formatCents(s.owesTotal)}`,
    );
  });

  await check("T27", async () => {
    const { suppliers: owedToSuppliers, customers: owedByCustomers } = await partyTotals(q);
    const owedToWorkers = (await workerBalances(q)).reduce((sum, w) => sum + parseCents(w.balance), 0n);
    const books = {
      suppliers: -(await ledgerOf(ACCOUNTS.AP)),
      customers: await ledgerOf(ACCOUNTS.AR),
      workers: -(await ledgerOf(ACCOUNTS.WagesPayable)),
    };
    push(
      "T27",
      owedToSuppliers === books.suppliers && owedByCustomers === books.customers && owedToWorkers === books.workers,
      `Statements and ledger: suppliers ${formatCents(owedToSuppliers)} / ${formatCents(books.suppliers)}, customers ${formatCents(owedByCustomers)} / ${formatCents(books.customers)}, workers ${formatCents(owedToWorkers)} / ${formatCents(books.workers)}`,
    );
  });

  await check("T28", async () => {
    const [assets] = await q<{ value: string; taken: string }>(
      `select coalesce(sum(a.value), 0)::text as value,
              coalesce(sum((select sum(d.amount) from asset_depreciation d where d.asset_id = a.id)), 0)::text as taken
         from fixed_assets a where a.reversed_on is null and a.disposed_on is null`,
    );
    const value = parseCents(assets?.value ?? "0");
    const taken = parseCents(assets?.taken ?? "0");
    const books = {
      value: await ledgerOf(ACCOUNTS.FixedAssets),
      taken: -(await ledgerOf(ACCOUNTS.AccumulatedDepreciation)),
    };
    push(
      "T28",
      value === books.value && taken === books.taken,
      `Asset list ${formatCents(value)} less ${formatCents(taken)}, ledger ${formatCents(books.value)} less ${formatCents(books.taken)}`,
    );
  });

  return out;
}

/** Settings health. Demo pins T6, T7, T10, T11, T16, and T17 stay in npm test. */
export const RESTORE_CHECKS = ["T1", "T2", "T3", "T8", "T9", "T12", "T13", "T14", "T15", "T18"] as const;

/** From T19 on they compare the screens with the ledger. They warn, and never block a restore. */
export const STRUCTURAL_CHECKS = [...RESTORE_CHECKS, "T19", "T20", "T21", "T22", "T23", "T24", "T25", "T26", "T27", "T28"] as const;

export const runStructuralChecks = (q: Q): Promise<CheckResult[]> => runInvariantChecks(q, STRUCTURAL_CHECKS);
export const runRestoreChecks = (q: Q): Promise<CheckResult[]> => runInvariantChecks(q, RESTORE_CHECKS);
