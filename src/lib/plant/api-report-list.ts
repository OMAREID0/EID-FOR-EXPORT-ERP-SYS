import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actor, boot, fail } from "./api-shared";
import { centerPnl } from "./center-pnl";
import { monthlyMarkup } from "./company-pnl";
import { formatCents } from "./decimal";
import { PlantError } from "./errors";
import { can } from "./rbac";
import { REPORT_IDS } from "./report-list";
import { REPORT_RUN, wholeRange } from "./report-queries";
import { getQ } from "./tx";
import { WALLETS } from "./types";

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
      return { ...range, ...(await REPORT_RUN[data.id](q, { ...range, partyId: data.partyId, wallet: data.wallet })) };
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
      const c = await centerPnl(q, data);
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
        markup: monthlyMarkup(c.pnl),
      };
    } catch (e) {
      fail(e);
    }
  });
