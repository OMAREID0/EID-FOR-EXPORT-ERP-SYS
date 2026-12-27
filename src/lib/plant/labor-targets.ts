/** What a worker did on a day. Shared by the screen and the posting code. */
export const LABOR_KINDS = ["Kiln", "Line", "Container", "Sorting", "General", "Trading"] as const;
export type LaborKind = (typeof LABOR_KINDS)[number];

/** id: the kiln run, the line (1 or 2) or the container. The other kinds have none. */
export type LaborTarget = { kind: LaborKind; id?: number };

export const NEEDS_ID: readonly LaborKind[] = ["Kiln", "Line", "Container"];

/** Line 1 is kilns 1 to 4, line 2 is kilns 5 to 8. */
export const KILN_LINES: Record<number, { first: number; last: number }> = {
  1: { first: 1, last: 4 },
  2: { first: 5, last: 8 },
};

/** The choice is kept as typed, "Kiln:12,General", so a line stays a line on the screen. */
export function formatLaborTargets(targets: LaborTarget[]): string {
  return targets.map((t) => (NEEDS_ID.includes(t.kind) ? `${t.kind}:${t.id}` : t.kind)).join(",");
}

export function parseLaborTargets(text: string): LaborTarget[] {
  return [...new Set(text.split(",").filter(Boolean))].map((part) => {
    const [kind, id] = part.split(":");
    return id ? { kind: kind as LaborKind, id: Number(id) } : { kind: kind as LaborKind };
  });
}
