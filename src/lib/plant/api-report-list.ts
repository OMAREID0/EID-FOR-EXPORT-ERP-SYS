import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actor, boot, fail } from "./api-shared";
import { centerPnl } from "./center-pnl";
import { markupOf } from "./company-pnl";
import { daysBefore, localTodayISO } from "./dates";
import { formatCents } from "./decimal";
import { PlantError } from "./errors";
import { can } from "./rbac";
import { REPORT_IDS, type ReportId } from "./report-list";
import { REPORT_RUN, wholeRange } from "./report-queries";
import { bookOpenMonths } from "./month-close";
import { openMonths } from "./periods";
import type { Q } from "./posting-core";
import { getQ, withTxIf } from "./tx";
import { WALLETS } from "./types";

/** Profit of months that are not closed yet is shown with their depreciation and tax estimate. */
const WITH_MONTH_END: readonly ReportId[] = ["profit", "spending", "balanceSheet"];
const withMonthEnd = <T>(work: (q: Q) => Promise<T>) =>
  withTxIf(
    async (q) => {
      await bookOpenMonths(q);
      return work(q);
    },
    () => false,
  );
const anyOpen = async (q: Q, from: string, to: string) => (await openMonths(q, to)).some((m) => m.to >= from);
/** Reports of what a time cost. Its machines and tax stand on the last day of each month. */
const COSTS: readonly ReportId[] = ["profit", "spending"];
/** A month that began with the books, or that still runs, is as whole as it can be. */
const partOfMonth = (range: { from: string; to: string }, books: { from: string }) =>
  (range.from > books.from && !range.from.endsWith("-01")) || (range.to < localTodayISO() && !daysBefore(range.to, -1).endsWith("-01"));

const dayZ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

/** One report as a table. A date left empty means from the start, or to today. */
export const getReport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      id: z.enum(REPORT_IDS),
      from: dayZ,
      to: dayZ,
      partyId: z.number().nullable(),
      wallet: z.enum(WALLETS).nullable(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      await boot();
      const q = await getQ();
      const s = await actor(q, context.userId, "reports");
      if (!can(s.role, "seeProfit")) throw new PlantError("FORBIDDEN", "You do not have permission for this action.", 403);
      const whole = await wholeRange(q);
      const range = { from: data.from ?? whole.from, to: data.to ?? whole.to };
      if (range.from > range.to) throw new PlantError("VALIDATION", "The first date is after the last one.");
      const run = (books: Q) => REPORT_RUN[data.id](books, { ...range, partyId: data.partyId, wallet: data.wallet });
      const open = WITH_MONTH_END.includes(data.id) && (await anyOpen(q, range.from, range.to));
      const report = open ? await withMonthEnd(run) : await run(q);
      const notes = [...(open ? ["openMonthsNote" as const] : []), ...(report.notes ?? [])];
      if (COSTS.includes(data.id) && partOfMonth(range, whole)) notes.push("partMonthNote");
      return { ...range, ...report, notes };
    } catch (e) {
      fail(e);
    }
  });

/** Factory, Trading and company profit between two dates. */
export const getCenterProfit = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ from: dayZ, to: dayZ }))
  .handler(async ({ context, data }) => {
    try {
      const q = await getQ();
      await actor(q, context.userId, "seeProfit");
      const c = await withMonthEnd((books) => centerPnl(books, data));
      return {
        factory: {
          handOver: formatCents(c.factory.handOver),
          realCost: formatCents(c.factory.realCost),
          expenses: formatCents(c.factory.expenses),
          overheadCharged: formatCents(c.factory.overheadCharged),
          profit: formatCents(c.factory.profit),
          afterAdmin: formatCents(c.factory.afterAdmin),
        },
        trading: {
          sales: formatCents(c.trading.sales),
          goods: formatCents(c.trading.goods),
          counts: formatCents(c.trading.counts),
          expenses: formatCents(c.trading.expenses),
          profit: formatCents(c.trading.profit),
          afterAdmin: formatCents(c.trading.afterAdmin),
        },
        admin: formatCents(c.admin),
        internalChange: formatCents(c.internalChange),
        company: formatCents(c.company),
        markup: markupOf(c.pnl, data),
      };
    } catch (e) {
      fail(e);
    }
  });
