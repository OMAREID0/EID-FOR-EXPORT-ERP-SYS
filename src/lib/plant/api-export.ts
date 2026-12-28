import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actor, actorAny, fail } from "./api-shared";
import { containerFigures, type ContainerFigures } from "./container-books";
import { letCountsStand } from "./counts";
import { formatCents, parseCents } from "./decimal";
import { PlantError } from "./errors";
import {
  addContainerFile,
  correctExportInvoice,
  correctPlain,
  createContainer,
  daysToOffer,
  deleteContainerFile,
  postContainerCost,
  postExportInvoice,
  postExportPayment,
  postRebate,
  previewContainerTake,
  replacePackLines,
  shipContainer,
  type Q,
  unshipContainer,
  updateContainerHeader,
  voidContainer,
} from "./posting";
import { paperDay } from "./month-list";
import { can, type Permission } from "./rbac";
import { getQ, withTx, withTxIf } from "./tx";
import { CASH_METHODS, CONTAINER_COST_KINDS, CONTAINER_FILE_TYPES, CURRENCIES, type Currency, type Wallet, WALLETS } from "./types";

const correctsZ = { corrects: z.number().int().positive().optional() };
const walletZ = z.enum(WALLETS);
const packLineZ = z.object({
  packSizeKg: z.string(),
  bags: z.number(),
  unitPrice: z.string().optional(),
  gradeId: z.number().nullable().optional(),
});
const headerZ = {
  containerNo: z.string().optional(),
  containerType: z.string().optional(),
  sealNo: z.string().optional(),
  booking: z.string().optional(),
  vesselBl: z.string().optional(),
  loadingPort: z.string().optional(),
  dischargePort: z.string().optional(),
  incoterm: z.string().optional(),
  currency: z.enum(CURRENCIES).optional(),
  expectedRebate: z.string().optional(),
  laborNotes: z.string().optional(),
  notes: z.string().optional(),
};

/** The money side of a container. A supervisor only packs. */
async function moneyActor(q: Q, userId: string, perm: Permission = "export") {
  const s = await actor(q, userId, perm);
  if (s.role === "SiteSupervisor") throw new PlantError("FORBIDDEN", "Supervisor packs counts only.", 403);
  return s;
}

export const saveContainer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      ...headerZ,
      customerId: z.number(),
      docDate: z.string(),
      containerNo: z.string(),
      lines: z.array(packLineZ).min(1),
      clientNonce: z.string(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["export", "chambers"]);
        return createContainer(q, {
          ...data,
          containerType: data.containerType ?? "",
          sealNo: data.sealNo ?? "",
          booking: data.booking ?? "",
          vesselBl: data.vesselBl ?? "",
          loadingPort: data.loadingPort ?? "",
          dischargePort: data.dischargePort ?? "",
          incoterm: data.incoterm ?? "FOB",
          currency: data.currency ?? "USD",
          laborNotes: data.laborNotes ?? "",
          notes: data.notes ?? "",
          createdBy: s.userId,
        });
      });
    } catch (e) {
      fail(e);
    }
  });

/** The papers and terms of a container, and its bags while it is being prepared. */
export const saveContainerDetails = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      ...headerZ,
      shipmentId: z.number(),
      customerId: z.number().optional(),
      lines: z.array(packLineZ).min(1).optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actorAny(q, context.userId, ["export", "chambers"]);
        const { lines, ...header } = data;
        await updateContainerHeader(q, header);
        if (lines) await replacePackLines(q, data.shipmentId, lines);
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
      paymentMethod: z.enum([...CASH_METHODS, "CreditOnAccount"]),
      supplierId: z.number().nullable().optional(),
      notes: z.string().optional(),
      clientNonce: z.string(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "expenses");
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        return corrects ? correctPlain(q, "ContainerCost", corrects, args, postContainerCost) : postContainerCost(q, args);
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
        const s = await moneyActor(q, context.userId);
        const r = await letCountsStand(q, s.userId, () => shipContainer(q, { ...data, createdBy: s.userId }));
        return { id: r.id, netKg: r.netKg, tooEarly: r.tooEarly, counts: r.counts };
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
      docDate: z.string(),
      currency: z.enum(CURRENCIES),
      fxRate: z.string().nullable().optional(),
      pricePerTon: z.string().nullable().optional(),
      prices: z.array(z.object({ lineId: z.number(), unitPrice: z.string() })).optional(),
      clientNonce: z.string(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await moneyActor(q, context.userId);
        const { corrects, ...typed } = data;
        const args = { ...typed, createdBy: s.userId };
        return corrects ? correctExportInvoice(q, corrects, args) : postExportInvoice(q, args);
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
      received: z.string().nullable().optional(),
      wallet: walletZ,
      notes: z.string().optional(),
      clientNonce: z.string(),
      ...correctsZ,
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await moneyActor(q, context.userId);
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        return corrects ? correctPlain(q, "ExportPayment", corrects, args, postExportPayment) : postExportPayment(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveRebate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      docDate: z.string(),
      shipmentId: z.number().nullable(),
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
        const s = await moneyActor(q, context.userId);
        const { corrects, ...typed } = data;
        const args = { ...typed, notes: data.notes ?? "", createdBy: s.userId };
        return corrects ? correctPlain(q, "Rebate", corrects, args, postRebate) : postRebate(q, args);
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveUnshipContainer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ shipmentId: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "reopen");
        return letCountsStand(q, s.userId, () => unshipContainer(q, { ...data, createdBy: s.userId }));
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveVoidContainer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({ shipmentId: z.number(), docDate: z.string(), keepCosts: z.boolean(), refund: z.boolean() }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "reopen");
        return letCountsStand(q, s.userId, () => voidContainer(q, { ...data, createdBy: s.userId }));
      });
    } catch (e) {
      fail(e);
    }
  });

export const getContainerPreview = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ lines: z.array(packLineZ), shipDate: z.string().optional() }))
  .handler(async ({ context, data }) => {
    try {
      await actorAny(await getQ(), context.userId, ["export", "chambers"]);
      return await withTxIf((q) => previewContainerTake(q, data), () => false);
    } catch (e) {
      fail(e);
    }
  });

/* ─────────────── papers ─────────────── */

export const saveContainerFile = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      shipmentId: z.number(),
      fileType: z.enum(CONTAINER_FILE_TYPES),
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
        await moneyActor(q, context.userId);
        return deleteContainerFile(q, data);
      });
    } catch (e) {
      fail(e);
    }
  });

export const getContainerFile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ fileId: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actorAny(q, context.userId, ["export", "chambers"]);
      const row = (
        await q<{ shipment_id: number; original_name: string; stored_name: string; mime: string }>(
          `select shipment_id, original_name, stored_name, mime from export_container_files where id = $1`,
          [data.fileId],
        )
      )[0];
      if (!row) throw new PlantError("NOT_FOUND", "File not found.", 404);
      const { readContainerFile } = await import("./container-files");
      const buf = readContainerFile(row.shipment_id, row.stored_name);
      return { name: row.original_name, mime: row.mime, base64: buf.toString("base64") };
    } catch (e) {
      fail(e);
    }
  });

/* ─────────────── lists ─────────────── */

const shown = (f: ContainerFigures) => ({
  revenue: formatCents(f.revenue),
  exchange: formatCents(f.exchange),
  goods: formatCents(f.goods),
  costs: formatCents(f.costs),
  rebates: formatCents(f.rebates),
  profit: formatCents(f.profit),
});

type InvoiceRow = {
  id: number;
  shipment_id: number;
  /** The day on the customer's paper, also after a correction. */
  doc_date: string;
  currency: Currency;
  fx_rate: string;
  price_per_ton: string | null;
  total_fc: string;
  revenue_egp: string;
  replaces_id: number | null;
  /** The number on it. A correction keeps it. */
  paper_number: number;
};

const INVOICES = `select i.id, plant_paper_number('ExportInvoice', i.id) as paper_number, i.shipment_id,
    ${paperDay("ExportInvoice", "i")}::text as doc_date, i.currency, i.fx_rate::text as fx_rate,
    i.price_per_ton::text as price_per_ton, i.total_fc::text as total_fc, i.revenue_egp::text as revenue_egp, i.replaces_id
  from export_invoices i where i.reversed_on is null`;

export const listExport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ cancelled: z.boolean().optional() }).optional())
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      const s = await actorAny(q, context.userId, ["export", "chambers"]);
      const ships = await q<{
        id: number;
        container_number: string;
        customer: string;
        status: string;
        currency: Currency;
        net_kg: string;
        doc_date: string;
        ship_date: string | null;
        paid_fc: string;
      }>(
        `select e.id, e.container_number, c.name as customer, e.status, e.currency,
                (select coalesce(sum(line_net_kg), 0) from export_pack_lines p where p.shipment_id = e.id)::text as net_kg,
                e.doc_date::text as doc_date, e.ship_date::text as ship_date,
                (select coalesce(sum(p.amount_fc), 0) from export_payments p
                  where p.shipment_id = e.id and p.reversed_on is null)::text as paid_fc
           from export_shipments e
           join customers c on c.id = e.customer_id
          where (e.status = 'Void') = $1
          order by e.doc_date desc, e.id desc`,
        [data?.cancelled ?? false],
      );
      const invoices = await q<InvoiceRow>(INVOICES);
      const figures = await containerFigures(q);
      const seeMoney = can(s.role, "seeMoney");
      const rebates = await q<{
        id: number;
        doc_date: string;
        shipment_id: number | null;
        container_number: string | null;
        amount: string;
        wallet: Wallet;
        notes: string;
        replaces_id: number | null;
      }>(
        `select r.id, ${paperDay("Rebate", "r")}::text as doc_date, r.shipment_id, e.container_number, r.amount::text as amount, r.wallet, r.notes,
                r.replaces_id
           from export_rebates r left join export_shipments e on e.id = r.shipment_id
          where r.reversed_on is null order by r.doc_date desc, r.id desc limit 100`,
      );
      const containers = ships.map((r) => {
        const invoice = invoices.find((i) => i.shipment_id === r.id) ?? null;
        const f = figures.get(r.id)!;
        return {
          id: r.id,
          container_number: r.container_number,
          customer: r.customer,
          status: r.status,
          net_kg: r.net_kg,
          doc_date: r.doc_date,
          ship_date: r.ship_date,
          currency: r.currency,
          invoice: seeMoney && invoice ? { doc_date: invoice.doc_date, total_fc: invoice.total_fc } : null,
          paid_fc: seeMoney ? r.paid_fc : null,
          open_fc: seeMoney && invoice ? formatCents(parseCents(invoice.total_fc) - parseCents(r.paid_fc)) : null,
          profit: can(s.role, "seeProfit") && invoice ? formatCents(f.profit) : null,
        };
      });
      return { containers, rebates: seeMoney ? rebates : [] };
    } catch (e) {
      fail(e);
    }
  });

export const getContainer = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      const s = await actorAny(q, context.userId, ["export", "chambers"]);
      const seeMoney = can(s.role, "seeMoney");
      const ship = (
        await q<{
          id: number;
          customer: string;
          customer_id: number;
          customer_phone: string;
          container_number: string;
          container_type: string;
          seal_no: string;
          vessel_bl: string;
          booking_ref: string;
          incoterm: string;
          loading_port: string;
          discharge_port: string;
          status: string;
          doc_date: string;
          ship_date: string | null;
          currency: Currency;
          expected_rebate: string;
          labor_notes: string;
          notes: string;
        }>(
          `select e.id, c.name as customer, e.customer_id, c.phone as customer_phone,
                  e.container_number, e.container_type, coalesce(e.seal_no,'') as seal_no,
                  coalesce(e.vessel_bl,'') as vessel_bl, e.booking_ref, e.incoterm, e.loading_port, e.discharge_port,
                  e.status, e.doc_date::text as doc_date, e.ship_date::text as ship_date, e.currency,
                  e.expected_rebate::text as expected_rebate, coalesce(e.labor_notes,'') as labor_notes, e.notes
             from export_shipments e join customers c on c.id = e.customer_id
            where e.id = $1`,
          [data.id],
        )
      )[0];
      if (!ship) throw new PlantError("NOT_FOUND", "Container not found.", 404);
      const packs = await q<{
        id: number;
        pack_size_kg: string;
        bags: number;
        line_net_kg: string;
        unit_price: string;
        grade_id: number;
        grade: string;
        grade_ar: string;
      }>(
        `select l.id, l.pack_size_kg, l.bags, l.line_net_kg, l.unit_price, g.id as grade_id, g.name_en as grade,
                g.name_ar as grade_ar
           from export_pack_lines l
           join charcoal_grades g on g.id = coalesce(l.grade_id, (select id from charcoal_grades where code = 'natural'))
          where l.shipment_id = $1 order by l.id`,
        [data.id],
      );
      const invoice = (await q<InvoiceRow>(`${INVOICES} and shipment_id = $1`, [data.id]))[0] ?? null;
      const costs = await q<{
        id: number;
        kind: string;
        doc_date: string;
        amount: string;
        payment_method: string;
        supplier_id: number | null;
        supplier: string | null;
        worker: string | null;
        notes: string;
        replaces_id: number | null;
        /** Empty bags from the stock. */
        packing: { itemId: number; quantity: number }[] | null;
      }>(
        `select c.id, c.kind, ${paperDay("ContainerCost", "c")}::text as doc_date, c.amount::text as amount, c.payment_method, c.supplier_id,
                s.name as supplier, w.name as worker, c.notes, c.replaces_id,
                (select json_agg(m) from (
                   select item_id as "itemId", -sum(quantity)::int as quantity from packing_moves
                    where source_type = 'ContainerCost' and source_id = c.id group by item_id having sum(quantity) < 0 order by item_id) m) as packing
           from export_container_costs c
           left join suppliers s on s.id = c.supplier_id
           left join daily_labor_logs l on l.id = c.labor_log_id
           left join workers w on w.id = l.worker_id
          where c.shipment_id = $1 and c.reversed_on is null order by c.doc_date, c.id`,
        [data.id],
      );
      const payments = await q<{
        id: number;
        doc_date: string;
        amount_fc: string;
        fx_rate: string;
        cash_egp: string;
        wallet: Wallet;
        notes: string;
        replaces_id: number | null;
      }>(
        `select p.id, ${paperDay("ExportPayment", "p")}::text as doc_date, p.amount_fc::text as amount_fc, p.fx_rate::text as fx_rate,
                p.cash_egp::text as cash_egp, p.wallet, p.notes, p.replaces_id
           from export_payments p where p.shipment_id = $1 and p.reversed_on is null order by p.doc_date, p.id`,
        [data.id],
      );
      const rebates = await q<{
        id: number;
        doc_date: string;
        amount: string;
        wallet: Wallet;
        notes: string;
        replaces_id: number | null;
      }>(
        `select r.id, ${paperDay("Rebate", "r")}::text as doc_date, r.amount::text as amount, r.wallet, r.notes, r.replaces_id
           from export_rebates r where r.shipment_id = $1 and r.reversed_on is null order by r.doc_date, r.id`,
        [data.id],
      );
      const files = await q<{
        id: number;
        file_type: string;
        original_name: string;
        mime: string;
        size_bytes: number;
        uploaded_at: string;
        uploaded_by: string;
      }>(
        `select id, file_type, original_name, mime, size_bytes, uploaded_at::text as uploaded_at, uploaded_by
           from export_container_files where shipment_id = $1 order by uploaded_at desc, id desc`,
        [data.id],
      );
      const company = (
        await q<{
          legal_name: string;
          slogan_en: string;
          slogan_ar: string;
          address: string;
          tax_id: string;
          phones: string;
          default_bag_tare_kg: string;
        }>(
          `select legal_name, slogan_en, slogan_ar, address, tax_id, phones, default_bag_tare_kg from company_settings where id=1`,
        )
      )[0] ?? null;
      const paidFc = payments.reduce((sum, p) => sum + parseCents(p.amount_fc), 0n);
      const figures = (await containerFigures(q, [data.id])).get(data.id)!;
      return {
        ship: { ...ship, expected_rebate: seeMoney ? ship.expected_rebate : null },
        packs: packs.map((p) => ({ ...p, unit_price: seeMoney ? p.unit_price : null })),
        invoice: seeMoney ? invoice : null,
        invoiced: invoice !== null,
        costs: seeMoney ? costs : [],
        payments: seeMoney ? payments : [],
        paidFc: seeMoney ? formatCents(paidFc) : null,
        openFc: seeMoney && invoice ? formatCents(parseCents(invoice.total_fc) - paidFc) : null,
        rebates: seeMoney ? rebates : [],
        figures: can(s.role, "seeProfit") ? shown(figures) : null,
        offer: await daysToOffer(q, data.id),
        files,
        company,
      };
    } catch (e) {
      fail(e);
    }
  });
