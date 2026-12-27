import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { runStructuralChecks } from "./invariants";
import { can } from "./rbac";
import { getQ, withTx } from "./tx";
import { actor, actorAny, boot, fail } from "./api-shared";
import { isPlantDemo, isPlantDesktop, plantBackupsDir, plantDataDir, plantRootDir } from "./persist";
import { closePeriod, reopenPeriod } from "./periods";
import { backupBooks, MOVEMENT_TABLES, restoreBooks } from "./backup-tables";
import { seedDemo, zeroPlantBooks } from "./seed";
import { patchCompanySettings } from "./company-settings";
import { PlantError } from "./errors";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export const getInvariants = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      await boot();
      const q = await getQ();
      await actor(q, context.userId, "settings");
      return runStructuralChecks(q);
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
        await patchCompanySettings(q, {
          legalName: data.legalName,
          sloganEn: data.sloganEn,
          sloganAr: data.sloganAr,
          address: data.address,
          taxId: data.taxId,
          phones: data.phones,
          defaultBagTareKg: data.defaultBagTareKg,
          yieldWarnMin: data.yieldWarnMin,
          yieldWarnMax: data.yieldWarnMax,
          siftPercent: data.siftPercent,
          siftPer10: data.siftPer10,
        });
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
      const dump = await backupBooks(q);
      const dir = plantBackupsDir();
      mkdirSync(dir, { recursive: true });
      const z = (n: number) => String(n).padStart(2, "0");
      const d = new Date();
      const stamp = `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
      let file = join(dir, `erp-${stamp}.json`);
      let n = 1;
      while (existsSync(file)) {
        file = join(dir, `erp-${stamp}-${n}.json`);
        n += 1;
      }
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
      const dump = await backupBooks(q);
      return dump;
    } catch (e) {
      fail(e);
    }
  });

export const restoreJson = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ dump: z.record(z.string(), z.any()) }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "settings");
        if (s.role !== "Admin") throw new PlantError("FORBIDDEN", "Only Admin can restore books.", 403);
        await restoreBooks(q, data.dump as Record<string, unknown>);
        const warnings = Array.isArray(data.dump.containerFileWarnings) ? data.dump.containerFileWarnings : [];
        return { ok: true, containerFileWarnings: warnings };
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
        await q(`select set_config('app.maintenance', 'on', false)`);
        await q(`set session_replication_role = replica`);
        try {
          for (const t of [...MOVEMENT_TABLES].reverse()) {
            if (t === "company_settings") continue;
            await q(`delete from ${t}`);
          }
        } finally {
          await q(`set session_replication_role = origin`);
          await q(`select set_config('app.maintenance', 'off', false)`);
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
        if (!isPlantDemo()) {
          throw new PlantError("FORBIDDEN", "Zeroing the books is only available when PLANT_DEMO=1.", 403);
        }
        await zeroPlantBooks(q);
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const listFiscalPeriods = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      await boot();
      const q = await getQ();
      const s = await actor(q, context.userId, "settings");
      if (s.role !== "Admin") throw new PlantError("FORBIDDEN", "Only Admin can manage periods.", 403);
      return await q<{ id: number; code: string; start_date: string; end_date: string; status: string }>(
        `select id, code, start_date::text, end_date::text, status
         from fiscal_periods order by start_date`,
      );
    } catch (e) {
      fail(e);
    }
  });

export const closeFiscalPeriod = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ periodId: z.number(), mode: z.enum(["SoftClosed", "HardClosed"]) }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "settings");
        if (s.role !== "Admin") throw new PlantError("FORBIDDEN", "Only Admin can close a period.", 403);
        await closePeriod(q, { periodId: data.periodId, mode: data.mode, closedBy: s.userId });
        return { ok: true };
      });
    } catch (e) {
      fail(e);
    }
  });

export const reopenFiscalPeriod = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ periodId: z.number(), reason: z.string().min(1) }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actor(q, context.userId, "settings");
        if (s.role !== "Admin") throw new PlantError("FORBIDDEN", "Only Admin can reopen a period.", 403);
        await reopenPeriod(q, { periodId: data.periodId, reopenedBy: s.userId, reason: data.reason });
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
          bag_count: number | null;
          average_bag_kg: string | null;
          unit_price: string;
          revenue: string;
          amount_paid: string;
        }>(
          `select st.id, st.doc_date, c.name as customer, c.phone as customer_phone,
                  g.name_en as grade, g.name_ar as grade_ar, st.bag_weight_kg,
                  st.quantity_bags::float8 as quantity_bags, st.bag_count, st.average_bag_kg::text as average_bag_kg,
                  trim_scale(st.unit_price)::text as unit_price, st.revenue, st.amount_paid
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
            with_sale: boolean;
          }>(
            `select id, doc_date, amount::text as amount, wallet, notes, with_sale
             from sale_payments where sale_id = $1 and reversed_on is null order by doc_date, id`,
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
        night_rate: string;
        default_bonus: string;
        is_active: boolean;
      }>(
        `select id, name, job_title, base_daily_rate, night_rate, coalesce(default_bonus,0) as default_bonus, is_active
           from workers w
          where is_active or exists (
            select 1 from daily_labor_logs l where l.worker_id = w.id and l.doc_date between $1 and $2)
          order by name`,
        [from, to],
      );
      const logs = await q<{
        worker_id: number;
        doc_date: string;
        attendance: string;
        bonus: string;
        deduction: string;
        computed_pay: string;
        day_rate: string | null;
        night_rate: string;
        night_shift: boolean;
        targets: string;
        notes: string;
      }>(
        `select worker_id, doc_date, attendance, bonus, deduction, computed_pay, day_rate, night_rate, night_shift,
                targets, notes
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
        payment_method: string;
        is_advance: boolean;
      }>(
        `select p.id, p.doc_date, w.name as worker, p.worker_id, p.amount, p.period_from::text as period_from,
                p.period_to::text as period_to,
                p.payment_method, p.is_advance
         from payroll_payouts p
         join workers w on w.id = p.worker_id
         where p.doc_date between $1 and $2 and p.reversed_on is null
         order by p.doc_date desc, p.id desc`,
        [from, to],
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
      // Work to choose from: runs open in this month and containers not shipped, plus what was chosen before.
      const runs = await q<{
        id: number;
        chamber_id: number;
        chamber: string;
        chamber_ar: string;
        start_date: string;
        end_date: string | null;
      }>(
        `select b.id, b.chamber_id, ch.name_en as chamber, ch.name_ar as chamber_ar,
                b.start_doc_date::text as start_date,
                case when b.status = 'Closed' or b.reopened then b.end_doc_date::text end as end_date
           from production_batches b join chambers ch on ch.id = b.chamber_id
          where (b.start_doc_date <= $2::date and ((b.status <> 'Closed' and not b.reopened) or b.end_doc_date >= $1::date))
             or exists (select 1 from daily_labor_logs l
                         where l.doc_date between $1 and $2
                           and ('Kiln:' || b.id) = any(string_to_array(l.targets, ',')))
          order by b.chamber_id, b.id`,
        [from, to],
      );
      const containers = await q<{ id: number; container_number: string; status: string }>(
        `select e.id, e.container_number, e.status from export_shipments e
          where e.status = 'Preparing'
             or exists (select 1 from daily_labor_logs l
                         where l.doc_date between $1 and $2
                           and ('Container:' || e.id) = any(string_to_array(l.targets, ',')))
          order by e.id desc`,
        [from, to],
      );
      const active = new Set(workers.filter((w) => w.is_active).map((w) => w.id));
      const hide = !can(s.role, "seeMoney");
      return {
        from,
        to,
        workers: workers.map((w) => ({
          ...w,
          base_daily_rate: hide ? null : w.base_daily_rate,
          night_rate: hide ? null : w.night_rate,
          default_bonus: hide ? null : w.default_bonus,
        })),
        logs: logs.map((l) => ({
          ...l,
          doc_date: String(l.doc_date).slice(0, 10),
          bonus: hide ? null : l.bonus,
          deduction: hide ? null : l.deduction,
          computed_pay: hide ? null : l.computed_pay,
          day_rate: hide ? null : l.day_rate,
          night_rate: hide ? null : l.night_rate,
        })),
        payouts: hide ? [] : payouts.map((p) => ({ ...p, doc_date: String(p.doc_date).slice(0, 10) })),
        // A worker who left is listed until his account is settled.
        balances: balances.filter((b) => active.has(b.id) || Number(b.balance) !== 0).map((b) => ({
          ...b,
          balance: hide ? null : b.balance,
          rate: hide ? null : b.rate,
        })),
        runs,
        containers,
      };
    } catch (e) {
      fail(e);
    }
  });
