import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { PlantError } from "./errors";
import {
  addBatchDirectCost,
  closeBatch,
  finishBatch,
  postCustomerPayment,
  postExpense,
  postExportShipment,
  postLaborLog,
  postOpening,
  postPayroll,
  postReconciliation,
  postSale,
  postSalePayment,
  postSift,
  postSupplierPayment,
  postWoodDelivery,
  postCharcoalPurchase,
  previewCloseBatch,
  reopenBatch,
  setBatchOutput,
  setBatchStatus,
  setChamberMaintenance,
  startBatch,
} from "./posting";
import { can } from "./rbac";
import { getQ, withTx } from "./tx";
import type { Attendance, BatchStatus } from "./types";
import { parseCents } from "./decimal";
import { actor, actorAny, fail } from "./api-shared";
import { assertBagName, assertBagWeightKg } from "./validate";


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
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "wood");
        return postWoodDelivery(q, { ...data, notes: data.notes ?? "", createdBy: s.userId });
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
      paymentMethod: z.enum(["CashVault", "Bank"]),
      notes: z.string().optional(),
      clientNonce: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "wood");
        return postSupplierPayment(q, {
          ...data,
          notes: data.notes ?? "",
          createdBy: s.userId,
        });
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
        const s = await actorAny(q, context.userId, ["sales", "settings"]);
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

export const saveStartBatch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      chamberId: z.number(),
      woodTypeId: z.number(),
      woodConsumedTons: z.string(),
      startDocDate: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "startBatch");
        return startBatch(q, { ...data, createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveBatchStatus = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ batchId: z.number(), status: z.enum(["Loading", "InProgress", "Cooling", "Unloading", "Closed"]) }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "startBatch");
        await setBatchStatus(q, { batchId: data.batchId, status: data.status as BatchStatus, userId: s.userId });
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveBatchOutput = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      batchId: z.number(),
      totalBags: z.number(),
      bagWeightKg: z.string(),
      charcoalGradeId: z.number(),
      endDocDate: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actor(q, context.userId, "closeBatch");
        await setBatchOutput(q, data);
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
      paymentMethod: z.enum(["CashVault", "Bank", "CreditOnAccount"]),
      docDate: z.string(),
      description: z.string(),
      supplierId: z.number().nullable().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "expenses");
        return addBatchDirectCost(q, { ...data, createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const getClosePreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ batchId: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      const s = await actor(q, context.userId, "closeBatch");
      const p = await previewCloseBatch(q, data.batchId);
      if (!can(s.role, "seeCost")) {
        return {
          ...p,
          fifoWoodCost: null,
          totalDirectCost: null,
          totalBatchCost: null,
          costPerBag: null,
          charcoalValue: null,
          yieldPercent: null,
          costs: p.costs.map((c) => ({ ...c, amount: null })),
          layers: p.layers.map((l) => ({ ...l, unitCost: null, layerCost: null })),
        };
      }
      return p;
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
      charcoalGradeId: z.number(),
      endDocDate: z.string(),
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

export const saveCloseBatch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      batchId: z.number(),
      endDocDate: z.string(),
      acceptAbnormalYield: z.boolean(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "closeBatch");
        if (data.acceptAbnormalYield && s.role !== "Admin") {
          throw new PlantError("FORBIDDEN", "Only Admin can accept abnormal yield.", 403);
        }
        return closeBatch(q, { ...data, closedBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveReopenBatch = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ batchId: z.number(), reason: z.string(), docDate: z.string() }))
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
      amountPaid: z.string(),
      paymentMethod: z.enum(["CashVault", "Bank", "CreditOnAccount", "Mixed"]),
      notes: z.string().optional(),
      clientNonce: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "sales");
        const r = await postSale(q, { ...data, notes: data.notes ?? "", createdBy: s.userId });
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
      paymentMethod: z.enum(["CashVault", "Bank"]),
      notes: z.string().optional(),
      clientNonce: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "sales");
        return postCustomerPayment(q, { ...data, notes: data.notes ?? "", createdBy: s.userId });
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
      wallet: z.enum(["Vault", "Bank"]),
      notes: z.string().optional(),
      clientNonce: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "sales");
        return postSalePayment(q, {
          saleId: data.saleId,
          docDate: data.docDate,
          amount: data.amount,
          wallet: data.wallet,
          notes: data.notes ?? "",
          createdBy: s.userId,
          clientNonce: data.clientNonce,
        });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveSift = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      sourceGradeId: z.number(),
      sourceBagWeightKg: z.string(),
      bagsIn: z.number(),
      bagsGood: z.number(),
      bagsFines: z.number(),
      notes: z.string().optional(),
      clientNonce: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["chambers", "wood", "sales"]);
        const r = await postSift(q, {
          ...data,
          notes: data.notes ?? "",
          createdBy: s.userId,
        });
        if (!can(s.role, "seeCost")) {
          return { id: r.id, bagsGood: r.bagsGood, bagsFines: r.bagsFines, consumedValue: null };
        }
        return r;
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
      attendance: z.enum(["Full", "Half", "Absent"]),
      bonus: z.string().optional(),
      deduction: z.string().optional(),
      chamberId: z.number().nullable(),
      batchId: z.number().nullable(),
      notes: z.string().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "attendance");
        return postLaborLog(q, {
          ...data,
          attendance: data.attendance as Attendance,
          bonus: data.bonus,
          deduction: "0",
          notes: data.notes ?? "",
          createdBy: s.userId,
        });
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
      paymentMethod: z.enum(["CashVault", "Bank"]),
      docDate: z.string(),
      clientNonce: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "laborPayout");
        return postPayroll(q, { ...data, createdBy: s.userId });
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
      paymentMethod: z.enum(["CashVault", "Bank", "CreditOnAccount"]),
      description: z.string(),
      chamberId: z.number().nullable(),
      batchId: z.number().nullable(),
      clientNonce: z.string(),
      supplierId: z.number().nullable().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "expenses");
        return postExpense(q, { ...data, createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveShipment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      customerId: z.number(),
      docDate: z.string(),
      containerType: z.string(),
      containerNumber: z.string(),
      loadingPort: z.string(),
      dischargePort: z.string(),
      bookingRef: z.string(),
      incoterm: z.string(),
      currencyUsd: z.string().nullable(),
      revenueEgp: z.string(),
      notes: z.string().optional(),
      loads: z.array(
        z.object({ gradeId: z.number(), bagWeightKg: z.string(), bags: z.number() }),
      ),
      costs: z.array(
        z.object({
          kind: z.enum(["Inland", "Customs", "Ocean", "Certificates"]),
          amount: z.string(),
          paymentMethod: z.enum(["CashVault", "Bank", "CreditOnAccount"]),
          docDate: z.string(),
        }),
      ),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "export");
        const r = await postExportShipment(q, { ...data, notes: data.notes ?? "", createdBy: s.userId });
        if (!can(s.role, "seeCost")) return { id: r.id, cogs: null };
        return r;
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
      wallet: z.enum(["Vault", "Bank"]),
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
      partyType: z.enum(["Supplier", "Customer", "Worker", "Vault", "Bank"]),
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
      paymentMethod: z.enum(["CashVault", "Bank", "CreditOnAccount"]),
      notes: z.string().optional(),
      clientNonce: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["wood", "sales"]);
        const r = await postCharcoalPurchase(q, {
          ...data,
          notes: data.notes ?? "",
          createdBy: s.userId,
        });
        if (!can(s.role, "seeCost")) return { id: r.id, totalAmount: r.totalAmount };
        return r;
      });
    } catch (e) {
      fail(e);
    }
  });
