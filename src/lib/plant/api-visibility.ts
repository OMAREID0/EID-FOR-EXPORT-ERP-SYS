import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { actorAny, boot, fail } from "./api-shared";
import { plantAlerts } from "./posting";
import { can } from "./rbac";
import { getQ } from "./tx";

export const getVisibility = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    try {
      await boot();
      const q = await getQ();
      const s = await actorAny(q, context.userId, ["dashboard", "chambers"]);
      const view = await plantAlerts(q);
      if (!can(s.role, "seeMoney")) {
        return { ...view, uninvested: null, idleCash: false, cashGaps: [], suppliers: [] };
      }
      return view;
    } catch (e) {
      fail(e);
    }
  });
