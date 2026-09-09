import { PlantError } from "./errors";
import { ensureStaff, requireRole, type Q } from "./posting";
import { can, type Permission } from "./rbac";
import { seedDemoIfNeeded } from "./seed";
import { withTx } from "./tx";

export function fail(e: unknown): never {
  if (e instanceof PlantError) throw new Error(e.message);
  throw e;
}

export async function actor(q: Q, userId: string, perm: Permission) {
  const { getSessionUser } = await import("@/lib/auth/verify.server");
  const u = await getSessionUser();
  await ensureStaff(q, userId, u?.email ?? userId, u?.email ?? null);
  const staff = await requireRole(q, userId, ["Admin", "Accountant", "SiteSupervisor"]);
  if (!can(staff.role, perm)) throw new PlantError("FORBIDDEN", "You do not have permission for this action.", 403);
  return staff;
}

const bootstrapLock = { p: null as Promise<void> | null };
export async function boot() {
  if (!bootstrapLock.p) {
    bootstrapLock.p = withTx((q) => seedDemoIfNeeded(q).then(() => undefined)).catch((e) => {
      bootstrapLock.p = null;
      throw e;
    });
  }
  await bootstrapLock.p;
}
