import { PlantError } from "./errors.ts";

type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

/** Same name is allowed only when the new row has a phone. There is no customer code column. */
export async function insertCustomer(
  q: Q,
  args: { name: string; customerType: "Local" | "Export"; phone?: string; notes?: string },
): Promise<{ id: number; warning: string | null }> {
  const name = args.name.trim();
  if (!name) throw new PlantError("VALIDATION", "Name is required.");
  const phone = (args.phone ?? "").trim();
  const dup = await q<{ id: number }>(
    `select id from customers where lower(name) = lower($1) limit 1`,
    [name],
  );
  if (dup[0] && !phone) {
    throw new PlantError(
      "DUPLICATE_NAME",
      "Another customer has this name. Enter a phone before saving.",
    );
  }
  const row = (
    await q<{ id: number }>(
      `insert into customers (name, customer_type, phone, notes) values ($1,$2,$3,$4) returning id`,
      [name, args.customerType, phone, args.notes ?? ""],
    )
  )[0];
  if (!row) throw new PlantError("VALIDATION", "Customer was not saved.");
  return {
    id: row.id,
    warning: dup[0] ? "Another customer already has this name." : null,
  };
}

/** The money of an export customer is typed on his container, so the kind decides which receipts are refused. */
export async function setCustomerType(q: Q, args: { id: number; customerType: "Local" | "Export" }): Promise<void> {
  await q(`update customers set customer_type = $2 where id = $1`, [args.id, args.customerType]);
}

/** Shop buyers whose names nobody writes down share one customer. The owner can rename it. */
export async function ensureWalkIn(q: Q): Promise<void> {
  await q(
    `insert into customers (name, customer_type, walk_in)
     select 'زبائن المحل', 'Local', true where not exists (select 1 from customers where walk_in)`,
  );
}
