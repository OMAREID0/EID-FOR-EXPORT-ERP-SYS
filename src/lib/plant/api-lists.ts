import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actor, actorAny, fail, monthZ } from "./api-shared";
import { inMonth, newestOnly, paperDay } from "./month-list";
import { localTodayISO } from "./dates";
import { getQ } from "./tx";
import { can } from "./rbac";
import { customerBalances, customerMoves, supplierBalances } from "./party-balance";
import { SALE_FIGURES } from "./sale-figures";
import { accountBalance, lastWoodCount, settledCostPerBag, tonsSinceSettled } from "./posting";
import { costPerBag6, formatCents, formatRate6, formatScaled, formatTons, parseBags3, parseTons } from "./decimal";
import { sumDustOnHand } from "./units";
import { ACCOUNTS, type PaymentMethod, type SaleChannel, type SaleCostKind, type Wallet } from "./types";
import { AGE_BUCKETS, ageBucket, ageDaysNow } from "./wood-age";

export const listWood = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(monthZ)
  .handler(async ({ context, data }) => {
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
        `select d.id, ${paperDay("WoodDelivery", "d")}::text as doc_date, d.supplier_id, d.wood_type_id, d.weight_tons::text as weight_tons,
                d.price_per_ton::text as price_per_ton, d.total_amount::text as total_amount,
                d.unloading_cost::text as unloading_cost, d.unloading_method, d.notes, d.replaces_id, s.name as supplier, t.name_en as wood_type, t.name_ar as wood_type_ar,
                -- The piles of this truck, as typed. The correction form starts from them.
                (select json_agg(json_build_object('weightTons', l.tons_original::text, 'ageUnit', l.age_input_unit,
                                                   'ageValue', l.age_input_value, 'notes', l.notes) order by l.id)
                   from wood_lots l where l.delivery_id = d.id) as patches
         from wood_deliveries d
         join suppliers s on s.id = d.supplier_id
         join wood_types t on t.id = d.wood_type_id
         where d.reversed_on is null and ${inMonth(paperDay("WoodDelivery", "d"))}
         order by ${paperDay("WoodDelivery", "d")} desc, d.id desc ${newestOnly()}`,
        [data?.month ?? null],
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
        `select p.id, ${paperDay("SupplierPayment", "p")}::text as doc_date, p.supplier_id, s.name as supplier, p.amount::text as amount,
                p.payment_method, p.notes, p.replaces_id,
                (p.purchase_id is not null or p.packing_purchase_id is not null) as part_of_purchase
         from supplier_payments p
         join suppliers s on s.id = p.supplier_id
         where p.reversed_on is null and ${inMonth(paperDay("SupplierPayment", "p"))}
         order by ${paperDay("SupplierPayment", "p")} desc, p.id desc ${newestOnly()}`,
        [data?.month ?? null],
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
          lastCount: await lastWoodCount(q, type.id),
          tonsSince: formatTons(await tonsSinceSettled(q, type.id)),
        });
      }
      return { deliveries, payments, balances, types, counts, piles };
    } catch (e) {
      fail(e);
    }
  });

export const listWoodType = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ code: z.string(), month: z.string().optional() }))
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
          where wood_type_id = $1 and tons_remaining > 0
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
        `select d.id, ${paperDay("WoodDelivery", "d")}::text as doc_date, s.name as supplier, d.weight_tons, d.total_amount, d.unloading_cost
         from wood_deliveries d join suppliers s on s.id = d.supplier_id
         where d.wood_type_id = $1 and d.reversed_on is null and ${inMonth(paperDay("WoodDelivery", "d"), 2)}
         order by ${paperDay("WoodDelivery", "d")} desc, d.id desc ${newestOnly(2)}`,
        [type.id, data.month ?? null],
      );
      const totals = (await q<{ incoming_tons: string; remaining_tons: string }>(
        `select coalesce(sum(tons_original) filter (where origin <> 'Count' and cancelled_on is null),0)::text as incoming_tons,
                coalesce(sum(tons_remaining),0)::text as remaining_tons
         from wood_lots where wood_type_id = $1`,
        [type.id],
      ))[0]!;
      const hide = !can(s.role, "seeCost");
      const today = localTodayISO();
      const lotsOut = lots.map((l) => {
        const cut = String(l.cut_date).slice(0, 10);
        const days = ageDaysNow(cut, today);
        return {
          ...l,
          cost_per_ton: hide ? null : l.cost_per_ton,
          cut_date: cut,
          age_days_now: days,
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
  .validator(z.object({ month: z.string().optional(), unpaid: z.boolean().optional() }).optional())
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      const s = await actor(q, context.userId, "sales");
      const sales = await q<{
        id: number;
        /** The number on the paper the customer holds. A correction keeps it. */
        paper_number: number;
        doc_date: string;
        customer_id: number;
        customer: string;
        grade_id: number;
        grade: string;
        grade_ar: string;
        grade_code: string;
        bag_weight_kg: string;
        quantity_bags: number;
        /** Raw bags that left the store, with the ones that were cut as dust. */
        yard_bags: number;
        dust_percent: string | null;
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
            select st.id, plant_paper_number('Sale', st.id) as paper_number, ${paperDay("Sale", "st")}::text as doc_date, st.customer_id, c.name as customer, st.grade_id,
                   g.name_en as grade, g.name_ar as grade_ar, g.code as grade_code,
                   st.bag_weight_kg::text as bag_weight_kg, st.quantity_bags::float8 as quantity_bags,
                   coalesce(st.yard_bags, st.quantity_bags)::float8 as yard_bags, st.dust_percent::text as dust_percent, st.bag_count, st.average_bag_kg::text as average_bag_kg, st.bag_type_id, st.channel,
                   st.total_weight_tons::text as total_weight_tons, trim_scale(st.unit_price)::text as unit_price,
                   st.revenue, st.amount_paid::text as amount_paid, coalesce(p.amount, 0)::text as paid_with_sale,
                   p.wallet as paid_wallet, st.payment_method, st.notes, st.replaces_id,
                   (select json_agg(json_build_object('kind', k.kind, 'amount', k.amount::text,
                                                      'paymentMethod', k.payment_method, 'supplierId', k.supplier_id)
                                    order by k.id)
                      from sale_costs k where k.sale_id = st.id) as costs,
                   (select json_agg(json_build_object('itemId', m.item_id, 'quantity', -m.quantity) order by m.id)
                      from packing_moves m where m.source_type = 'Sale' and m.source_id = st.id) as packing,
                   f.charcoal_cost, f.selling
              from sales_transactions st
              ${SALE_FIGURES}
              join customers c on c.id = st.customer_id
              join charcoal_grades g on g.id = st.grade_id
              left join sale_payments p on p.sale_id = st.id and p.with_sale and p.reversed_on is null
             where st.reversed_on is null and ${inMonth(paperDay("Sale", "st"), 3)} and (not $4::boolean or st.amount_paid < st.revenue)
             order by ${paperDay("Sale", "st")} desc, st.id desc ${data?.unpaid ? "" : newestOnly(3)}) x
          order by x.doc_date desc, x.id desc`,
        [can(s.role, "seeCost"), can(s.role, "seeProfit"), data?.month ?? null, data?.unpaid ?? false],
      );
      const payments = await q<{
        id: number;
        doc_date: string;
        customer_id: number;
        customer: string;
        amount: string;
        /** Part of it that is exchange profit on a debt of the first day. */
        exchange: string;
        payment_method: string;
        notes: string;
      }>(
        `select p.id, ${paperDay("CustomerPayment", "p")}::text as doc_date, p.customer_id, c.name as customer, (p.amount + p.exchange)::text as amount,
                p.exchange::text as exchange, p.payment_method, p.notes
           from customer_payments p join customers c on c.id = p.customer_id
          where p.reversed_on is null and ${inMonth(paperDay("CustomerPayment", "p"))}
          order by ${paperDay("CustomerPayment", "p")} desc, p.id desc ${newestOnly()}`,
        [data?.month ?? null],
      );
      return { sales, payments, balances: await customerBalances(q), seeCost: can(s.role, "seeCost") };
    } catch (e) {
      fail(e);
    }
  });

/** Every customer with what he owes. */
export const listCustomers = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "sales");
      return customerBalances(q);
    } catch (e) {
      fail(e);
    }
  });

export const listExpenses = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(monthZ)
  .handler(async ({ context, data }) => {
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
        `select e.id, ${paperDay("Expense", "e")}::text as doc_date, e.category_id, c.name_en as category, c.name_ar as category_ar,
                e.amount, e.description, e.payment_method, e.chamber_id, e.batch_id, e.supplier_id,
                s.name as supplier, e.replaces_id
         from expenses_ledger e
         join expense_categories c on c.id = e.category_id
         left join suppliers s on s.id = e.supplier_id
         where e.reversed_on is null and ${inMonth(paperDay("Expense", "e"))}
         order by ${paperDay("Expense", "e")} desc, e.id desc ${newestOnly()}`,
        [data?.month ?? null],
      );
    } catch (e) {
      fail(e);
    }
  });

export const listInventory = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(monthZ)
  .handler(async ({ context, data }) => {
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
        costs: {
          id: number; doc_date: string; amount: number; payment_method: string; description: string; replaces_id: number | null;
        }[];
      }>(
        `select p.id, ${paperDay("CharcoalPurchase", "p")}::text as doc_date, p.supplier_id, s.name as supplier, p.grade_id, g.name_en as grade, g.name_ar as grade_ar,
                p.bag_weight_kg, p.bags::float8 as bags, trim_scale(p.price_per_bag)::text as price_per_bag, p.total_amount, p.payment_method, p.notes,
                p.replaces_id,
                (select coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object('doc_date', ${paperDay("PurchaseCost", "c")}) order by c.id), '[]')
                   from purchase_costs c
                  where c.purchase_id = p.id and c.reversed_on is null) as costs
         from charcoal_purchases p
         join suppliers s on s.id = p.supplier_id
         join charcoal_grades g on g.id = p.grade_id
         where p.reversed_on is null and ${inMonth(paperDay("CharcoalPurchase", "p"))}
         order by ${paperDay("CharcoalPurchase", "p")} desc, p.id desc ${newestOnly()}`,
        [data?.month ?? null],
      );
      const batches = await q<{
        id: number;
        chamber_id: number;
        status: string;
        total_bags_produced: number | null;
        total_batch_cost: string | null;
        fifo_wood_cost: string | null;
        total_direct_cost: string | null;
        cost_per_bag: string | null;
      }>(
        `select b.id, b.chamber_id, b.status, b.total_bags_produced, b.total_batch_cost,
                b.fifo_wood_cost, b.total_direct_cost, b.cost_per_bag
         from production_batches b
         where ${inMonth("coalesce(b.end_doc_date, b.start_doc_date)")} order by b.id desc ${newestOnly()}`,
        [data?.month ?? null],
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
          price_per_bag: hide ? null : r.price_per_bag,
          total_amount: hide ? null : r.total_amount,
          costs: hide ? [] : r.costs,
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

export const listDust = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(monthZ)
  .handler(async ({ context, data }) => {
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
        paper_number: number;
        doc_date: string;
        customer_id: number;
        customer: string;
        bag_weight_kg: string;
        quantity_bags: number;
        unit_price: string;
        revenue: string;
        amount_paid: string;
        paid_with_sale: string;
        paid_wallet: Wallet | null;
        payment_method: PaymentMethod;
        replaces_id: number | null;
      }>(
        `select st.id, plant_paper_number('Sale', st.id) as paper_number, ${paperDay("Sale", "st")}::text as doc_date, st.customer_id, c.name as customer,
                st.bag_weight_kg::text as bag_weight_kg, st.quantity_bags::float8 as quantity_bags,
                trim_scale(st.unit_price)::text as unit_price, st.revenue, st.amount_paid,
                coalesce(p.amount, 0)::text as paid_with_sale, p.wallet as paid_wallet, st.payment_method, st.replaces_id
           from sales_transactions st
           join customers c on c.id = st.customer_id
           join charcoal_grades g on g.id = st.grade_id
           left join sale_payments p on p.sale_id = st.id and p.with_sale and p.reversed_on is null
          where g.code = 'fines' and st.reversed_on is null and ${inMonth(paperDay("Sale", "st"))}
          order by ${paperDay("Sale", "st")} desc, st.id desc ${newestOnly()}`,
        [data?.month ?? null],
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
          unit_price: hideMoney ? null : r.unit_price,
          revenue: hideMoney ? null : r.revenue,
          amount_paid: hideMoney ? null : r.amount_paid,
          paid_with_sale: hideMoney ? "0" : r.paid_with_sale,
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
        number: m.number,
        doc_date: m.docDate,
        kind: m.kind,
        amount: m.amount,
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
