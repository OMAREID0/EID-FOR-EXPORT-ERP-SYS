import type { Q } from "./posting-core.ts";

export async function writeAudit(
  q: Q,
  args: {
    userId: string;
    entity: string;
    entityId: string;
    action: string;
    before?: unknown;
    after?: unknown;
    reason?: string;
  },
): Promise<void> {
  await q(
    `insert into audit_log (user_id, entity, entity_id, action, before_json, after_json, reason)
     values ($1,$2,$3,$4,$5,$6,$7)`,
    [
      args.userId,
      args.entity,
      args.entityId,
      args.action,
      args.before ? JSON.stringify(args.before) : null,
      args.after ? JSON.stringify(args.after) : null,
      args.reason ?? null,
    ],
  );
}
