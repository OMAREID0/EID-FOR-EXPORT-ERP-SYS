import { parsePct4 } from "./decimal.ts";
import { PlantError } from "./errors.ts";

type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type CompanyPatch = {
  legalName?: string;
  sloganEn?: string;
  sloganAr?: string;
  address?: string;
  taxId?: string;
  phones?: string;
  defaultBagTareKg?: string;
  yieldWarnMin?: string;
  yieldWarnMax?: string;
  siftPercent?: string;
  siftPer10?: string;
};

/** Write only the fields the caller sent. An omitted sift rate stays as stored. */
export async function patchCompanySettings(q: Q, data: CompanyPatch): Promise<void> {
  if (data.yieldWarnMin != null && data.yieldWarnMax != null) {
    const [low, high] = [parsePct4(data.yieldWarnMin), parsePct4(data.yieldWarnMax)];
    if (low < 0n || low >= high || high > parsePct4("100")) {
      throw new PlantError("VALIDATION", "The first percent for a kiln must be below the second, and both between 0 and 100.");
    }
  }
  const cols: [string, string | undefined][] = [
    ["legal_name", data.legalName],
    ["slogan_en", data.sloganEn],
    ["slogan_ar", data.sloganAr],
    ["address", data.address],
    ["tax_id", data.taxId],
    ["phones", data.phones],
    ["default_bag_tare_kg", data.defaultBagTareKg],
    ["yield_warn_min", data.yieldWarnMin],
    ["yield_warn_max", data.yieldWarnMax],
    ["sift_percent", data.siftPercent],
    ["sift_per_10", data.siftPer10],
  ];
  const sets: string[] = [];
  const vals: string[] = [];
  for (const [col, val] of cols) {
    if (val === undefined) continue;
    vals.push(val);
    sets.push(`${col} = $${vals.length}`);
  }
  if (!sets.length) return;
  await q(`update company_settings set ${sets.join(", ")} where id = 1`, vals);
}
