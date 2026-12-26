import { PlantError } from "./errors";
import { ensureStaff, requireRole, type Q } from "./posting";
import { ensureFiscalYear } from "./periods";
import { can, type Permission } from "./rbac";
import { seedDemoIfNeeded } from "./seed";
import { withTx } from "./tx";

export function fail(e: unknown): never {
  if (e instanceof PlantError) throw new Error(e.message);
  throw e;
}

export async function actorAny(q: Q, userId: string, perms: Permission[]) {
  const { getSessionUser } = await import("@/lib/auth/verify.server");
  const u = await getSessionUser();
  await ensureStaff(q, userId, u?.email ?? userId, u?.email ?? null);
  const staff = await requireRole(q, userId, ["Admin", "Accountant", "SiteSupervisor"]);
  if (!perms.some((p) => can(staff.role, p))) {
    throw new PlantError("FORBIDDEN", "You do not have permission for this action.", 403);
  }
  return staff;
}

export async function actor(q: Q, userId: string, perm: Permission) {
  return actorAny(q, userId, [perm]);
}

const bootstrapLock = { p: null as Promise<void> | null };
export async function boot() {
  if (!bootstrapLock.p) {
    bootstrapLock.p = withTx(async (q) => {
      await seedDemoIfNeeded(q);
      await ensureFiscalYear(q, new Date().getFullYear());
    }).catch((e) => {
      bootstrapLock.p = null;
      throw e;
    });
  }
  await bootstrapLock.p;
}
