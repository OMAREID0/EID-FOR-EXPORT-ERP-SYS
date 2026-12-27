/** The owner's password: chosen the first time the program opens, and changed in Settings. */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { SOLE_ADMIN_USERNAME } from "@/lib/auth/sole-admin";
import { z } from "zod";
import { actor, fail } from "./api-shared";
import { isPlantDemo } from "./persist";
import { getQ } from "./tx";

/** What the sign-in page has to know before anybody is signed in. */
export const getSignInPage = createServerFn({ method: "GET" }).handler(async () => {
  const { needsFirstPassword } = await import("@/lib/auth/sole-admin.server");
  return { demo: isPlantDemo(), firstTime: await needsFirstPassword(), username: SOLE_ADMIN_USERNAME };
});

export const saveFirstPassword = createServerFn({ method: "POST" })
  .validator(z.object({ password: z.string() }))
  .handler(async ({ data }) => {
    try {
      const { chooseFirstPassword } = await import("@/lib/auth/sole-admin.server");
      await chooseFirstPassword(data.password);
      return { ok: true };
    } catch (e) {
      fail(e);
    }
  });

export const savePassword = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ current: z.string(), password: z.string() }))
  .handler(async ({ context, data }) => {
    try {
      await actor(await getQ(), context.userId, "settings");
      const { changePassword } = await import("@/lib/auth/sole-admin.server");
      await changePassword(data.current, data.password);
      return { ok: true };
    } catch (e) {
      fail(e);
    }
  });
