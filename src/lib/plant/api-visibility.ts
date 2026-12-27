import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { z } from "zod";
import { actorAny, boot, fail } from "./api-shared";
import { moveWoodStage, plantAlerts } from "./posting";
import { can } from "./rbac";
import { getQ, withTx } from "./tx";

export const saveWoodStage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      lotId: z.number(),
      stage: z.enum(["Stock", "Drying", "Ready"]),
      docDate: z.string(),
      moistureNote: z.string().optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    try {
      return await withTx(async (q) => {
        const s = await actorAny(q, context.userId, ["wood", "chambers"]);
        return moveWoodStage(q, { ...data, createdBy: s.userId });
      });
    } catch (e) {
      fail(e);
    }
  });

export const getVisibility = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      await boot();
      const q = await getQ();
      const s = await actorAny(q, context.userId, ["dashboard", "chambers"]);
      const view = await plantAlerts(q);
      if (!can(s.role, "seeMoney")) {
        return { ...view, uninvested: null, idleCash: false, suppliers: [] };
      }
      return view;
    } catch (e) {
      fail(e);
    }
  });
