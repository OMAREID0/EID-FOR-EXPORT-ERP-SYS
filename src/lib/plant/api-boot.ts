import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { dashboardViews } from "./dashboard";
import { localTodayISO } from "./dates";
import { audit, ensureStaff, type Json, requireRole, walletBalance } from "./posting";
import { rateOn } from "./rates";
import { bookOpenMonths, closedMonths, monthFigures } from "./month-close";
import { openingState } from "./opening-stock";
import { openMonths } from "./periods";
import { BUYS_CONTAINERS } from "./party-balance";
import { getQ, withTx, withTxIf } from "./tx";
import { formatCents, parseCents } from "./decimal";
import { PlantError } from "./errors";
import { ensureWalkIn, insertCustomer, setCustomerType } from "./parties";
import { actor, actorAny, boot, fail } from "./api-shared";
import { isPlantDemo } from "./persist";

export const bootstrapPlant = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      await boot();
      return withTx(async (q) => {
        const { getSessionUser } = await import("@/lib/auth/verify.server");
        const u = await getSessionUser();
        await ensureStaff(q, context.userId, u?.email ?? context.userId, u?.email ?? null);
        const staff = await requireRole(q, context.userId, [
          "Admin",
          "Accountant",
          "SiteSupervisor",
        ]);
        await ensureWalkIn(q);
        const [woodTypes, grades, bags, bagTypes, categories, chambers, company, suppliers, customers, workers, packSizes] =
          await Promise.all([
            q<{ id: number; code: string; name_en: string; name_ar: string; is_active: boolean }>(
              `select id, code, name_en, name_ar, is_active from wood_types order by id`,
            ),
            q<{ id: number; code: string; name_en: string; name_ar: string; is_active: boolean }>(
              `select id, code, name_en, name_ar, is_active from charcoal_grades order by id`,
            ),
            q<{ id: number; kg: string; is_active: boolean }>(`select id, kg, is_active from bag_weights order by kg`),
            q<{ id: number; name_en: string; name_ar: string; weight_kg: string; unit_price: string; is_active: boolean; code: string | null }>(
              `select id, name_en, name_ar, weight_kg, unit_price, is_active, code from bag_types where is_active order by weight_kg, id`,
            ),
            q<{ id: number; code: string; name_en: string; name_ar: string; account_code: string }>(
              `select id, code, name_en, name_ar, account_code from expense_categories where not is_system order by id`,
            ),
            q<{ id: number; name_en: string; name_ar: string; status: string }>(
              `select id, name_en, name_ar, status from chambers order by id`,
            ),
            q<{
              legal_name: string;
              slogan_en: string;
              slogan_ar: string;
              address: string;
              tax_id: string;
              phones: string;
              default_bag_tare_kg: string;
              yield_warn_min: string;
              yield_warn_max: string;
              sift_percent: string;
              sift_per_10: string;
            }>(`select * from company_settings where id = 1`),
            q<{ id: number; name: string; phone: string; is_active: boolean }>(
              `select id, name, phone, is_active from suppliers order by name`,
            ),
            q<{ id: number; name: string; customer_type: string; phone: string; is_active: boolean; walk_in: boolean; containers: boolean }>(
              `select c.id, c.name, c.customer_type, c.phone, c.is_active, c.walk_in, ${BUYS_CONTAINERS} as containers from customers c order by c.walk_in, c.name`,
            ),
            q<{ id: number; name: string; job_title: string; base_daily_rate: string; night_rate: string; default_bonus: string; is_active: boolean }>(
              `select id, name, job_title, base_daily_rate, night_rate, coalesce(default_bonus,0) as default_bonus, is_active from workers order by name`,
            ),
            q<{ id: number; kg: string; name_en: string; name_ar: string }>(
              `select id, kg, name_en, name_ar from export_pack_sizes where is_active order by kg`,
            ),
          ]);
        return {
          staff,
          woodTypes,
          grades,
          bags,
          bagTypes,
          categories,
          chambers,
          company: company[0] ?? null,
          suppliers,
          customers,
          workers,
          packSizes,
          /** Percent the bank takes today for a payment by transfer. */
          bankFee: (await rateOn(q, "BankFee", "", localTodayISO())) ?? "0",
          /** The books are not started, or their first month is still open. */
          opening: await openingState(q),
          /** The first month with anything in it, for the choice of months above the lists. */
          firstMonth: (await q<{ m: string | null }>(`select to_char(min(doc_date), 'YYYY-MM') as m from journal_entries`))[0]?.m ?? localTodayISO().slice(0, 7),
          demo: isPlantDemo(),
        };
      });
    } catch (e) {
      fail(e);
    }
  });

export const listStaff = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      return await withTx(async (q) => {
        await actor(q, context.userId, "users");
        return q<{ user_id: string; display_name: string; email: string | null; role: string; language: string; is_active: boolean }>(
          `select user_id, display_name, email, role, language, is_active from plant_staff order by display_name`,
        );
      });
    } catch (e) {
      fail(e);
    }
  });

export const getDashboard = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ year: z.number(), month: z.number().nullable(), seriesYear: z.number().optional() }))
  .handler(async ({ context, data }) => {
    try {
      await boot();
      const q = await getQ();
      const staff = await actor(q, context.userId, "dashboard");
      const today = localTodayISO();
      // Open months are shown as if they closed today, with their depreciation and tax. Nothing is saved.
      const views = await withTxIf(
        async (trial) => {
          // As on the Treasury page: a count puts its difference in the books when the month closes.
          const vault = formatCents(await walletBalance(trial, "Vault"));
          await bookOpenMonths(trial);
          const open = await openMonths(trial, today);
          const now = open.at(-1);
          const [closed] = await closedMonths(trial);
          const views = await dashboardViews(trial, { year: data.year, month: data.month }, data.seriesYear);
          return {
            ...views,
            stats: { ...views.stats, vault },
            now: now ? { code: now.code, figures: await monthFigures(trial, now) } : null,
            waiting: open.filter((m) => m.to < today).map((m) => m.code),
            lastClosed: closed ? { code: closed.code, markup: closed.figures.markup, year: closed.figures.year } : null,
          };
        },
        () => false,
      );
      if (staff.role !== "Admin") {
        return {
          ...views,
          now: null,
          lastClosed: null,
          viewB: {
            ...views.viewB,
            cogs: null,
            gross: null,
            net: null,
            periodLabor: views.viewB.periodLabor,
            periodExpenses: views.viewB.periodExpenses,
          },
          chart: { ...views.chart, net: null },
          trend: views.trend.map((r) => ({ ...r, net: null })),
          performance: views.performance
            ? {
                year: views.performance.year,
                months: views.performance.months.map((row) => ({ ...row, net: null })),
                allTime: { ...views.performance.allTime, net: null },
              }
            : undefined,
        };
      }
      return views;
    } catch (e) {
      fail(e);
    }
  });

export const getHomeSnapshot = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      await boot();
      const q = await getQ();
      const { getSessionUser } = await import("@/lib/auth/verify.server");
      const u = await getSessionUser();
      await ensureStaff(q, context.userId, u?.email ?? context.userId, u?.email ?? null);
      await requireRole(q, context.userId, ["Admin", "Accountant", "SiteSupervisor"]);
      const chambers = await q<{
        id: number;
        name_en: string;
        name_ar: string;
        status: string;
        batch_id: number | null;
        wood_type: string | null;
        wood_type_ar: string | null;
        wood_tons: string | null;
        start_doc_date: string | null;
        batch_status: string | null;
        step_date: string | null;
      }>(
        `select c.id, c.name_en, c.name_ar, c.status, b.id as batch_id,
                (select string_agg(t.name_en, ' + ' order by s.id) from batch_species s
                   join wood_types t on t.id = s.wood_type_id where s.batch_id = b.id) as wood_type,
                (select string_agg(t.name_ar, ' + ' order by s.id) from batch_species s
                   join wood_types t on t.id = s.wood_type_id where s.batch_id = b.id) as wood_type_ar,
                b.wood_consumed_tons as wood_tons, b.start_doc_date, b.status as batch_status,
                (select max(p.doc_date) from batch_steps p where p.batch_id = b.id and p.status = b.status)::text as step_date
         from chambers c
         left join production_batches b on b.chamber_id = c.id and b.status <> 'Closed' and not b.reopened
         order by c.id`,
      );
      const reopened = await q<{ id: number; chamber_id: number; end_date: string | null }>(
        `select id, chamber_id, end_doc_date::text as end_date from production_batches
          where reopened and status <> 'Closed' order by id`,
      );
      const wood = await q<{ code: string; name_en: string; name_ar: string; tons: string }>(
        `select t.code, t.name_en, t.name_ar, coalesce(sum(l.tons_remaining),0) as tons
         from wood_types t
         left join wood_lots l on l.wood_type_id = t.id
         group by t.id, t.code, t.name_en, t.name_ar order by t.id`,
      );
      const bags = await q<{ grade: string; grade_ar: string; kg: string; bags: string }>(
        `select g.name_en as grade, g.name_ar as grade_ar, l.bag_weight_kg as kg, coalesce(sum(l.bags_remaining),0)::text as bags
         from charcoal_grades g
         left join charcoal_lots l on l.grade_id = g.id
         group by g.id, g.name_en, g.name_ar, l.bag_weight_kg
         order by g.id, l.bag_weight_kg`,
      );
      const workers = await q<{ id: number; name: string; job_title: string }>(
        `select id, name, job_title from workers where is_active order by name`,
      );
      return {
        chambers,
        reopened,
        wood,
        bags: bags.map((b) => ({ ...b, bags: Number(b.bags) })),
        workers,
      };
    } catch (e) {
      fail(e);
    }
  });

export const createSupplier = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ name: z.string(), phone: z.string().optional(), notes: z.string().optional() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actor(q, context.userId, "wood");
        const row = (await q<{ id: number }>(
          `insert into suppliers (name, phone, notes) values ($1,$2,$3) returning id`,
          [data.name.trim(), data.phone ?? "", data.notes ?? ""],
        ))[0];
        return { id: row?.id };
      });
    } catch (e) {
      fail(e);
    }
  });

export const createCustomer = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      name: z.string(),
      customerType: z.enum(["Local", "Export"]),
      phone: z.string().optional(),
      notes: z.string().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actorAny(q, context.userId, ["sales", "export"]);
        return insertCustomer(q, {
          name: data.name,
          customerType: data.customerType,
          phone: data.phone,
          notes: data.notes,
        });
      });
    } catch (e) {
      fail(e);
    }
  });

export const saveCustomerType = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.number().int().positive(), customerType: z.enum(["Local", "Export"]) }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actorAny(q, context.userId, ["sales", "export"]);
        return setCustomerType(q, data);
      });
    } catch (e) {
      fail(e);
    }
  });

const workerZ = z.object({
  name: z.string(),
  jobTitle: z.string().optional(),
  baseDailyRate: z.string(),
  nightRate: z.string().optional(),
  defaultBonus: z.string().optional(),
});

/** Name, job, day rate, night rate and usual bonus, checked and in table order. */
function workerRow(data: z.infer<typeof workerZ>): string[] {
  const name = data.name.trim();
  if (!name) throw new PlantError("VALIDATION", "Name is required.", 400);
  const amounts = [data.baseDailyRate, data.nightRate, data.defaultBonus].map((v) => {
    const cents = parseCents(v?.trim() || "0");
    if (cents < 0n) throw new PlantError("INVALID_AMOUNT", "A rate cannot be negative.", 400);
    return formatCents(cents);
  });
  return [name, (data.jobTitle ?? "").trim(), ...amounts];
}

export const createWorker = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(workerZ)
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actorAny(q, context.userId, ["users", "laborPayout"]);
        const row = (await q<{ id: number }>(
          `insert into workers (name, job_title, base_daily_rate, night_rate, default_bonus)
           values ($1,$2,$3,$4,$5) returning id`,
          workerRow(data),
        ))[0];
        return { id: row?.id };
      });
    } catch (e) {
      fail(e);
    }
  });

/** New rates count from the next day typed. Days already typed keep their pay. */
export const updateWorker = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(workerZ.extend({ id: z.number(), isActive: z.boolean() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["users", "laborPayout"]);
        const before = (await q(`select * from workers where id = $1`, [data.id]))[0];
        if (!before) throw new PlantError("NOT_FOUND", "Worker not found.", 404);
        const after = (await q(
          `update workers
              set name = $1, job_title = $2, base_daily_rate = $3, night_rate = $4, default_bonus = $5, is_active = $6
            where id = $7 returning *`,
          [...workerRow(data), data.isActive, data.id],
        ))[0];
        await audit(q, s.userId, "Worker", data.id, "Update", before as Json, after as Json);
        return { id: data.id };
      });
    } catch (e) {
      fail(e);
    }
  });

function woodCodeFromName(nameEn: string): string {
  const code = nameEn
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  if (!code) throw new PlantError("VALIDATION", "English name must contain letters or numbers.", 400);
  return code;
}

export const createWoodType = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ nameEn: z.string(), nameAr: z.string().optional() }))
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        await actor(q, context.userId, "wood");
        const nameEn = data.nameEn.trim();
        const nameAr = (data.nameAr ?? "").trim() || nameEn;
        if (!nameEn) throw new PlantError("VALIDATION", "English name is required.", 400);
        const code = woodCodeFromName(nameEn);
        const clash = await q<{ id: number }>(`select id from wood_types where code = $1`, [code]);
        if (clash[0]) throw new PlantError("VALIDATION", "A wood type with that name already exists.", 400);
        const row = (await q<{ id: number }>(
          `insert into wood_types (code, name_en, name_ar) values ($1,$2,$3) returning id`,
          [code, nameEn, nameAr],
        ))[0];
        await q(
          `insert into charcoal_grades (code, name_en, name_ar) values ($1,$2,$3) on conflict (code) do nothing`,
          [code, nameEn, nameAr],
        );
        return { id: row?.id, code };
      });
    } catch (e) {
      fail(e);
    }
  });


