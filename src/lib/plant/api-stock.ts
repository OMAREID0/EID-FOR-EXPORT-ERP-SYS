import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actor, actorAny, fail, monthZ } from "./api-shared";
import { inMonth, newestOnly, paperDay } from "./month-list";
import { farOff, letCountsStand } from "./counts";
import {
  CORRECT_KINDS,
  addPurchaseCost,
  buyPacking,
  cancelDocument,
  correctPacking,
  correctPlain,
  correctSorting,
  countCharcoal,
  countPacking,
  moveLotToPacking,
  packContainerBags,
  postSortingOrder,
  savePackingItem,
} from "./posting";
import { can } from "./rbac";
import { getQ, withTx } from "./tx";
import { CASH_METHODS, SORTED_GRADES } from "./types";

const payMethodZ = z.enum([...CASH_METHODS, "CreditOnAccount"]);
const usesZ = z.array(z.object({ itemId: z.number(), quantity: z.number() }));

/** Take a posted document back without a new one in its place. */
export const saveCancelDocument = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ kind: z.enum(CORRECT_KINDS), id: z.number(), reason: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "reopen");
        return letCountsStand(q, s.userId, () => cancelDocument(q, { ...data, createdBy: s.userId }));
      });
    } catch (e) {
      fail(e);
    }
  });

/** Transport and other costs of bought charcoal, paid after it came in. */
export const savePurchaseCost = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      purchaseId: z.number(),
      docDate: z.string(),
      amount: z.string(),
      paymentMethod: payMethodZ,
      description: z.string(),
      clientNonce: z.string(),
      corrects: z.number().int().positive().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["expenses", "seeCost"]);
        const { corrects, ...typed } = data;
        const args = { ...typed, createdBy: s.userId };
        return corrects ? correctPlain(q, "PurchaseCost", corrects, args, addPurchaseCost) : addPurchaseCost(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

/* ─────────────── sorting ─────────────── */

export const saveSortingOrder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      inputs: z.array(z.object({ lotId: z.number(), bags: z.number() })).min(1),
      kilos: z.object({ natural: z.string(), dars: z.string(), sinn: z.string(), turaab: z.string() }),
      notes: z.string().optional(),
      clientNonce: z.string(),
      corrects: z.number().int().positive().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["chambers", "wood"]);
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        return letCountsStand(q, s.userId, () => (corrects ? correctSorting(q, corrects, args) : postSortingOrder(q, args)));
      });
    } catch (e) {
      fail(e);
    }
  });

type RawLot = {
  id: number;
  grade: string;
  grade_ar: string;
  average_kg: string;
  bags: number;
  made_on: string;
  batch_id: number | null;
  supplier: string | null;
  /** The last count that missed some of it. What was sorted up to that day gets them back. */
  missed_on: string | null;
};
const RAW_LOT = `l.id, g.name_en as grade, g.name_ar as grade_ar, round(l.tons_original * 1000 / l.bags_original, 3)::text as average_kg,
  l.bags_remaining::float8 as bags, l.closed_doc_date::text as made_on, l.batch_id, s.name as supplier, c.day::text as missed_on`;
const RAW_LOT_NAMES = `from charcoal_lots l join charcoal_grades g on g.id = l.grade_id
  left join charcoal_purchases p on p.id = l.purchase_id left join suppliers s on s.id = p.supplier_id
  left join (select lot_id, max(coalesce(corrects_on, doc_date)) as day from inventory_adjustments
              where reversed_on is null and bags_delta < 0 group by lot_id) c on c.lot_id = l.id`;

/** Raw lots to sort from, and the orders so far. */
export const listSorting = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(monthZ)
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      const s = await actorAny(q, context.userId, ["chambers", "wood"]);
      const lots = await q<RawLot>(
        `select ${RAW_LOT} ${RAW_LOT_NAMES}
          where l.cancelled_on is null and (l.bags_remaining > 0 or c.day is not null) and g.code <> 'fines' and g.code <> all($1::text[])
          order by l.closed_doc_date, l.id`,
        [[...SORTED_GRADES]],
      );
      const orders = await q<{
        id: number;
        doc_date: string;
        status: string;
        input_kg: string;
        expected_kg: string;
        natural: string;
        dars: string;
        sinn: string;
        turaab: string;
        cost: string;
        labor: string;
        notes: string;
        used: boolean;
        replaces_id: number | null;
        inputs: (RawLot & { taken: number })[];
        raw: string;
        raw_ar: string;
      }>(
        `select b.id, ${paperDay("Sorting", "b")}::text as doc_date, b.status, b.input_kg::text as input_kg,
                b.expected_kg::text as expected_kg, b.good_kg::text as natural, b.dars_kg::text as dars,
                b.sinn_kg::text as sinn, b.turaab_kg::text as turaab, b.input_value::text as cost,
                b.labor_cost::text as labor, b.notes, b.replaces_id,
                (select json_agg(x order by x.made_on, x.id) from (
                   select ${RAW_LOT}, i.bags::float8 as taken ${RAW_LOT_NAMES} join preparation_inputs i on i.lot_id = l.id
                    where i.batch_id = b.id) x) as inputs,
                -- What a count missed or found is not used.
                exists (select 1 from preparation_outputs o join charcoal_lots l on l.id = o.lot_id
                         where o.batch_id = b.id and l.bags_remaining <> l.bags_original
                               + coalesce((select sum(m.bags) from internal_moves m where m.lot_id = l.id and m.kind = 'Count'), 0)) as used,
                coalesce((select string_agg(distinct g.name_en, ', ') from preparation_inputs i
                            join charcoal_lots l on l.id = i.lot_id join charcoal_grades g on g.id = l.grade_id
                           where i.batch_id = b.id), '') as raw,
                coalesce((select string_agg(distinct g.name_ar, '، ') from preparation_inputs i
                            join charcoal_lots l on l.id = i.lot_id join charcoal_grades g on g.id = l.grade_id
                           where i.batch_id = b.id), '') as raw_ar
           from preparation_batches b where ${inMonth(paperDay("Sorting", "b"))}
          order by ${paperDay("Sorting", "b")} desc, b.id desc ${newestOnly()}`,
        [data?.month ?? null],
      );
      const hide = !can(s.role, "seeCost");
      return { lots, orders: orders.map((o) => ({ ...o, cost: hide ? null : o.cost, labor: hide ? null : o.labor })) };
    } catch (e) {
      fail(e);
    }
  });

/* ─────────────── counts of charcoal ─────────────── */

export const saveCharcoalCount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ docDate: z.string(), gradeId: z.number(), bagWeightKg: z.string(), counted: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["chambers", "wood"]);
        const r = await countCharcoal(q, { ...data, userId: s.userId, role: s.role });
        return { ...r, warn: farOff(r.difference, data.counted) };
      });
    } catch (e) {
      fail(e);
    }
  });

/* ─────────────── empty bags ─────────────── */

export const listPacking = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(monthZ)
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      const s = await actorAny(q, context.userId, ["chambers", "wood", "sales", "export"]);
      const items = await q<{
        id: number;
        name: string;
        bag_type_id: number | null;
        quantity: number;
        value: string;
        is_active: boolean;
      }>(
        `select id, name, bag_type_id, quantity, round(value_piastres / 100.0, 2)::text as value, is_active
           from packing_items order by name`,
      );
      const purchases = await q<{
        id: number;
        doc_date: string;
        supplier_id: number;
        supplier: string;
        item_id: number;
        item: string;
        quantity: number;
        total_amount: string;
        payment_method: string;
        notes: string;
        replaces_id: number | null;
      }>(
        `select p.id, ${paperDay("PackingPurchase", "p")}::text as doc_date, p.supplier_id, s.name as supplier, p.item_id, i.name as item,
                p.quantity, p.total_amount::text as total_amount, p.payment_method, p.notes, p.replaces_id
           from packing_purchases p
           join packing_items i on i.id = p.item_id
           left join suppliers s on s.id = p.supplier_id
          where p.reversed_on is null and ${inMonth(paperDay("PackingPurchase", "p"))}
          order by ${paperDay("PackingPurchase", "p")} desc, p.id desc ${newestOnly()}`,
        [data?.month ?? null],
      );
      const hide = !can(s.role, "seeCost") && !can(s.role, "seeMoney");
      return {
        items: items.map((i) => ({ ...i, value: hide ? null : i.value })),
        purchases: hide ? [] : purchases,
      };
    } catch (e) {
      fail(e);
    }
  });

export const savePackingKind = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      id: z.number().optional(),
      name: z.string(),
      bagTypeId: z.number().nullable(),
      isActive: z.boolean().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actorAny(q, context.userId, ["wood", "sales", "settings"]);
        return savePackingItem(q, data);
      });
    } catch (e) {
      fail(e);
    }
  });

export const savePackingPurchase = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      itemId: z.number(),
      quantity: z.number(),
      totalAmount: z.string(),
      paymentMethod: payMethodZ,
      supplierId: z.number().nullable(),
      notes: z.string().optional(),
      clientNonce: z.string(),
      corrects: z.number().int().positive().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["wood", "sales"]);
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        return letCountsStand(q, s.userId, () => (corrects ? correctPacking(q, corrects, args) : buyPacking(q, args)));
      });
    } catch (e) {
      fail(e);
    }
  });

export const savePackingCount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ docDate: z.string(), itemId: z.number(), counted: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["wood", "sales"]);
        const r = await countPacking(q, { ...data, createdBy: s.userId });
        return { ...r, warn: farOff(r.quantityDifference, data.counted) };
      });
    } catch (e) {
      fail(e);
    }
  });

/** Empty bags that an older version could only enter as bags of charcoal. */
export const saveLotToPacking = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ lotId: z.number(), itemId: z.number(), docDate: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "reopen");
        return letCountsStand(q, s.userId, () => moveLotToPacking(q, { ...data, createdBy: s.userId }));
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveContainerPacking = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({
    shipmentId: z.number(), docDate: z.string(), uses: usesZ, notes: z.string().optional(), corrects: z.number().int().positive().optional(),
  }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["export", "chambers"]);
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        const r = await letCountsStand(q, s.userId, () =>
          corrects ? correctPlain(q, "ContainerCost", corrects, args, packContainerBags) : packContainerBags(q, args),
        );
        return can(s.role, "seeCost") ? r : { ...r, amount: null };
      });
    } catch (e) {
      fail(e);
    }
  });
