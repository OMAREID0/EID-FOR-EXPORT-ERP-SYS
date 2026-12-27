import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { PlantError } from "./errors";
import {
  addBatchDirectCost,
  cancelLoad,
  correctCharcoalPurchase,
  correctPlain,
  correctSale,
  correctWoodDelivery,
  finishBatch,
  postCustomerPayment,
  postExpense,
  postExportPayment,
  postLaborLog,
  postOpening,
  postOwnerMove,
  postPayroll,
  postReconciliation,
  postSale,
  postSalePayment,
  postSupplierPayment,
  postWoodDelivery,
  postCharcoalPurchase,
  postContainerCost,
  previewCloseBatch,
  previewContainerTake,
  previewWoodConsume,
  createContainer,
  invoiceContainer,
  replacePackLines,
  settleWoodPile,
  reverseContainer,
  shipContainer,
  deleteContainer,
  updateContainerHeader,
  addContainerFile,
  deleteContainerFile,
  reopenBatch,
  setBatchStatus,
  setChamberMaintenance,
  setStepDate,
  startLine,
} from "./posting";
import { costTrace, loadCounts } from "./cost-trace";
import { LABOR_KINDS } from "./labor-targets";
import { deleteRate, RATE_KINDS, type RateKind, saveRate } from "./rates";
import { can } from "./rbac";
import { getQ, withTx } from "./tx";
import {
  ATTENDANCE,
  CASH_METHODS,
  CONTAINER_COST_KINDS,
  PARTY_TYPES,
  PAYMENT_METHODS,
  SALE_CHANNELS,
  SALE_COST_KINDS,
  WALLETS,
} from "./types";
import { parseCents } from "./decimal";
import { actor, actorAny, fail } from "./api-shared";
import { assertBagName, assertBagWeightKg } from "./validate";

const cashMethodZ = z.enum(CASH_METHODS);
const payMethodZ = z.enum([...CASH_METHODS, "CreditOnAccount"]);
const walletZ = z.enum(WALLETS);

/** With `corrects`, the new document takes the place of that one. */
const correctsZ = { corrects: z.number().int().positive().optional() };
const packingZ = z.array(z.object({ itemId: z.number(), quantity: z.number() })).optional();

const woodPatchZ = z.object({
  weightTons: z.string(),
  ageUnit: z.enum(["NOW", "DAYS", "WEEKS", "MONTHS"]),
  ageValue: z.number().int(),
  notes: z.string().optional(),
});

export const saveWoodDelivery = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      supplierId: z.number(),
      woodTypeId: z.number(),
      weightTons: z.string(),
      pricePerTon: z.string(),
      notes: z.string().optional(),
      clientNonce: z.string(),
      ageUnit: z.enum(["NOW", "DAYS", "WEEKS", "MONTHS"]).optional(),
      ageValue: z.number().int().optional(),
      patches: z.array(woodPatchZ).optional(),
      unloadingCost: z.string().optional(),
      unloadingMethod: payMethodZ.optional(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "wood");
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        return corrects ? correctWoodDelivery(q, corrects, args) : postWoodDelivery(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveWoodCount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      woodTypeId: z.number(),
      tonsCounted: z.string(),
      tonsToLoad: z.string().optional(),
      pricePerTon: z.string().optional(),
      notes: z.string().optional(),
      clientNonce: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "wood");
        return settleWoodPile(q, { ...data, createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveSupplierPayment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      supplierId: z.number(),
      amount: z.string(),
      paymentMethod: cashMethodZ,
      notes: z.string().optional(),
      clientNonce: z.string(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "wood");
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        return corrects ? correctPlain(q, "SupplierPayment", corrects, args, postSupplierPayment) : postSupplierPayment(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveBagType = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      id: z.number().optional(),
      nameEn: z.string(),
      nameAr: z.string().optional(),
      weightKg: z.string(),
      unitPrice: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actorAny(q, context.userId, ["sales", "settings"]);
        assertBagWeightKg(data.weightKg);
        parseCents(data.unitPrice);
        const nameEn = data.nameEn.trim();
        const nameAr = (data.nameAr ?? "").trim() || nameEn;
        assertBagName(nameEn);
        let id = data.id;
        if (id) {
          const existing = await q<{ id: number }>(`select id from bag_types where id = $1`, [id]);
          if (!existing[0]) throw new PlantError("VALIDATION", "Bag type not found.", 404);
          await q(
            `update bag_types set name_en=$1, name_ar=$2, weight_kg=$3, unit_price=$4 where id=$5`,
            [nameEn, nameAr, data.weightKg, data.unitPrice, id],
          );
        } else {
          const row = (await q<{ id: number }>(
            `insert into bag_types (name_en, name_ar, weight_kg, unit_price)
             values ($1,$2,$3,$4) returning id`,
            [nameEn, nameAr, data.weightKg, data.unitPrice],
          ))[0];
          id = row?.id;
        }
        await q(`insert into bag_weights (kg) values ($1) on conflict (kg) do nothing`, [data.weightKg]);
        return { id };
      });
    } catch (e) {
      fail(e);
    }
  });

export const removeBagType = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actorAny(q, context.userId, ["sales", "settings"]);
        const row = (
          await q<{ id: number; code: string | null }>(
            `select id, code from bag_types where id = $1 and is_active`,
            [data.id],
          )
        )[0];
        if (!row) throw new PlantError("VALIDATION", "Bag type not found.", 404);
        if (row.code === "small_dust") throw new PlantError("VALIDATION", "The dust bag type stays.");
        await q(`update bag_types set is_active = false where id = $1`, [data.id]);
        return { id: data.id };
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveStartBatch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      chamberIds: z.array(z.number()).min(1),
      species: z.array(z.object({ woodTypeId: z.number(), tons: z.string() })).min(1),
      startDocDate: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "startBatch");
        return startLine(q, { ...data, createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveBatchStatus = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ batchId: z.number(), status: z.enum(["InProgress", "Cooling", "Unloading"]), docDate: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "startBatch");
        await setBatchStatus(q, { ...data, userId: s.userId });
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveDirectCost = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      batchId: z.number(),
      categoryId: z.number(),
      amount: z.string(),
      paymentMethod: payMethodZ,
      docDate: z.string(),
      description: z.string(),
      supplierId: z.number().nullable().optional(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "expenses");
        const { corrects, ...typed } = data;
        const args = { ...typed, createdBy: s.userId };
        return corrects ? correctPlain(q, "RunCost", corrects, args, addBatchDirectCost) : addBatchDirectCost(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

export const getWoodTakePreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({
    woodTypeId: z.number(),
    woodConsumedTons: z.string(),
    asOfDate: z.string().optional(),
  }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      const s = await actorAny(q, context.userId, ["startBatch", "wood"]);
      const p = await previewWoodConsume(q, data);
      if (!can(s.role, "seeCost")) return { ...p, fifoWoodCost: null };
      return p;
    } catch (e) {
      fail(e);
    }
  });

export const getClosePreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      batchId: z.number(),
      totalBags: z.number().optional(),
      bagWeightKg: z.string().optional(),
      averageBagKg: z.string().optional(),
      endDocDate: z.string().optional(),
      marketPrices: z.array(z.object({ woodTypeId: z.number(), price: z.string() })).optional(),
      overheadRate: z.string().optional(),
      packing: packingZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      const s = await actor(q, context.userId, "closeBatch");
      const { batchId, ...input } = data;
      const p = await previewCloseBatch(q, batchId, input);
      if (can(s.role, "seeCost")) return p;
      return {
        ...p,
        fifoWoodCost: null,
        directCost: null,
        overheadRate: null,
        overhead: null,
        totalBatchCost: null,
        costPerBag: null,
        costs: p.costs.map((c) => ({ ...c, amount: null })),
        species: p.species.map((x) => ({
          ...x, woodCost: null, cost: null, costPerBag: null, marketPrice: null, internal: null,
        })),
      };
    } catch (e) {
      fail(e);
    }
  });

export const saveFinishBatch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      batchId: z.number(),
      totalBags: z.number(),
      bagTypeId: z.number(),
      averageBagKg: z.string().optional(),
      endDocDate: z.string(),
      marketPrices: z.array(z.object({ woodTypeId: z.number(), price: z.string() })).optional(),
      overheadRate: z.string().optional(),
      packing: packingZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "closeBatch");
        const r = await finishBatch(q, { ...data, closedBy: s.userId });
        if (!can(s.role, "seeCost")) {
          return { ...r, totalBatchCost: null, costPerBag: null, yieldPercent: null };
        }
        return r;
      });
    } catch (e) {
      fail(e);
    }
  });

/** Closed runs, newest first, with the cost of a bag before and after its wood was counted. */
export const listKilnRuns = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ limit: z.number().int().min(1).max(500) }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "seeCost");
      const rows = await q<{ id: number }>(
        `select id from production_batches where status = 'Closed' order by end_doc_date desc, id desc limit $1`,
        [data.limit],
      );
      const counts = await loadCounts(q);
      const runs = [];
      for (const row of rows) runs.push(await costTrace(q, row.id, counts));
      return runs;
    } catch (e) {
      fail(e);
    }
  });

export const saveRateValue = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ kind: z.enum(RATE_KINDS), key: z.string(), fromDate: z.string(), value: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "settings");
        return saveRate(q, { ...data, createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const removeRateValue = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "settings");
        await deleteRate(q, { id: data.id, createdBy: s.userId });
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const listRates = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "settings");
      return q<{ id: number; kind: RateKind; key: string; from_date: string; value: string }>(
        `select id, kind, key, from_date::text as from_date, value::text as value from dated_rates
          order by kind, key, from_date desc`,
      );
    } catch (e) {
      fail(e);
    }
  });

export const saveStepDate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ batchId: z.number(), status: z.enum(["InProgress", "Cooling", "Unloading"]), docDate: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "startBatch");
        await setStepDate(q, { ...data, userId: s.userId });
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveCancelLoad = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ batchId: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "startBatch");
        return cancelLoad(q, { ...data, userId: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveReopenBatch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ batchId: z.number(), reason: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "reopen");
        await reopenBatch(q, { ...data, userId: s.userId });
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveMaintenance = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ chamberId: z.number(), on: z.boolean() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "startBatch");
        await setChamberMaintenance(q, { ...data, userId: s.userId });
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveSale = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      customerId: z.number(),
      gradeId: z.number(),
      bagWeightKg: z.string(),
      quantityBags: z.number(),
      unitPrice: z.string(),
      bagCount: z.number().nullable().optional(),
      averageBagKg: z.string().nullable().optional(),
      bagTypeId: z.number().nullable().optional(),
      amountPaid: z.string(),
      paymentMethod: z.enum(PAYMENT_METHODS),
      paidWallet: walletZ.optional(),
      channel: z.enum(SALE_CHANNELS).optional(),
      packing: packingZ,
      costs: z
        .array(
          z.object({
            kind: z.enum(SALE_COST_KINDS),
            amount: z.string(),
            paymentMethod: payMethodZ,
            supplierId: z.number().nullable().optional(),
          }),
        )
        .optional(),
      notes: z.string().optional(),
      clientNonce: z.string(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "sales");
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        const r = corrects ? await correctSale(q, corrects, args) : await postSale(q, args);
        if (!can(s.role, "seeCost")) return { id: r.id, revenue: r.revenue, weightTons: r.weightTons, cogs: null };
        return r;
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveCustomerPayment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      customerId: z.number(),
      amount: z.string(),
      paymentMethod: cashMethodZ,
      notes: z.string().optional(),
      clientNonce: z.string(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "sales");
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        return corrects ? correctPlain(q, "CustomerPayment", corrects, args, postCustomerPayment) : postCustomerPayment(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveSalePayment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      saleId: z.number(),
      docDate: z.string(),
      amount: z.string(),
      wallet: walletZ,
      notes: z.string().optional(),
      clientNonce: z.string(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "sales");
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        return corrects ? correctPlain(q, "SalePayment", corrects, args, postSalePayment) : postSalePayment(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveLabor = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      workerId: z.number(),
      attendance: z.enum(ATTENDANCE),
      nightShift: z.boolean().optional(),
      dayRate: z.string().optional(),
      nightRate: z.string().optional(),
      bonus: z.string().optional(),
      deduction: z.string().optional(),
      targets: z.array(z.object({ kind: z.enum(LABOR_KINDS), id: z.number().int().optional() })).optional(),
      notes: z.string().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "attendance");
        return postLaborLog(q, { ...data, notes: data.notes ?? "", createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const savePayroll = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      periodFrom: z.string(),
      periodTo: z.string(),
      workerId: z.number(),
      amount: z.string(),
      paymentMethod: cashMethodZ,
      docDate: z.string(),
      clientNonce: z.string(),
      advance: z.boolean().optional(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "laborPayout");
        const { corrects, ...typed } = data;
        const args = { ...typed, createdBy: s.userId };
        return corrects ? correctPlain(q, "Payroll", corrects, args, postPayroll) : postPayroll(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveExpense = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      categoryId: z.number(),
      amount: z.string(),
      paymentMethod: payMethodZ,
      description: z.string(),
      chamberId: z.number().nullable(),
      batchId: z.number().nullable(),
      clientNonce: z.string(),
      supplierId: z.number().nullable().optional(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "expenses");
        const { corrects, ...typed } = data;
        const args = { ...typed, createdBy: s.userId };
        return corrects ? correctPlain(q, "Expense", corrects, args, postExpense) : postExpense(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

const packLineZ = z.object({
  packSizeKg: z.string(),
  bags: z.number(),
  unitPrice: z.string().optional(),
  gradeId: z.number().nullable().optional(),
});

export const saveContainer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      customerId: z.number(),
      docDate: z.string(),
      containerNo: z.string(),
      containerType: z.string().optional(),
      sealNo: z.string().optional(),
      booking: z.string().optional(),
      vesselBl: z.string().optional(),
      loadingPort: z.string().optional(),
      dischargePort: z.string().optional(),
      incoterm: z.string().optional(),
      laborNotes: z.string().optional(),
      notes: z.string().optional(),
      lines: z.array(packLineZ).min(1),
      clientNonce: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["export", "chambers"]);
        return createContainer(q, {
          customerId: data.customerId,
          docDate: data.docDate,
          containerNo: data.containerNo,
          containerType: data.containerType ?? "",
          sealNo: data.sealNo ?? "",
          booking: data.booking ?? "",
          vesselBl: data.vesselBl ?? "",
          loadingPort: data.loadingPort ?? "",
          dischargePort: data.dischargePort ?? "",
          incoterm: data.incoterm ?? "FOB",
          laborNotes: data.laborNotes ?? "",
          notes: data.notes ?? "",
          lines: data.lines,
          createdBy: s.userId,
          clientNonce: data.clientNonce,
        });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveContainerLines = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      shipmentId: z.number(),
      lines: z.array(packLineZ).min(1),
      laborNotes: z.string().optional(),
      sealNo: z.string().optional(),
      booking: z.string().optional(),
      vesselBl: z.string().optional(),
      containerNo: z.string().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actorAny(q, context.userId, ["export", "chambers"]);
        await replacePackLines(q, data.shipmentId, data.lines);
        await q(
          `update export_shipments
              set labor_notes = coalesce($2, labor_notes),
                  seal_no = coalesce($3, seal_no),
                  booking_ref = coalesce($4, booking_ref),
                  vessel_bl = coalesce($5, vessel_bl),
                  container_number = coalesce($6, container_number)
            where id = $1 and status <> 'Shipped'`,
          [
            data.shipmentId,
            data.laborNotes ?? null,
            data.sealNo ?? null,
            data.booking ?? null,
            data.vesselBl ?? null,
            data.containerNo ?? null,
          ],
        );
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveContainerCost = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      shipmentId: z.number(),
      kind: z.enum(CONTAINER_COST_KINDS),
      docDate: z.string(),
      amount: z.string(),
      paymentMethod: payMethodZ,
      supplierId: z.number().nullable().optional(),
      notes: z.string().optional(),
      clientNonce: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "expenses");
        return postContainerCost(q, {
          ...data,
          notes: data.notes ?? "",
          createdBy: s.userId,
        });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveShipContainer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ shipmentId: z.number(), shipDate: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "export");
        if (s.role === "SiteSupervisor") {
          throw new PlantError("FORBIDDEN", "Supervisor packs counts only.", 403);
        }
        const r = await shipContainer(q, { ...data, createdBy: s.userId });
        if (!can(s.role, "seeCost")) return { ...r, cogs: null, logistics: null };
        return r;
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveContainerInvoice = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      shipmentId: z.number(),
      invoiceDate: z.string(),
      pricePerTon: z.string().nullable().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "export");
        if (s.role === "SiteSupervisor") {
          throw new PlantError("FORBIDDEN", "Supervisor packs counts only.", 403);
        }
        return invoiceContainer(q, {
          shipmentId: data.shipmentId,
          invoiceDate: data.invoiceDate,
          pricePerTon: data.pricePerTon,
          createdBy: s.userId,
        });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveExportPayment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      shipmentId: z.number(),
      docDate: z.string(),
      amount: z.string(),
      wallet: walletZ,
      notes: z.string().optional(),
      clientNonce: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "export");
        if (s.role === "SiteSupervisor") {
          throw new PlantError("FORBIDDEN", "Supervisor packs counts only.", 403);
        }
        return postExportPayment(q, {
          ...data,
          notes: data.notes ?? "",
          createdBy: s.userId,
        });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveReverseContainer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ shipmentId: z.number(), docDate: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "reopen");
        return reverseContainer(q, { ...data, userId: s.userId, role: s.role });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveContainerHeader = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      shipmentId: z.number(),
      customerId: z.number().optional(),
      containerNo: z.string().optional(),
      containerType: z.string().optional(),
      sealNo: z.string().optional(),
      booking: z.string().optional(),
      vesselBl: z.string().optional(),
      loadingPort: z.string().optional(),
      dischargePort: z.string().optional(),
      incoterm: z.string().optional(),
      notes: z.string().optional(),
      laborNotes: z.string().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["export", "chambers"]);
        return updateContainerHeader(q, { ...data, role: s.role });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveDeleteContainer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      shipmentId: z.number(),
      docDate: z.string(),
      reverseCosts: z.boolean().optional(),
      writeOff: z.boolean().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "reopen");
        return deleteContainer(q, {
          shipmentId: data.shipmentId,
          docDate: data.docDate,
          reverseCosts: data.reverseCosts,
          writeOff: data.writeOff,
          userId: s.userId,
          role: s.role,
        });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveContainerFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      shipmentId: z.number(),
      fileType: z.enum(["CommercialInvoice", "PackingList", "ShippingRequest", "BillOfLading", "Other"]),
      originalName: z.string(),
      mime: z.string(),
      base64: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["export", "chambers"]);
        return addContainerFile(q, { ...data, uploadedBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveDeleteContainerFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ fileId: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["export", "expenses"]);
        if (s.role === "SiteSupervisor") {
          throw new PlantError("FORBIDDEN", "Supervisor cannot delete files.", 403);
        }
        return deleteContainerFile(q, data);
      });
    } catch (e) {
      fail(e);
    }
  });

export const getContainerPreview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ lines: z.array(packLineZ) }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actorAny(q, context.userId, ["export", "chambers"]);
      return previewContainerTake(q, data);
    } catch (e) {
      fail(e);
    }
  });

export const saveOwnerMove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      direction: z.enum(["Took", "PutIn"]),
      wallet: walletZ,
      amount: z.string(),
      notes: z.string().optional(),
      clientNonce: z.string(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "treasury");
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        return corrects ? correctPlain(q, "OwnerMove", corrects, args, postOwnerMove) : postOwnerMove(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveReconcile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      wallet: walletZ,
      countedCash: z.string(),
      notes: z.string().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "treasury");
        return postReconciliation(q, { ...data, notes: data.notes ?? "", createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveOpening = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      partyType: z.enum(PARTY_TYPES),
      partyId: z.number().nullable(),
      accountCode: z.string(),
      docDate: z.string(),
      amount: z.string(),
      direction: z.enum(["Debit", "Credit"]),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "openings");
        return {
          id: await postOpening(q, {
            ...data,
            amount: parseCents(data.amount),
            createdBy: s.userId,
          }),
        };
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveCharcoalPurchase = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      supplierId: z.number(),
      gradeId: z.number(),
      bagWeightKg: z.string(),
      bags: z.number(),
      pricePerBag: z.string(),
      paymentMethod: payMethodZ,
      notes: z.string().optional(),
      clientNonce: z.string(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["wood", "sales"]);
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        return corrects ? correctCharcoalPurchase(q, corrects, args) : postCharcoalPurchase(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });
