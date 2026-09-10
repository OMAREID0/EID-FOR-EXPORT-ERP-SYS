import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actor, actorAny, fail } from "./api-shared";
import { getQ } from "./tx";
import { can } from "./rbac";
import { walletBalance, walletOpeningBook } from "./posting";
import { formatCents } from "./decimal";
import { ACCOUNTS } from "./types";

export const listWood = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "wood");
      const deliveries = await q(
        `select d.*, s.name as supplier, t.code as wood_code, t.name_en as wood_type, t.name_ar as wood_type_ar
         from wood_deliveries d
         join suppliers s on s.id = d.supplier_id
         join wood_types t on t.id = d.wood_type_id
         order by d.doc_date desc, d.id desc`,
      );
      const payments = await q(
        `select p.*, s.name as supplier from supplier_payments p
         join suppliers s on s.id = p.supplier_id
         order by p.doc_date desc, p.id desc`,
      );
      const lots = await q(
        `select l.*, t.code as wood_code, t.name_en as wood_type, t.name_ar as wood_type_ar from wood_lots l
         join wood_types t on t.id = l.wood_type_id
         order by l.doc_date, l.id`,
      );
      const balances = await q<{ id: number; name: string; balance: string }>(
        `select s.id, s.name,
           (coalesce((select sum(case when direction='Credit' then amount else -amount end)
                      from opening_balances o where o.party_type='Supplier' and o.party_id=s.id),0)
            + coalesce((select sum(total_amount) from wood_deliveries d where d.supplier_id=s.id),0)
            + coalesce((select sum(total_amount) from charcoal_purchases cp where cp.supplier_id=s.id),0)
            + coalesce((select sum(amount) from expenses_ledger e
                        where e.supplier_id=s.id and e.payment_method='CreditOnAccount'),0)
            + coalesce((select sum(amount) from batch_direct_costs d
                        where d.supplier_id=s.id and d.payment_method='CreditOnAccount' and d.source_type='Direct'),0)
            - coalesce((select sum(amount) from supplier_payments p where p.supplier_id=s.id),0)
           )::text as balance
         from suppliers s order by s.name`,
      );
      const types = await q<{
        id: number;
        code: string;
        name_en: string;
        name_ar: string;
        incoming_tons: string;
        remaining_tons: string;
      }>(
        `select t.id, t.code, t.name_en, t.name_ar,
                coalesce(sum(l.tons_original),0)::text as incoming_tons,
                coalesce(sum(l.tons_remaining),0)::text as remaining_tons
         from wood_types t
         left join wood_lots l on l.wood_type_id = t.id
         group by t.id, t.code, t.name_en, t.name_ar
         order by t.id`,
      );
      return { deliveries, payments, lots, balances, types };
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
        unit_cost: string;
        doc_date: string;
      }>(
        `select id, tons_original, tons_remaining, unit_cost, doc_date from wood_lots
         where wood_type_id = $1 order by doc_date, id`,
        [type.id],
      );
      const deliveries = await q<{
        id: number;
        doc_date: string;
        supplier: string;
        weight_tons: string;
        total_amount: string;
      }>(
        `select d.id, d.doc_date, s.name as supplier, d.weight_tons, d.total_amount
         from wood_deliveries d join suppliers s on s.id = d.supplier_id
         where d.wood_type_id = $1 order by d.doc_date desc, d.id desc`,
        [type.id],
      );
      const totals = (await q<{ incoming_tons: string; remaining_tons: string }>(
        `select coalesce(sum(tons_original),0)::text as incoming_tons,
                coalesce(sum(tons_remaining),0)::text as remaining_tons
         from wood_lots where wood_type_id = $1`,
        [type.id],
      ))[0]!;
      const hide = !can(s.role, "seeCost");
      return {
        type,
        lots: lots.map((l) => ({ ...l, unit_cost: hide ? null : l.unit_cost })),
        deliveries,
        incoming_tons: totals.incoming_tons,
        remaining_tons: totals.remaining_tons,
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
      const sales = await q(
        `select st.*, c.name as customer, g.name_en as grade, g.name_ar as grade_ar
         from sales_transactions st
         join customers c on c.id = st.customer_id
         join charcoal_grades g on g.id = st.grade_id
         order by st.doc_date desc, st.id desc`,
      );
      const payments = await q(
        `select p.*, c.name as customer from customer_payments p
         join customers c on c.id = p.customer_id
         order by p.doc_date desc, p.id desc`,
      );
      const balances = await q<{
        id: number;
        name: string;
        customer_type: string;
        phone: string;
        balance: string;
      }>(
        `select c.id, c.name, c.customer_type, c.phone,
           (coalesce((select sum(case when direction='Debit' then amount else -amount end)
                      from opening_balances o where o.party_type='Customer' and o.party_id=c.id),0)
            + coalesce((select sum(revenue) from sales_transactions s where s.customer_id=c.id),0)
            + coalesce((select sum(revenue_egp) from export_shipments e where e.customer_id=c.id),0)
            - coalesce((select sum(amount_paid) from sales_transactions s where s.customer_id=c.id),0)
            - coalesce((select sum(amount) from customer_payments p where p.customer_id=c.id),0)
           )::text as balance
         from customers c order by c.name`,
      );
      const hide = !can(s.role, "seeCost");
      return {
        sales: hide ? sales.map((row) => ({ ...row, /* cogs hidden via separate query */ })) : sales,
        payments,
        balances,
        seeCost: can(s.role, "seeCost"),
      };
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
         order by p.doc_date desc, p.id desc`,
      );
      const balances = await q<{ id: number; name: string; balance: string; rate: string }>(
        `select w.id, w.name, w.base_daily_rate as rate,
           (coalesce((select sum(case when direction='Credit' then amount else -amount end)
                      from opening_balances o where o.party_type='Worker' and o.party_id=w.id),0)
            + coalesce((select sum(computed_pay) from daily_labor_logs l where l.worker_id=w.id),0)
            - coalesce((select sum(amount) from payroll_payouts p where p.worker_id=w.id),0)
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
        category: string;
        category_ar: string;
        amount: string;
        description: string;
        payment_method: string;
        supplier: string | null;
      }>(
        `select e.id, e.doc_date, c.name_en as category, c.name_ar as category_ar,
                e.amount, e.description, e.payment_method, s.name as supplier
         from expenses_ledger e
         join expense_categories c on c.id = e.category_id
         left join suppliers s on s.id = e.supplier_id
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
      wallet: z.enum(["Vault", "Bank"]).optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "treasury");
      const vault = await walletBalance(q, "Vault");
      const bank = await walletBalance(q, "Bank");
      const wallet = data.wallet ?? "Vault";
      const from = data.from ?? "1900-01-01";
      const to = data.to ?? "9999-12-31";
      const bookDate = data.from ?? new Date().toISOString().slice(0, 10);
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
      return {
        vault: formatCents(vault),
        bank: formatCents(bank),
        rows,
        rec,
        wallet,
        bookDate,
        openingBook: formatCents(await walletOpeningBook(q, wallet, bookDate)),
        vaultOpenToday: formatCents(await walletOpeningBook(q, "Vault", new Date().toISOString().slice(0, 10))),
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
        bag_weight_kg: string;
        bags_remaining: number;
        cost_per_bag: string;
      }>(
        `select l.id, g.name_en as grade, g.name_ar as grade_ar, g.code as grade_code,
                l.bag_weight_kg, l.bags_remaining, l.cost_per_bag
         from charcoal_lots l
         join charcoal_grades g on g.id = l.grade_id
         where l.bags_remaining > 0 order by l.closed_doc_date, l.id`,
      );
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
        supplier: string;
        grade: string;
        grade_ar: string;
        bag_weight_kg: string;
        bags: number;
        price_per_bag: string;
        total_amount: string;
        payment_method: string;
      }>(
        `select p.id, p.doc_date, s.name as supplier, g.name_en as grade, g.name_ar as grade_ar,
                p.bag_weight_kg, p.bags, p.price_per_bag, p.total_amount, p.payment_method
         from charcoal_purchases p
         join suppliers s on s.id = p.supplier_id
         join charcoal_grades g on g.id = p.grade_id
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
        charcoal: charcoal.map((r) => ({ ...r, cost_per_bag: hide ? null : r.cost_per_bag })),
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
      const s = await actor(q, context.userId, "export");
      const ships = await q<{
        id: number;
        doc_date: string;
        customer: string;
        revenue_egp: string;
        cogs: string;
        ship_cost: string;
      }>(
        `select e.id, e.doc_date, c.name as customer, e.revenue_egp,
           (select coalesce(sum(cogs_amount),0) from shipment_load_consumed x where x.shipment_id=e.id) as cogs,
           (select coalesce(sum(amount),0) from shipping_costs sc where sc.shipment_id=e.id) as ship_cost
         from export_shipments e
         join customers c on c.id = e.customer_id
         order by e.doc_date desc, e.id desc`,
      );
      const seeProfit = can(s.role, "seeProfit");
      const seeCost = can(s.role, "seeCost");
      return ships.map((r) => ({
        id: r.id,
        doc_date: r.doc_date,
        customer: r.customer,
        revenue_egp: r.revenue_egp,
        cogs: seeCost ? r.cogs : null,
        ship_cost: r.ship_cost,
        margin: seeProfit
          ? (Number(r.revenue_egp) - Number(r.cogs) - Number(r.ship_cost)).toFixed(2)
          : null,
      }));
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
        await q<{ n: number }>(
          `select coalesce(sum(bags_remaining),0)::int as n from charcoal_lots
           where grade_id = $1 and bag_weight_kg = $2::numeric`,
          [data.gradeId, data.bagWeightKg],
        )
      )[0];
      return { bags: row?.n ?? 0 };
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
      const sales = await q<{
        id: number;
        doc_date: string;
        kind: string;
        bags: number;
        amount: string;
        paid: string;
      }>(
        `select id, doc_date, 'Sale' as kind, quantity_bags as bags, revenue::text as amount, amount_paid::text as paid
         from sales_transactions where customer_id = $1
         union all
         select id, doc_date, 'Receipt', 0, amount::text, amount::text
         from customer_payments where customer_id = $1
         order by 2 desc, 1 desc`,
        [data.customerId],
      );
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
