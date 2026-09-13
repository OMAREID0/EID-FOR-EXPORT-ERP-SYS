import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { dashboardViews } from "./dashboard";
import { runInvariantChecks } from "./invariants";
import { type Json } from "./posting";
import { can } from "./rbac";
import { getQ, withTx } from "./tx";
import { actor, actorAny, boot, fail } from "./api-shared";
import { isPlantDemo, isPlantDesktop, plantBackupsDir, plantDataDir, plantRootDir } from "./persist";
import { seedDemo, zeroPlantBooks } from "./seed";
import { PlantError } from "./errors";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const getInvariants = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      await boot();
      const q = await getQ();
      await actor(q, context.userId, "settings");
      return runInvariantChecks(q);
    } catch (e) {
      fail(e);
    }
  });

export const saveSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      legalName: z.string(),
      sloganEn: z.string().optional(),
      sloganAr: z.string().optional(),
      address: z.string(),
      taxId: z.string(),
      phones: z.string(),
      defaultBagTareKg: z.string(),
      yieldWarnMin: z.string(),
      yieldWarnMax: z.string(),
      siftPercent: z.string().optional(),
      siftPer10: z.string().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actor(q, context.userId, "settings");
        await q(
          `update company_settings set
             legal_name=$1, slogan_en=$2, slogan_ar=$3, address=$4, tax_id=$5, phones=$6,
             default_bag_tare_kg=$7, yield_warn_min=$8, yield_warn_max=$9,
             sift_percent=$10, sift_per_10=$11
           where id=1`,
          [
            data.legalName,
            data.sloganEn ?? "",
            data.sloganAr ?? "",
            data.address,
            data.taxId,
            data.phones,
            data.defaultBagTareKg,
            data.yieldWarnMin,
            data.yieldWarnMax,
            data.siftPercent ?? data.siftPer10 ?? "15.00",
            data.siftPer10 ?? "1.50",
          ],
        );
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const getDesktopInfo = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      await actorAny(q, context.userId, ["settings", "wood", "chambers", "sales"]);
      const { APP_FOLDER, PRODUCT_NAME } = await import("../../../desktop/data-dir.mjs");
      return {
        product: PRODUCT_NAME,
        appFolder: APP_FOLDER,
        version: process.env.npm_package_version ?? "10.1.0",
        desktop: isPlantDesktop(),
        demo: isPlantDemo(),
        root: plantRootDir(),
        plant: plantDataDir() ?? "(in-memory demo)",
        backups: plantBackupsDir(),
        host: process.env.HOST ?? "",
      };
    } catch (e) {
      fail(e);
    }
  });

export const backupToFolder = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "settings");
      const dump = await backupJsonPayload(q);
      const dir = plantBackupsDir();
      mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
      const file = join(dir, `erp-${stamp}.json`);
      writeFileSync(file, JSON.stringify(dump, null, 2), "utf8");
      return { file };
    } catch (e) {
      fail(e);
    }
  });

export const backupJson = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "settings");
      const dump = await backupJsonPayload(q);
      return dump;
    } catch (e) {
      fail(e);
    }
  });

const BACKUP_TABLES = [
  "company_settings",
  "suppliers",
  "customers",
  "workers",
  "wood_deliveries",
  "wood_lots",
  "supplier_payments",
  "production_batches",
  "batch_wood_layers",
  "batch_direct_costs",
  "charcoal_lots",
  "charcoal_purchases",
  "bag_types",
  "sift_documents",
  "sift_lines_consumed",
  "sales_transactions",
  "sale_payments",
  "sale_lines_consumed",
  "customer_payments",
  "daily_labor_logs",
  "payroll_payouts",
  "expenses_ledger",
  "export_shipments",
  "shipment_loads",
  "shipping_costs",
  "export_pack_lines",
  "export_container_costs",
  "export_container_files",
  "export_payments",
  "auto_sift_events",
  "treasury_ledger",
  "journal_entries",
  "journal_lines",
  "opening_balances",
] as const;

async function backupJsonPayload(q: Awaited<ReturnType<typeof getQ>>) {
  const dump: { [key: string]: Json } = { at: new Date().toISOString() };
  for (const t of BACKUP_TABLES) {
    dump[t] = await q(`select * from ${t}`);
  }
  return dump;
}

const RESTORE_TABLES = [
  "opening_balances",
  "suppliers",
  "customers",
  "workers",
  "wood_deliveries",
  "wood_lots",
  "supplier_payments",
  "production_batches",
  "batch_wood_layers",
  "batch_direct_costs",
  "charcoal_lots",
  "sift_documents",
  "sift_lines_consumed",
  "charcoal_purchases",
  "bag_types",
  "sales_transactions",
  "sale_payments",
  "sale_lines_consumed",
  "customer_payments",
  "daily_labor_logs",
  "payroll_payouts",
  "expenses_ledger",
  "export_shipments",
  "shipment_loads",
  "shipping_costs",
  "export_pack_lines",
  "export_container_costs",
  "export_payments",
  "auto_sift_events",
  "treasury_ledger",
  "journal_entries",
  "journal_lines",
  "company_settings",
] as const;

export const restoreJson = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ dump: z.record(z.string(), z.any()) }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "settings");
        if (s.role !== "Admin") throw new PlantError("FORBIDDEN", "Only Admin can restore books.", 403);
        const dump = data.dump as Record<string, unknown>;
        await q(`set session_replication_role = replica`);
        try {
          for (const t of [...RESTORE_TABLES].reverse()) {
            await q(`delete from ${t}`);
          }
          for (const t of RESTORE_TABLES) {
            const rows = dump[t];
            if (!Array.isArray(rows)) continue;
            for (const row of rows) {
              if (!row || typeof row !== "object") continue;
              const obj = row as Record<string, unknown>;
              const keys = Object.keys(obj);
              if (!keys.length) continue;
              const cols = keys.map((k) => `"${k.replace(/"/g, "")}"`).join(", ");
              const params = keys.map((_, i) => `$${i + 1}`).join(", ");
              const vals = keys.map((k) => obj[k]);
              await q(`insert into ${t} (${cols}) values (${params})`, vals);
            }
          }
        } finally {
          await q(`set session_replication_role = origin`);
        }
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const resetDemoBooks = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      if (!isPlantDemo()) throw new PlantError("FORBIDDEN", "Demo reset is only available when PLANT_DEMO=1.", 403);
      return await withTx(async (q) => {
        await actor(q, context.userId, "settings");
        await q(`set session_replication_role = replica`);
        try {
          for (const t of [...RESTORE_TABLES].reverse()) {
            if (t === "company_settings") continue;
            await q(`delete from ${t}`);
          }
        } finally {
          await q(`set session_replication_role = origin`);
        }
        await q(`update company_settings set demo_seeded = false where id = 1`);
        await seedDemo(q);
        await q(`update company_settings set demo_seeded = true where id = 1`);
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const zeroAllBooks = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "settings");
        if (s.role !== "Admin") throw new PlantError("FORBIDDEN", "Only Admin can zero the books.", 403);
        await zeroPlantBooks(q);
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const getSaleInvoice = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "sales");
      const sale = (
        await q<{
          id: number;
          doc_date: string;
          customer: string;
          customer_phone: string;
          grade: string;
          grade_ar: string;
          bag_weight_kg: string;
          quantity_bags: number;
          unit_price: string;
          revenue: string;
          amount_paid: string;
        }>(
          `select st.id, st.doc_date, c.name as customer, c.phone as customer_phone,
                  g.name_en as grade, g.name_ar as grade_ar, st.bag_weight_kg, st.quantity_bags,
                  st.unit_price, st.revenue, st.amount_paid
           from sales_transactions st
           join customers c on c.id = st.customer_id
           join charcoal_grades g on g.id = st.grade_id
           where st.id = $1`,
          [data.id],
        )
      )[0] ?? null;
      const payments = sale
        ? await q<{
            id: number;
            doc_date: string;
            amount: string;
            wallet: string;
            notes: string;
          }>(
            `select id, doc_date, amount::text as amount, wallet, notes
             from sale_payments where sale_id = $1 order by doc_date, id`,
            [sale.id],
          )
        : [];
      const company = (
        await q<{
          legal_name: string;
          slogan_en: string;
          slogan_ar: string;
          address: string;
          tax_id: string;
          phones: string;
        }>(`select legal_name, slogan_en, slogan_ar, address, tax_id, phones from company_settings where id=1`)
      )[0] ?? null;
      return { sale, company, payments: payments.map((p) => ({ ...p, doc_date: String(p.doc_date).slice(0, 10) })) };
    } catch (e) {
      fail(e);
    }
  });

export const monthReportCsv = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ year: z.number(), month: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      const s = await actor(q, context.userId, "reports");
      const v = await dashboardViews(q, data);
      const lines = [
        "View,Metric,AmountEGP",
        `A,CashIn,${v.viewA.cashIn}`,
        `A,CashOut,${v.viewA.cashOut}`,
        `A,CashNet,${v.viewA.cashNet}`,
        `B,Revenue,${v.viewB.revenue}`,
      ];
      if (can(s.role, "seeProfit")) {
        lines.push(
          `B,COGS,${v.viewB.cogs}`,
          `B,PeriodLabor,${v.viewB.periodLabor}`,
          `B,PeriodExpenses,${v.viewB.periodExpenses}`,
          `B,Gross,${v.viewB.gross}`,
          `B,Net,${v.viewB.net}`,
        );
      }
      return { csv: lines.join("\n"), fileName: `month-${data.year}-${data.month}.csv` };
    } catch (e) {
      fail(e);
    }
  });

export const partyLedgerCsv = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ kind: z.enum(["supplier", "customer"]) }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "reports");
      if (data.kind === "supplier") {
        const rows = await q<{ name: string; doc_date: string; memo: string; amount: string }>(
          `select s.name, d.doc_date, 'Delivery' as memo, d.total_amount::text as amount
           from wood_deliveries d join suppliers s on s.id=d.supplier_id
           union all
           select s.name, p.doc_date, 'Payment', (-p.amount)::text
           from supplier_payments p join suppliers s on s.id=p.supplier_id
           union all
           select s.name, cp.doc_date, 'Bag purchase', cp.total_amount::text
           from charcoal_purchases cp join suppliers s on s.id=cp.supplier_id
           order by 1, 2`,
        );
        const csv = ["Name,Date,Memo,Amount", ...rows.map((r) => `${r.name},${r.doc_date},${r.memo},${r.amount}`)].join("\n");
        return { csv, fileName: "supplier-ledger.csv" };
      }
      const rows = await q<{ name: string; doc_date: string; memo: string; amount: string }>(
        `select c.name, s.doc_date, 'Invoice' as memo, s.revenue::text as amount
         from sales_transactions s join customers c on c.id=s.customer_id
         union all
         select c.name, s.doc_date, 'Invoice cash', (-s.amount_paid)::text
         from sales_transactions s join customers c on c.id=s.customer_id
         union all
         select c.name, p.doc_date, 'Receipt', (-p.amount)::text
         from customer_payments p join customers c on c.id=p.customer_id
         order by 1, 2`,
      );
      const csv = ["Name,Date,Memo,Amount", ...rows.map((r) => `${r.name},${r.doc_date},${r.memo},${r.amount}`)].join("\n");
      return { csv, fileName: "customer-ledger.csv" };
    } catch (e) {
      fail(e);
    }
  });

export const getShipmentDoc = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "export");
      const ship = (await q<{
        id: number;
        customer: string;
        customer_phone: string;
        container_number: string;
        container_type: string;
        incoterm: string;
        revenue_egp: string;
      }>(`select e.id, c.name as customer, c.phone as customer_phone, e.container_number, e.container_type,
                 e.incoterm, e.revenue_egp
         from export_shipments e join customers c on c.id=e.customer_id where e.id=$1`, [data.id]))[0] ?? null;
      const loads = await q<{ grade: string; grade_ar: string; bag_weight_kg: string; bags: number }>(
        `select g.name_en as grade, g.name_ar as grade_ar, l.bag_weight_kg, l.bags from shipment_loads l
         join charcoal_grades g on g.id=l.grade_id where l.shipment_id=$1`,
        [data.id],
      );
      const company = (await q<{
        legal_name: string;
        slogan_en: string;
        slogan_ar: string;
        address: string;
        default_bag_tare_kg: string;
      }>(`select legal_name, slogan_en, slogan_ar, address, default_bag_tare_kg from company_settings where id=1`))[0] ?? null;
      return { ship, loads, company };
    } catch (e) {
      fail(e);
    }
  });

export const getAttendanceDay = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ docDate: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      const s = await actor(q, context.userId, "attendance");
      const workers = await q<{
        id: number;
        name: string;
        job_title: string;
        base_daily_rate: string;
        attendance: string | null;
        bonus: string | null;
        deduction: string | null;
        computed_pay: string | null;
        batch_id: number | null;
        chamber_id: number | null;
        notes: string | null;
      }>(
        `select w.id, w.name, w.job_title, w.base_daily_rate,
                l.attendance, l.bonus, l.deduction, l.computed_pay, l.batch_id, l.chamber_id, l.notes
         from workers w
         left join daily_labor_logs l on l.worker_id = w.id and l.doc_date = $1
         where w.is_active
         order by w.name`,
        [data.docDate],
      );
      const openBatches = await q<{ id: number; chamber_id: number; chamber: string }>(
        `select b.id, b.chamber_id, ch.name_en as chamber
         from production_batches b join chambers ch on ch.id=b.chamber_id
         where b.status <> 'Closed' order by b.chamber_id`,
      );
      const hide = !can(s.role, "seeMoney");
      return {
        workers: workers.map((w) => ({
          ...w,
          base_daily_rate: hide ? null : w.base_daily_rate,
          bonus: hide ? null : w.bonus,
          deduction: hide ? null : w.deduction,
          computed_pay: hide ? null : w.computed_pay,
        })),
        openBatches,
      };
    } catch (e) {
      fail(e);
    }
  });

export const getAttendanceMonth = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ year: z.number(), month: z.number() }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      const s = await actor(q, context.userId, "attendance");
      const from = `${data.year}-${String(data.month).padStart(2, "0")}-01`;
      const last = new Date(Date.UTC(data.year, data.month, 0)).getUTCDate();
      const to = `${data.year}-${String(data.month).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
      const workers = await q<{
        id: number;
        name: string;
        job_title: string;
        base_daily_rate: string;
        default_bonus: string;
      }>(
        `select id, name, job_title, base_daily_rate, coalesce(default_bonus,0) as default_bonus from workers where is_active order by name`,
      );
      const logs = await q<{
        worker_id: number;
        doc_date: string;
        attendance: string;
        bonus: string;
        deduction: string;
        computed_pay: string;
        notes: string;
      }>(
        `select worker_id, doc_date, attendance, bonus, deduction, computed_pay, notes
         from daily_labor_logs
         where doc_date between $1 and $2
         order by doc_date, worker_id`,
        [from, to],
      );
      const payouts = await q<{
        id: number;
        doc_date: string;
        worker: string;
        worker_id: number;
        amount: string;
        period_from: string;
        period_to: string;
      }>(
        `select p.id, p.doc_date, w.name as worker, p.worker_id, p.amount, p.period_from, p.period_to
         from payroll_payouts p
         join workers w on w.id = p.worker_id
         where p.doc_date between $1 and $2
         order by p.doc_date desc, p.id desc`,
        [from, to],
      );
      const balances = await q<{ id: number; name: string; balance: string; rate: string }>(
        `select w.id, w.name, w.base_daily_rate as rate,
           (coalesce((select sum(case when direction='Credit' then amount else -amount end)
                      from opening_balances o where o.party_type='Worker' and o.party_id=w.id),0)
            + coalesce((select sum(computed_pay) from daily_labor_logs l where l.worker_id=w.id),0)
            - coalesce((select sum(amount) from payroll_payouts p where p.worker_id=w.id),0)
           )::text as balance
         from workers w where w.is_active order by w.name`,
      );
      const hide = !can(s.role, "seeMoney");
      return {
        from,
        to,
        workers: workers.map((w) => ({
          ...w,
          base_daily_rate: hide ? null : w.base_daily_rate,
          default_bonus: hide ? null : w.default_bonus,
        })),
        logs: logs.map((l) => ({
          ...l,
          doc_date: String(l.doc_date).slice(0, 10),
          bonus: hide ? null : l.bonus,
          deduction: hide ? null : l.deduction,
          computed_pay: hide ? null : l.computed_pay,
        })),
        payouts: hide ? [] : payouts.map((p) => ({ ...p, doc_date: String(p.doc_date).slice(0, 10) })),
        balances: balances.map((b) => ({
          ...b,
          balance: hide ? null : b.balance,
          rate: hide ? null : b.rate,
        })),
      };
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
          invoice_date: string | null;
          revenue_egp: string;
          amount_paid: string;
          product_cogs: string;
          logistics_cogs: string;
          source_bag_weight_kg: string;
          labor_notes: string;
          notes: string;
        }>(
          `select e.id, c.name as customer, e.customer_id, c.phone as customer_phone,
                  e.container_number, e.container_type, coalesce(e.seal_no,'') as seal_no,
                  coalesce(e.vessel_bl,'') as vessel_bl, e.booking_ref, e.incoterm,
                  e.loading_port, e.discharge_port, coalesce(e.status,'Preparing') as status,
                  e.doc_date, e.ship_date, e.invoice_date, e.revenue_egp, e.amount_paid,
                  coalesce(e.product_cogs,0) as product_cogs, coalesce(e.logistics_cogs,0) as logistics_cogs,
                  coalesce(e.source_bag_weight_kg,20) as source_bag_weight_kg,
                  coalesce(e.labor_notes,'') as labor_notes, e.notes
             from export_shipments e join customers c on c.id = e.customer_id
            where e.id = $1`,
          [data.id],
        )
      )[0] ?? null;
      const packs = await q<{
        id: number;
        pack_size_kg: string;
        bags: number;
        line_net_kg: string;
        unit_price: string;
      }>(
        `select id, pack_size_kg, bags, line_net_kg, unit_price from export_pack_lines where shipment_id = $1 order by id`,
        [data.id],
      );
      const costs = await q<{
        id: number;
        kind: string;
        doc_date: string;
        amount: string;
        payment_method: string;
        notes: string;
      }>(
        `select id, kind, doc_date, amount, payment_method, notes from export_container_costs where shipment_id = $1 order by id`,
        [data.id],
      );
      const payments = await q<{
        id: number;
        doc_date: string;
        amount: string;
        wallet: string;
        notes: string;
      }>(
        `select id, doc_date, amount, wallet, notes from export_payments where shipment_id = $1 order by id`,
        [data.id],
      );
      let files: {
        id: number;
        file_type: string;
        original_name: string;
        mime: string;
        size_bytes: number;
        uploaded_at: string;
        uploaded_by: string;
      }[] = [];
      try {
        files = await q<{
          id: number;
          file_type: string;
          original_name: string;
          mime: string;
          size_bytes: number;
          uploaded_at: string;
          uploaded_by: string;
        }>(
          `select id, file_type, original_name, mime, size_bytes, uploaded_at, uploaded_by
             from export_container_files where shipment_id = $1 order by uploaded_at desc, id desc`,
          [data.id],
        );
      } catch {
        files = [];
      }
      const company = (
        await q<{
          legal_name: string;
          slogan_en: string;
          slogan_ar: string;
          address: string;
          default_bag_tare_kg: string;
          sift_percent: string;
        }>(
          `select legal_name, slogan_en, slogan_ar, address, default_bag_tare_kg,
                  coalesce(sift_percent,15)::text as sift_percent from company_settings where id=1`,
        )
      )[0] ?? null;
      const hideMoney = !can(s.role, "seeMoney");
      const hideCost = !can(s.role, "seeCost");
      return {
        ship: ship
          ? {
              ...ship,
              doc_date: String(ship.doc_date).slice(0, 10),
              ship_date: ship.ship_date ? String(ship.ship_date).slice(0, 10) : null,
              invoice_date: ship.invoice_date ? String(ship.invoice_date).slice(0, 10) : null,
              revenue_egp: hideMoney ? null : ship.revenue_egp,
              amount_paid: hideMoney ? null : ship.amount_paid,
              product_cogs: hideCost ? null : ship.product_cogs,
              logistics_cogs: hideCost ? null : ship.logistics_cogs,
            }
          : null,
        packs: packs.map((p) => ({ ...p, unit_price: hideMoney ? null : p.unit_price })),
        costs: hideMoney ? [] : costs.map((c) => ({ ...c, doc_date: String(c.doc_date).slice(0, 10) })),
        payments: hideMoney ? [] : payments.map((p) => ({ ...p, doc_date: String(p.doc_date).slice(0, 10) })),
        files: files.map((f) => ({
          ...f,
          uploaded_at: String(f.uploaded_at),
        })),
        company,
      };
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
        await q<{
          id: number;
          shipment_id: number;
          original_name: string;
          stored_name: string;
          mime: string;
        }>(
          `select id, shipment_id, original_name, stored_name, mime from export_container_files where id = $1`,
          [data.fileId],
        )
      )[0];
      if (!row) throw new PlantError("NOT_FOUND", "File not found.", 404);
      const { readContainerFile } = await import("./container-files");
      const buf = readContainerFile(row.shipment_id, row.stored_name);
      return {
        name: row.original_name,
        mime: row.mime,
        base64: buf.toString("base64"),
      };
    } catch (e) {
      fail(e);
    }
  });
