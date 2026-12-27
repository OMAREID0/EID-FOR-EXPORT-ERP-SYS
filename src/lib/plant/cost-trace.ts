/** Where the cost of a bag comes from, one line per part, for one kiln run. */
import { type Cents, costPerBag6, formatCents, formatRate6, formatTons } from "./decimal.ts";
import { type Q, money, one, tons } from "./posting-core.ts";
import { settledCostPerBag } from "./posting-wood.ts";

export type CostPart = {
  kind: "Before" | "Wood" | "Unloading" | "Wages" | "Bought" | "Overhead";
  /** The words typed with a bought cost. Empty for the other parts. */
  label: string;
  amount: string;
  perBag: string | null;
};

export type CostTrace = {
  batchId: number;
  chamberId: number;
  status: string;
  startDate: string;
  endDate: string | null;
  bags: number;
  tons: string;
  parts: CostPart[];
  total: string;
  costPerBag: string | null;
  /** With the wood found missing or extra when the pile was counted. Null until every pile was. */
  settledCostPerBag: string | null;
  /** The way the owner works it out by hand: everything except overhead, and the same without unloading. */
  handMethod: { total: string; costPerBag: string | null; costPerBagNoUnloading: string | null };
  species: { woodTypeId: number; name_en: string; name_ar: string; tons: string; bags: number | null; costPerBag: string | null; marketPrice: string | null }[];
};

/** The wood counts of every species, read once for a list of runs. */
export type Counts = { share: Map<string, Cents>; lastCount: Map<number, string> };

export async function loadCounts(q: Q): Promise<Counts> {
  const counts: Counts = { share: new Map(), lastCount: new Map() };
  for (const day of await settledCostPerBag(q)) {
    // Newest day first.
    if (!counts.lastCount.has(day.woodTypeId)) counts.lastCount.set(day.woodTypeId, day.docDate);
    for (const run of day.runs) counts.share.set(`${run.batchId}:${day.woodTypeId}`, money(run.share));
  }
  return counts;
}

export async function costTrace(q: Q, batchId: number, known?: Counts): Promise<CostTrace> {
  const counts = known ?? (await loadCounts(q));
  const b = await one<{
    chamber_id: number;
    status: string;
    start_date: string;
    end_date: string | null;
    bags: number | null;
    tons: string;
  }>(
    q,
    `select chamber_id, status, start_doc_date::text as start_date, end_doc_date::text as end_date,
            total_bags_produced as bags, wood_consumed_tons::text as tons
       from production_batches where id = $1`,
    [batchId],
  );
  const closed = b.status === "Closed";
  const bags = closed ? (b.bags ?? 0) : 0;
  const perBag = (amount: Cents) => (bags > 0 ? formatRate6(costPerBag6(amount, bags)) : null);

  // unit_cost is the purchase price per ton. What the wood cost above it is the unloading.
  const wood = await one<{ bought: string; cost: string }>(
    q,
    `select coalesce(sum(round(take_tons * unit_cost, 2)), 0)::text as bought,
            coalesce(sum(layer_cost), 0)::text as cost
       from batch_wood_layers where batch_id = $1`,
    [batchId],
  );
  const lines = await q<{ amount: string; description: string; source_type: string; category: string }>(
    `select d.amount::text as amount, d.description, d.source_type, c.name_en as category
       from batch_direct_costs d join expense_categories c on c.id = d.category_id
      where d.batch_id = $1 and d.reversed_on is null order by d.id`,
    [batchId],
  );
  const sumOf = (source: string) =>
    lines.filter((l) => l.source_type === source).reduce((sum, l) => sum + money(l.amount), 0n);
  const bought = money(wood.bought);
  const unloading = money(wood.cost) - bought;
  const wages = sumOf("Labor");
  const overhead = sumOf("Overhead");

  const raw: { kind: CostPart["kind"]; label: string; amount: Cents }[] = [
    { kind: "Wood", label: "", amount: bought },
    { kind: "Unloading", label: "", amount: unloading },
    { kind: "Wages", label: "", amount: wages },
    ...lines
      .filter((l) => l.source_type !== "Labor" && l.source_type !== "Overhead")
      .map((l) =>
        l.source_type === "Opening"
          ? { kind: "Before" as const, label: "", amount: money(l.amount) }
          : { kind: "Bought" as const, label: l.description || l.category, amount: money(l.amount) },
      ),
    { kind: "Overhead", label: "", amount: overhead },
  ];
  const total = raw.reduce((sum, p) => sum + p.amount, 0n);
  const hand = total - overhead;

  const species = await q<{
    wood_type_id: number;
    name_en: string;
    name_ar: string;
    tons: string;
    bags: number | null;
    cost: string;
    market_price: string | null;
  }>(
    `select s.wood_type_id, t.name_en, t.name_ar, s.tons::text as tons, s.bags,
            (s.wood_cost + s.shared_cost)::text as cost, s.market_price::text as market_price
       from batch_species s join wood_types t on t.id = s.wood_type_id
      where s.batch_id = $1 order by s.id`,
    [batchId],
  );

  let settled: Cents | null = closed ? total : null;
  for (const s of species) {
    const counted = counts.lastCount.get(s.wood_type_id);
    if (settled == null || !counted || counted < b.start_date.slice(0, 10)) {
      settled = null;
      break;
    }
    settled += counts.share.get(`${batchId}:${s.wood_type_id}`) ?? 0n;
  }

  return {
    batchId,
    chamberId: b.chamber_id,
    status: b.status,
    startDate: b.start_date.slice(0, 10),
    endDate: closed ? (b.end_date?.slice(0, 10) ?? null) : null,
    bags,
    tons: formatTons(tons(b.tons)),
    parts: raw
      .filter((p) => p.amount !== 0n || p.kind === "Wood")
      .map((p) => ({ kind: p.kind, label: p.label, amount: formatCents(p.amount), perBag: perBag(p.amount) })),
    total: formatCents(total),
    costPerBag: perBag(total),
    settledCostPerBag: settled == null ? null : perBag(settled),
    handMethod: {
      total: formatCents(hand),
      costPerBag: perBag(hand),
      costPerBagNoUnloading: perBag(hand - unloading),
    },
    species: species.map((s) => ({
      woodTypeId: s.wood_type_id,
      name_en: s.name_en,
      name_ar: s.name_ar,
      tons: s.tons,
      bags: s.bags,
      costPerBag: closed && s.bags ? formatRate6(costPerBag6(money(s.cost), s.bags)) : null,
      marketPrice: s.market_price,
    })),
  };
}
