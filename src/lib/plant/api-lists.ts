import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actor, actorAny, fail } from "./api-shared";
import { getQ } from "./tx";
import { can } from "./rbac";
import { customerBalances, customerMoves, supplierBalances } from "./party-balance";
import {
  accountBalance,
  lastWoodCount,
  settledCostPerBag,
  tonsSinceSettled,
  walletBalance,
  walletOpeningBook,
} from "./posting";
import { costPerBag6, formatCents, formatRate6, formatScaled, formatTons, parseBags3, parseTons } from "./decimal";
import { localTodayISO } from "./dates";
import { sumDustOnHand } from "./units";
import { ACCOUNTS, type PaymentMethod, type SaleChannel, type SaleCostKind, WALLETS, type Wallet } from "./types";
import { AGE_BUCKETS, ageBucket, ageDaysNow, formatCalendarAge } from "./wood-age";

export const listWood = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "wood");
      const deliveries = await q<{
        id: number;
        doc_date: string;
        supplier_id: number;
        supplier: string;
        wood_type_id: number;
        wood_type: string;
        wood_type_ar: string;
        weight_tons: string;
        price_per_ton: string;
        total_amount: string;
        unloading_cost: string;
        unloading_method: string | null;
        notes: string;
        replaces_id: number | null;
        patches: { weightTons: string; ageUnit: string; ageValue: number; notes: string }[] | null;
      }>(
        `select d.id, d.doc_date::text as doc_date, d.supplier_id, d.wood_type_id, d.weight_tons::text as weight_tons,
                d.price_per_ton::text as price_per_ton, d.total_amount::text as total_amount,
                d.unloading_cost::text as unloading_cost, d.unloading_method, d.notes, d.replaces_id, s.name as supplier, t.name_en as wood_type, t.name_ar as wood_type_ar,
                -- The piles of this truck, as typed. The correction form starts from them.
                (select json_agg(json_build_object('weightTons', l.tons_original::text, 'ageUnit', l.age_input_unit,
                                                   'ageValue', l.age_input_value, 'notes', l.notes) order by l.id)
                   from wood_lots l where l.delivery_id = d.id) as patches
         from wood_deliveries d
         join suppliers s on s.id = d.supplier_id
         join wood_types t on t.id = d.wood_type_id
         where d.reversed_on is null
         order by d.doc_date desc, d.id desc`,
      );
      const payments = await q<{
        id: number;
        doc_date: string;
        supplier_id: number;
        supplier: string;
        amount: string;
        payment_method: string;
        notes: string;
        replaces_id: number | null;
        part_of_purchase: boolean;
      }>(
        `select p.id, p.doc_date::text as doc_date, p.supplier_id, s.name as supplier, p.amount::text as amount,
                p.payment_method, p.notes, p.replaces_id,
                (p.purchase_id is not null or p.packing_purchase_id is not null) as part_of_purchase
         from supplier_payments p
         join suppliers s on s.id = p.supplier_id
         where p.reversed_on is null
         order by p.doc_date desc, p.id desc`,
      );
      const lots = await q(
        `select l.*, t.code as wood_code, t.name_en as wood_type, t.name_ar as wood_type_ar from wood_lots l
         join wood_types t on t.id = l.wood_type_id
         where l.cancelled_on is null
         order by l.cut_date, l.received_at, l.id`,
      );
      const balances = await supplierBalances(q);
      const types = await q<{
        id: number;
        code: string;
        name_en: string;
        name_ar: string;
        incoming_tons: string;
        remaining_tons: string;
      }>(
        `select t.id, t.code, t.name_en, t.name_ar,
                coalesce(sum(l.tons_original) filter (where l.origin <> 'Count' and l.cancelled_on is null),0)::text as incoming_tons,
                coalesce(sum(l.tons_remaining),0)::text as remaining_tons
         from wood_types t
         left join wood_lots l on l.wood_type_id = t.id
         group by t.id, t.code, t.name_en, t.name_ar
         order by t.id`,
      );
      const counts = await settledCostPerBag(q);
      const piles = [];
      for (const type of types) {
        piles.push({
          woodTypeId: type.id,
          lastCount: (await lastWoodCount(q, type.id))?.docDate ?? null,
          tonsSince: formatTons(await tonsSinceSettled(q, type.id)),
        });
      }
      return { deliveries, payments, lots, balances, types, counts, piles };
    } catch (e) {
      fail(e);
    }
  });

export const listWoodType = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ code: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      const s = await actor(q, context.userId, "wood");
      const type = (await q<{
        id: number;
        code: string;
        name_en: string;
        name_ar: string;
      }>(`select id, code, name_en, name_ar from wood_types where code = $1`, [data.code]))[0] ?? null;
      if (!type) return { type: null, lots: [], deliveries: [], incoming_tons: "0", remaining_tons: "0" };
      const lots = await q<{
        id: number;
        tons_original: string;
        tons_remaining: string;
        cost_per_ton: string;
        origin: string;
        doc_date: string;
        cut_date: string;
        age_input_unit: string;
        age_input_value: number;
        age_days_at_receipt: number;
        age_assumed: boolean;
      }>(
        `select id, tons_original, tons_remaining, origin, doc_date,
                -- What is left, with its share of the unloading. An empty lot shows its purchase price.
                case when tons_remaining > 0 then round(value_piastres / 100.0 / tons_remaining, 2)
                     else unit_cost end::text as cost_per_ton,
                cut_date::text as cut_date, age_input_unit, age_input_value,
                age_days_at_receipt, age_assumed
           from wood_lots
          where wood_type_id = $1 and cancelled_on is null
          order by cut_date, received_at, id`,
        [type.id],
      );
      const deliveries = await q<{
        id: number;
        doc_date: string;
        supplier: string;
        weight_tons: string;
        total_amount: string;
        unloading_cost: string;
      }>(
        `select d.id, d.doc_date, s.name as supplier, d.weight_tons, d.total_amount, d.unloading_cost
         from wood_deliveries d join suppliers s on s.id = d.supplier_id
         where d.wood_type_id = $1 and d.reversed_on is null order by d.doc_date desc, d.id desc`,
        [type.id],
      );
      const totals = (await q<{ incoming_tons: string; remaining_tons: string }>(
        `select coalesce(sum(tons_original) filter (where origin <> 'Count' and cancelled_on is null),0)::text as incoming_tons,
                coalesce(sum(tons_remaining),0)::text as remaining_tons
         from wood_lots where wood_type_id = $1`,
        [type.id],
      ))[0]!;
      const hide = !can(s.role, "seeCost");
      const today = new Date().toISOString().slice(0, 10);
      const lotsOut = lots.map((l) => {
        const cut = String(l.cut_date).slice(0, 10);
        const days = ageDaysNow(cut, today);
        return {
          ...l,
          cost_per_ton: hide ? null : l.cost_per_ton,
          cut_date: cut,
          age_days_now: days,
          age_label: formatCalendarAge(cut, today),
          age_bucket: ageBucket(days),
        };
      });
      const buckets = AGE_BUCKETS.map((b) => ({
        id: b.id,
        remaining_tons: formatTons(
          lotsOut
            .filter((l) => l.age_bucket === b.id)
            .reduce((s, l) => s + parseTons(String(l.tons_remaining)), 0n),
        ),
      }));
      return {
        type,
        lots: lotsOut,
        deliveries,
        incoming_tons: totals.incoming_tons,
        remaining_tons: totals.remaining_tons,
        buckets,
      };
    } catch (e) {
      fail(e);
    }
  });

export const listSales = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      const s = await actor(q, context.userId, "sales");
      const sales = await q<{
        id: number;
        doc_date: string;
        customer_id: number;
        customer: string;
        grade_id: number;
        grade: string;
        grade_ar: string;
        grade_code: string;
        bag_weight_kg: string;
        quantity_bags: number;
        bag_count: number | null;
        average_bag_kg: string | null;
        bag_type_id: number | null;
        channel: SaleChannel;
        total_weight_tons: string;
        unit_price: string;
        revenue: string;
        amount_paid: string;
        paid_with_sale: string;
        paid_wallet: Wallet | null;
        payment_method: PaymentMethod;
        notes: string;
        replaces_id: number | null;
        costs: { kind: SaleCostKind; amount: string; paymentMethod: PaymentMethod; supplierId: number | null }[] | null;
        packing: { itemId: number; quantity: number }[] | null;
        cost: string | null;
        profit: string | null;
      }>(
        `select x.*, case when $1::boolean then x.charcoal_cost end as cost,
                case when $2::boolean then (x.revenue - x.charcoal_cost - x.selling)::numeric(18,2)::text end as profit
           from (
            select st.id, st.doc_date::text as doc_date, st.customer_id, c.name as customer, st.grade_id,
                   g.name_en as grade, g.name_ar as grade_ar, g.code as grade_code,
                   st.bag_weight_kg::text as bag_weight_kg, st.quantity_bags::float8 as quantity_bags,
                   st.bag_count, st.average_bag_kg::text as average_bag_kg, st.bag_type_id, st.channel,
                   st.total_weight_tons::text as total_weight_tons, st.unit_price::text as unit_price,
                   st.revenue, st.amount_paid::text as amount_paid, coalesce(p.amount, 0)::text as paid_with_sale,
                   p.wallet as paid_wallet, st.payment_method, st.notes, st.replaces_id,
                   (select json_agg(json_build_object('kind', k.kind, 'amount', k.amount::text,
                                                      'paymentMethod', k.payment_method, 'supplierId', k.supplier_id)
                                    order by k.id)
                      from sale_costs k where k.sale_id = st.id) as costs,
                   (select json_agg(json_build_object('itemId', m.item_id, 'quantity', -m.quantity) order by m.id)
                      from packing_moves m where m.source_type = 'Sale' and m.source_id = st.id) as packing,
                   (coalesce((select sum(l.cogs_amount) from sale_lines_consumed l where l.sale_id = st.id), 0)
                    + coalesce((select sum(t.amount_piastres) / 100.0 from late_costs t
                                 where t.sale_id = st.id and not t.returned), 0))::numeric(18,2) as charcoal_cost,
                   coalesce((select sum(k.amount) from sale_costs k where k.sale_id = st.id), 0)
                    - coalesce((select sum(m.value_piastres) / 100.0 from packing_moves m
                                 where m.source_type = 'Sale' and m.source_id = st.id), 0) as selling
              from sales_transactions st
              join customers c on c.id = st.customer_id
              join charcoal_grades g on g.id = st.grade_id
              left join sale_payments p on p.sale_id = st.id and p.with_sale and p.reversed_on is null
             where st.reversed_on is null) x
          order by x.doc_date desc, x.id desc`,
        [can(s.role, "seeCost"), can(s.role, "seeProfit")],
      );
      const payments = await q<{
        id: number;
        doc_date: string;
        customer_id: number;
        customer: string;
        amount: string;
        payment_method: string;
        notes: string;
      }>(
        `select p.id, p.doc_date::text as doc_date, p.customer_id, c.name as customer, p.amount::text as amount,
                p.payment_method, p.notes
           from customer_payments p join customers c on c.id = p.customer_id
          where p.reversed_on is null
          order by p.doc_date desc, p.id desc`,
      );
      return { sales, payments, balances: await customerBalances(q), seeCost: can(s.role, "seeCost") };
    } catch (e) {
      fail(e);
    }
  });

export const listLabor = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      const s = await actor(q, context.userId, "attendance");
      const logs = await q<{
        id: number;
        doc_date: string;
        worker: string;
        attendance: string;
        earned_rate: string;
        bonus: string;
        deduction: string;
        computed_pay: string;
        batch_id: number | null;
      }>(
        `select l.id, l.doc_date, w.name as worker, l.attendance, l.earned_rate, l.bonus, l.deduction,
                l.computed_pay, l.batch_id
         from daily_labor_logs l
         join workers w on w.id = l.worker_id
         order by l.doc_date desc, l.id desc limit 200`,
      );
      const payouts = await q<{
        id: number;
        doc_date: string;
        worker: string;
        amount: string;
      }>(
        `select p.id, p.doc_date, w.name as worker, p.amount from payroll_payouts p
         join workers w on w.id = p.worker_id
         where p.reversed_on is null
         order by p.doc_date desc, p.id desc`,
      );
      const balances = await q<{ id: number; name: string; balance: string; rate: string }>(
        `select w.id, w.name, w.base_daily_rate as rate,
           (coalesce((select sum(case when direction='Credit' then amount else -amount end)
                      from opening_balances o where o.party_type='Worker' and o.party_id=w.id),0)
            + coalesce((select sum(computed_pay) from daily_labor_logs l where l.worker_id=w.id),0)
            - coalesce((select sum(amount) from payroll_payouts p where p.worker_id=w.id and p.reversed_on is null),0)
           )::text as balance
         from workers w order by w.name`,
      );
      const hideMoney = !can(s.role, "seeMoney");
      return {
        logs: logs.map((r) => ({
          ...r,
          earned_rate: hideMoney ? null : r.earned_rate,
          bonus: hideMoney ? null : r.bonus,
          deduction: hideMoney ? null : r.deduction,
          computed_pay: hideMoney ? null : r.computed_pay,
        })),
        payouts: hideMoney ? [] : payouts,
        balances: balances.map((b) => ({
          ...b,
          balance: hideMoney ? null : b.balance,
          rate: hideMoney ? null : b.rate,
        })),
      };
    } catch (e) {
      fail(e);
    }
  });

export const listExpenses = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "expenses");
      return q<{
        id: number;
        doc_date: string;
        category_id: number;
        category: string;
        category_ar: string;
        amount: string;
        description: string;
        payment_method: string;
        chamber_id: number | null;
        batch_id: number | null;
        supplier_id: number | null;
        supplier: string | null;
        replaces_id: number | null;
      }>(
        `select e.id, e.doc_date::text as doc_date, e.category_id, c.name_en as category, c.name_ar as category_ar,
                e.amount, e.description, e.payment_method, e.chamber_id, e.batch_id, e.supplier_id,
                s.name as supplier, e.replaces_id
         from expenses_ledger e
         join expense_categories c on c.id = e.category_id
         left join suppliers s on s.id = e.supplier_id
         where e.reversed_on is null
         order by e.doc_date desc, e.id desc`,
      );
    } catch (e) {
      fail(e);
    }
  });

export const listTreasury = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      from: z.string().optional(),
      to: z.string().optional(),
      wallet: z.enum(WALLETS).optional(),
      bookDate: z.string().optional(),
      bookWallet: z.enum(WALLETS).optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "treasury");
      const balances: { wallet: Wallet; balance: string }[] = [];
      for (const w of WALLETS) balances.push({ wallet: w, balance: formatCents(await walletBalance(q, w)) });
      const wallet = data.wallet ?? "Vault";
      const from = data.from ?? "1900-01-01";
      const to = data.to ?? "9999-12-31";
      const bookDate = data.bookDate ?? localTodayISO();
      const bookWallet = data.bookWallet ?? wallet;
      const rows = await q<{
        id: number;
        doc_date: string;
        direction: string;
        wallet: string;
        amount: string;
        description: string;
      }>(
        `select id, doc_date, direction, wallet, amount, description from treasury_ledger
         where doc_date between $1 and $2
           and ($3::text is null or wallet = $3)
         order by doc_date desc, id desc limit 300`,
        [from, to, data.wallet ?? null],
      );
      const rec = await q(`select * from daily_reconciliation order by doc_date desc limit 30`);
      const ownerMoves = await q<{
        id: number;
        doc_date: string;
        direction: "Took" | "PutIn";
        wallet: Wallet;
        amount: string;
        notes: string;
        replaces_id: number | null;
      }>(
        `select id, doc_date::text as doc_date, direction, wallet, amount::text as amount, notes, replaces_id
           from owner_moves where reversed_on is null and doc_date between $1 and $2
          order by doc_date desc, id desc limit 100`,
        [from, to],
      );
      return {
        balances,
        rows,
        ownerMoves,
        rec,
        wallet,
        bookDate,
        openingBook: formatCents(await walletOpeningBook(q, bookWallet, bookDate)),
        vaultOpenToday: formatCents(await walletOpeningBook(q, "Vault", localTodayISO())),
      };
    } catch (e) {
      fail(e);
    }
  });

export const listInventory = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      const s = await actorAny(q, context.userId, ["chambers", "wood", "sales"]);
      const charcoal = await q<{
        id: number;
        grade: string;
        grade_ar: string;
        grade_code: string;
        grade_id: number;
        bag_weight_kg: string;
        bags_remaining: number;
        tons_remaining: string;
        cost_per_bag: string;
        value_piastres: string;
        origin: string;
      }>(
        `select l.id, g.name_en as grade, g.name_ar as grade_ar, g.code as grade_code, l.grade_id,
                l.bag_weight_kg, l.bags_remaining::float8 as bags_remaining, l.tons_remaining::text as tons_remaining,
                l.cost_per_bag, l.value_piastres::text as value_piastres, l.origin
         from charcoal_lots l
         join charcoal_grades g on g.id = l.grade_id
         where l.bags_remaining > 0 order by l.closed_doc_date, l.id`,
      );
      const heldRow = (
        await q<{ v: string }>(
          `select coalesce(sum(value_piastres),0)::text as v
             from charcoal_lots where bags_remaining > 0`,
        )
      )[0];
      const onHand = BigInt(heldRow?.v ?? "0");
      const book = await accountBalance(q, ACCOUNTS.CharcoalInventory);
      const bagTypes = await q<{
        id: number;
        name_en: string;
        name_ar: string;
        weight_kg: string;
        unit_price: string;
        code: string | null;
      }>(
        `select id, name_en, name_ar, weight_kg, unit_price, code from bag_types where is_active order by weight_kg, id`,
      );
      const purchases = await q<{
        id: number;
        doc_date: string;
        supplier_id: number;
        supplier: string;
        grade_id: number;
        grade: string;
        grade_ar: string;
        bag_weight_kg: string;
        bags: number;
        price_per_bag: string;
        total_amount: string;
        payment_method: string;
        notes: string;
        replaces_id: number | null;
      }>(
        `select p.id, p.doc_date, p.supplier_id, s.name as supplier, p.grade_id, g.name_en as grade, g.name_ar as grade_ar,
                p.bag_weight_kg, p.bags::float8 as bags, p.price_per_bag, p.total_amount, p.payment_method, p.notes,
                p.replaces_id
         from charcoal_purchases p
         join suppliers s on s.id = p.supplier_id
         join charcoal_grades g on g.id = p.grade_id
         where p.reversed_on is null
         order by p.doc_date desc, p.id desc`,
      );
      const batches = await q<{
        id: number;
        chamber: string;
        status: string;
        total_bags_produced: number | null;
        total_batch_cost: string | null;
        fifo_wood_cost: string | null;
        total_direct_cost: string | null;
        cost_per_bag: string | null;
      }>(
        `select b.id, ch.name_en as chamber, b.status, b.total_bags_produced, b.total_batch_cost,
                b.fifo_wood_cost, b.total_direct_cost, b.cost_per_bag
         from production_batches b
         join chambers ch on ch.id = b.chamber_id
         order by b.id desc`,
      );
      const hide = !can(s.role, "seeCost");
      return {
        onHandValue: hide ? null : formatCents(onHand),
        charcoalBook: hide ? null : formatCents(book),
        charcoal: charcoal.map((r) => {
          const cents = BigInt(r.value_piastres);
          const bags = Number(r.bags_remaining);
          const rate =
            cents > 0n && bags > 0 ? formatRate6(costPerBag6(cents, bags)) : r.cost_per_bag;
          return {
            ...r,
            cost_per_bag: hide ? null : rate,
            value: hide ? null : formatCents(cents),
          };
        }),
        bagTypes,
        purchases: purchases.map((r) => ({
          ...r,
          doc_date: String(r.doc_date).slice(0, 10),
          price_per_bag: hide ? null : r.price_per_bag,
          total_amount: hide ? null : r.total_amount,
        })),
        batches: batches.map((r) => ({
          ...r,
          fifo_wood_cost: hide ? null : r.fifo_wood_cost,
          total_direct_cost: hide ? null : r.total_direct_cost,
          total_batch_cost: hide ? null : r.total_batch_cost,
          cost_per_bag: hide ? null : r.cost_per_bag,
        })),
      };
    } catch (e) {
      fail(e);
    }
  });

export const listLedgers = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "ledgers");
      const entries = await q<{
        id: number;
        doc_date: string;
        source_type: string;
        source_id: number;
        memo: string;
        lines: { account: string; debit: string; credit: string; memo: string }[] | null;
      }>(
        `select e.id, e.doc_date, e.source_type, e.source_id, e.memo, (
            select json_agg(json_build_object('account', l.account_code, 'debit', l.debit, 'credit', l.credit, 'memo', l.memo) order by l.id)
            from journal_lines l where l.entry_id = e.id
          ) as lines
         from journal_entries e
         order by e.doc_date desc, e.id desc
         limit 200`,
      );
      return { entries, accounts: ACCOUNTS };
    } catch (e) {
      fail(e);
    }
  });

export const listExport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      const s = await actorAny(q, context.userId, ["export", "chambers"]);
      const ships = await q<{
        id: number;
        container_number: string;
        customer: string;
        status: string;
        net_kg: string;
        ship_date: string | null;
        amount_paid: string;
        revenue_egp: string;
        product_cogs: string;
        logistics_cogs: string;
      }>(
        `select e.id, e.container_number, c.name as customer, e.status,
           coalesce((select sum(line_net_kg) from export_pack_lines p where p.shipment_id=e.id),0)::text as net_kg,
           e.ship_date, e.amount_paid, e.revenue_egp, e.product_cogs, e.logistics_cogs
         from export_shipments e
         join customers c on c.id = e.customer_id
         where e.status <> 'Void'
         order by e.doc_date desc, e.id desc`,
      );
      const seeProfit = can(s.role, "seeProfit");
      const seeMoney = can(s.role, "seeMoney");
      return ships.map((r) => ({
        id: r.id,
        container_number: r.container_number,
        customer: r.customer,
        status: r.status,
        net_kg: r.net_kg,
        ship_date: r.ship_date ? String(r.ship_date).slice(0, 10) : null,
        amount_paid: seeMoney ? r.amount_paid : null,
        revenue_egp: seeMoney ? r.revenue_egp : null,
        cogs: can(s.role, "seeCost")
          ? (Number(r.product_cogs) + Number(r.logistics_cogs)).toFixed(2)
          : null,
        margin: seeProfit
          ? (Number(r.revenue_egp) - Number(r.product_cogs) - Number(r.logistics_cogs)).toFixed(2)
          : null,
      }));
    } catch (e) {
      fail(e);
    }
  });

export const listDust = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      const s = await actorAny(q, context.userId, ["chambers", "wood", "sales"]);
      const bag = (
        await q<{ id: number; name_en: string; name_ar: string; weight_kg: string; unit_price: string }>(
          `select id, name_en, name_ar, weight_kg, unit_price from bag_types where code = 'small_dust' and is_active limit 1`,
        )
      )[0] ?? null;
      const lots = await q<{
        id: number;
        bags_remaining: number;
        bag_weight_kg: string;
        cost_per_bag: string;
        closed_doc_date: string;
      }>(
        `select l.id, l.bags_remaining, l.bag_weight_kg, l.cost_per_bag, l.closed_doc_date
           from charcoal_lots l
           join charcoal_grades g on g.id = l.grade_id
          where g.code = 'fines' and l.bags_remaining > 0
          order by l.closed_doc_date, l.id`,
      );
      const sales = await q<{
        id: number;
        doc_date: string;
        customer: string;
        quantity_bags: number;
        revenue: string;
        amount_paid: string;
      }>(
        `select st.id, st.doc_date, c.name as customer, st.quantity_bags::float8 as quantity_bags, st.revenue, st.amount_paid
           from sales_transactions st
           join customers c on c.id = st.customer_id
           join charcoal_grades g on g.id = st.grade_id
          where g.code = 'fines' and st.reversed_on is null
          order by st.doc_date desc, st.id desc`,
      );
      const hide = !can(s.role, "seeCost");
      const hideMoney = !can(s.role, "seeMoney");
      const summed = sumDustOnHand(
        lots.map((l) => ({ bags: l.bags_remaining, kgEach: l.bag_weight_kg })),
      );
      return {
        bag,
        bags: summed.bags,
        kg: summed.kg,
        lots: lots.map((l) => ({
          ...l,
          bags_remaining: formatScaled(parseBags3(l.bags_remaining), 3),
          closed_doc_date: String(l.closed_doc_date).slice(0, 10),
          cost_per_bag: hide ? null : l.cost_per_bag,
        })),
        sales: sales.map((r) => ({
          ...r,
          doc_date: String(r.doc_date).slice(0, 10),
          revenue: hideMoney ? null : r.revenue,
          amount_paid: hideMoney ? null : r.amount_paid,
        })),
      };
    } catch (e) {
      fail(e);
    }
  });

export const getBagStock = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ gradeId: z.number(), bagWeightKg: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actorAny(q, context.userId, ["sales", "chambers", "wood"]);
      const row = (
        await q<{ n: string }>(
          `select coalesce(sum(bags_remaining),0)::text as n from charcoal_lots
           where grade_id = $1 and bag_weight_kg = $2::numeric`,
          [data.gradeId, data.bagWeightKg],
        )
      )[0];
      return { bags: Number(row?.n ?? 0) };
    } catch (e) {
      fail(e);
    }
  });

export const getCustomerMovements = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ customerId: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "sales");
      const sales = (await customerMoves(q, data.customerId)).map((m) => ({
        id: m.id,
        doc_date: m.docDate,
        kind: m.kind,
        bags: m.bags,
        amount: m.amount,
        paid: m.amount.startsWith("-") ? m.amount.slice(1) : "0.00",
      }));
      const customer = (
        await q<{ id: number; name: string; customer_type: string; phone: string }>(
          `select id, name, customer_type, phone from customers where id = $1`,
          [data.customerId],
        )
      )[0] ?? null;
      return { customer, sales };
    } catch (e) {
      fail(e);
    }
  });
