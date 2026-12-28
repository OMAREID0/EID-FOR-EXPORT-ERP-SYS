/** Closing a month, and the figures of the months that are closed. */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actor, boot, fail } from "./api-shared";
import { backupSoon } from "./backup-run";
import { CLOSE_ITEMS, closeChecks, fairOverhead } from "./close-checks";
import { localTodayISO } from "./dates";
import { bookMonthEnd, closedMonths, closeMonth, monthFigures } from "./month-close";
import { openMonths } from "./periods";
import { appVersion } from "./persist";
import { getQ, withTx, withTxIf } from "./tx";

/** The next month to close with what is missing in it, its figures, and the closed ones. */
export const getClose = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      await boot();
      const q = await getQ();
      const s = await actor(q, context.userId, "monthClose");
      const closed = await closedMonths(q);
      const today = localTodayISO();
      const [month] = await openMonths(q, today);
      if (!month) return { month: null, checks: [], overhead: null, figures: null, closed };
      const over = month.to <= today;
      const figures = await withTxIf(
        async (trial) => {
          await bookMonthEnd(trial, month, { docDate: over ? month.to : today, createdBy: s.userId });
          return monthFigures(trial, month);
        },
        () => false,
      );
      const checks = await closeChecks(q, month);
      return { month: { ...month, over }, checks, overhead: await fairOverhead(q, month), figures, closed };
    } catch (e) {
      fail(e);
    }
  });

export const saveClose = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ periodId: z.number(), reasons: z.partialRecord(z.enum(CLOSE_ITEMS), z.string()) }))
  .handler(async ({ context, data }) => {
    try {
      const figures = await withTx(async (q) => {
        const s = await actor(q, context.userId, "monthClose");
        return closeMonth(q, { ...data, createdBy: s.userId, appVersion: appVersion() });
      });
      backupSoon();
      return figures;
    } catch (e) {
      fail(e);
    }
  });
