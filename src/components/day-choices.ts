/** What each list of the day page offers, and what a new line starts with. */
import { COST_NAME } from "@/components/container-money";
import { countMovedText, countName, errorText, isolate } from "@/components/language";
import type { PlantBoot } from "@/components/plant-state";
import { nonce } from "@/components/ui";
import { methodName, walletName } from "@/components/wallet-options";
import type { getDay } from "@/lib/plant/api";
import {
  DAY_FIELDS,
  type DayBody,
  type DayPage,
  type DayProblem,
  type DayRow,
  type DaySection,
  type DayWarning,
  isBlank,
  typedRows,
  usualSide,
} from "@/lib/plant/day-rows";
import { type Cents, dustBagsFor, parseCents, parsePrice, parseTons, timesPrice, tonsTimesPrice } from "@/lib/plant/decimal";
import { chamberLabel, type DictKey, type Lang, locName } from "@/lib/plant/i18n";
import { saleAmounts } from "@/lib/plant/sale-math";
import { CASH_METHODS, CONTAINER_COST_KINDS, isSortedGrade, KILO_BAG, type Wallet, WALLETS } from "@/lib/plant/types";
import { kgInputToTons, kgPriceToPerTon, typedNumber, weightLabel } from "@/lib/plant/units";

export type DayLists = Awaited<ReturnType<typeof getDay>>["lists"];
export type Choice = { value: string; label: string };
export type DayContext = {
  boot: PlantBoot;
  lists: DayLists;
  body: DayBody;
  lang: Lang;
  tr: (key: DictKey) => string;
};

const activeBags = (c: DayContext) => c.boot.bagTypes.filter((b) => b.code !== "small_dust");
const gradeOf = (c: DayContext, id: string) => c.boot.grades.find((g) => String(g.id) === id);
const isSorted = (c: DayContext, id: string) => isSortedGrade(gradeOf(c, id)?.code ?? "");
const rawGrades = (c: DayContext) => c.boot.grades.filter((g) => g.code !== "fines" && !isSortedGrade(g.code));
const sortedGrades = (c: DayContext) =>
  c.boot.grades.filter((g) => isSortedGrade(g.code)).sort((a, b) => Number(b.code === "natural") - Number(a.code === "natural"));
const boxOf = (c: DayContext, id: string) => c.lists.boxes.find((b) => String(b.id) === id);
const kg = (c: DayContext, value: string) => weightLabel(value, "kg", c.tr("kg"), c.tr("ton"));

/** Kilns that hold wood on this day, and the ones filled on this page. */
function fullKilns(c: DayContext, which: "open" | "all" = "open"): number[] {
  const filled = typedRows(c.body, "loads").flatMap((r) =>
    r.kiln === "L1" ? [1, 2, 3, 4] : r.kiln === "L2" ? [5, 6, 7, 8] : [Number(r.kiln)],
  );
  const held = c.lists.kilns.filter((k) => (which === "all" ? k.run != null : k.open)).map((k) => k.id);
  return [...new Set([...held, ...filled])].filter(Boolean).sort((a, b) => a - b);
}

function kilnWithWood(c: DayContext, id: number): string {
  const kiln = c.lists.kilns.find((k) => k.id === id);
  const woods = (kiln?.woods ?? []).map((w) => locName(c.lang, c.boot.woodTypes.find((t) => t.id === w)));
  return [chamberLabel(c.lang, id), woods.join(" + "), kiln?.since?.slice(5, 10)].filter(Boolean).join(" · ");
}

/** Raw charcoal in the store, and what this page brings into it. */
function rawStock(c: DayContext): Choice[] {
  const known = new Map<string, string>();
  const put = (gradeId: number | string, bagKg: string, bags?: number) => {
    const key = `${gradeId}:${Number(bagKg).toFixed(3)}`;
    const name = `${locName(c.lang, gradeOf(c, String(gradeId)))} · ${kg(c, bagKg)}`;
    if (!known.has(key)) known.set(key, bags == null ? name : `${name} · ${bags} ${c.tr("bags")}`);
  };
  for (const s of c.lists.stock) if (!isSorted(c, String(s.grade_id))) put(s.grade_id, s.kg, s.bags);
  const bagKg = (id: string) => activeBags(c).find((b) => String(b.id) === id)?.weight_kg ?? "20";
  for (const r of typedRows(c.body, "charcoal")) if (r.grade && !isSorted(c, r.grade)) put(r.grade, bagKg(r.bag ?? ""));
  for (const r of typedRows(c.body, "finished")) {
    for (const wood of c.lists.kilns.find((k) => String(k.id) === r.kiln)?.woods ?? []) {
      const code = c.boot.woodTypes.find((t) => t.id === wood)?.code;
      const grade = c.boot.grades.find((g) => g.code === code);
      if (grade) put(grade.id, bagKg(r.bag ?? ""));
    }
  }
  return [...known].map(([value, label]) => ({ value, label }));
}

const named = <T extends { id: number }>(rows: T[], label: (row: T) => string): Choice[] =>
  rows.map((row) => ({ value: String(row.id), label: label(row) }));

export function choicesFor(c: DayContext, section: DaySection, field: string, row: DayRow): Choice[] {
  const { tr, lang, boot, lists } = c;
  const methods = (credit: boolean) =>
    [...CASH_METHODS, ...(credit ? (["CreditOnAccount"] as const) : [])].map((m) => ({ value: m, label: methodName(tr, m) }));
  const none = { value: "", label: "—" };
  switch (field) {
    case "supplier":
      return named(boot.suppliers, (s) => s.name);
    case "customer":
      return named(section === "shop" ? [...boot.customers].reverse() : boot.customers, (x) => x.name);
    case "wood":
      return named(boot.woodTypes, (w) => locName(lang, w));
    case "ageUnit":
      return [["NOW", "ageNow"], ["DAYS", "ageDays"], ["WEEKS", "ageWeeks"], ["MONTHS", "ageMonths"]]
        .map(([value, key]) => ({ value: value!, label: tr(key as DictKey) }));
    case "grade":
      return [
        ...named(sortedGrades(c), (g) => locName(lang, g)),
        ...named(rawGrades(c), (g) => `${locName(lang, g)} · ${tr("rawCharcoal")}`),
      ];
    case "bag":
      return named(activeBags(c), (b) => kg(c, b.weight_kg));
    case "paid":
      return methods(section !== "boxes" || row.what === "cost");
    case "unloadingPaid":
      return methods(true);
    case "transportPaid":
    case "toBox":
      return methods(false);
    case "box":
      if (section === "boxes") return named(lists.boxes, (b) => `${b.number} · ${b.customer}`);
      return section === "cash" ? methods(false) : WALLETS.map((w) => ({ value: w, label: walletName(tr, w) }));
    case "item":
      return [...(section === "sacks" ? [] : [none]), ...named(lists.items, (i) => i.name)];
    case "category":
      return named(boot.categories, (x) => locName(lang, x));
    case "step": {
      const steps = [["InProgress", "inProgress"], ["Cooling", "cooling"], ["Unloading", "unloading"]];
      if (section === "hadKilns") steps.unshift(["Loading", "loading"]);
      return steps.map(([value, key]) => ({ value: value!, label: tr(key as DictKey) }));
    }
    case "side":
      return [["owesUs", "owesUs"], ["weOwe", "weOwe"]].map(([value, key]) => ({ value: value!, label: tr(key as DictKey) }));
    case "center":
      return [["Factory", "theFactory"], ["Trading", "theTrading"]].map(([value, key]) => ({ value: value!, label: tr(key as DictKey) }));
    case "kiln":
      if (section === "hadKilns") {
        return named(boot.chambers.filter((x) => x.status === "Available" || String(x.id) === row.kiln), (x) => chamberLabel(lang, x.id));
      }
      if (section === "loads") {
        const lines = [1, 2].map((n) => ({ value: `L${n}`, label: tr("lineOfKilns").replace("{n}", String(n)) }));
        return [...lines, ...named(boot.chambers, (x) => chamberLabel(lang, x.id))];
      }
      if (section === "spent") {
        return [
          { value: "", label: tr("forGeneral") },
          ...fullKilns(c).map((id) => ({ value: `run:${id}`, label: `${chamberLabel(lang, id)} · ${tr("forRun")}` })),
          ...boot.chambers.map((x) => ({ value: `fix:${x.id}`, label: `${chamberLabel(lang, x.id)} · ${tr("forRepair")}` })),
        ];
      }
      return [...(section === "steps" ? [none] : []), ...fullKilns(c).map((id) => ({ value: String(id), label: kilnWithWood(c, id) }))];
    case "raw":
      return rawStock(c);
    case "attendance":
      return [none, ...(["Full", "Half", "Absent"] as const).map((a) => ({ value: a, label: tr(({ Full: "full", Half: "half", Absent: "absent" } as const)[a]) }))];
    case "work":
      return [
        { value: "General", label: tr("generalWork") },
        ...[1, 2].map((n) => ({ value: `Line:${n}`, label: tr("lineOfKilns").replace("{n}", String(n)) })),
        ...fullKilns(c, "all").map((id) => ({ value: `Chamber:${id}`, label: chamberLabel(lang, id) })),
        { value: "Sorting", label: tr("sortingWork") },
        ...lists.boxes.map((b) => ({ value: `Container:${b.id}`, label: `${tr("container")} ${b.number}` })),
      ];
    case "how":
      return [["full", "payFull"], ["none", "payNone"], ["part", "payPart"]].map(([value, key]) => ({ value: value!, label: tr(key as DictKey) }));
    case "kind":
      return CONTAINER_COST_KINDS.map((k) => ({ value: k, label: tr(COST_NAME[k]) }));
    case "who":
      if (row.what === "supplier") return named(boot.suppliers, (s) => s.name);
      if (row.what === "customer") return named(boot.customers, (x) => x.name);
      return named(boot.workers.filter((w) => w.is_active), (w) => w.name);
    case "what": {
      if (section === "hadDebts") {
        return [["customer", "customer"], ["exporter", "exporter"], ["supplier", "supplier"], ["worker", "worker"]].map(([value, key]) => ({ value: value!, label: tr(key as DictKey) }));
      }
      const words = (list: [string, DictKey][]) => [none, ...list.map(([value, key]) => ({ value, label: tr(key) }))];
      if (section === "boxes") return words([["ship", "evShip"], ["invoice", "evInvoice"], ["cost", "evCost"], ["paid", "evPaid"]]);
      if (section === "cash") {
        return words([
          ["customer", "cashCustomer"], ["supplier", "cashSupplier"], ["wages", "cashWages"], ["move", "transferMoney"],
          ["took", "ownerTook"], ["putIn", "ownerPutIn"], ["tax", "taxPaid"],
        ]);
      }
      return [
        none,
        ...boot.woodTypes.map((w) => ({ value: `wood:${w.id}`, label: `${tr("countWood")} · ${locName(lang, w)} (${tr("kg")})` })),
        ...sortedGrades(c).map((g) => ({ value: `store:${g.id}:${KILO_BAG}`, label: `${tr("countStore")} · ${locName(lang, g)} (${tr("kg")})` })),
        ...rawStock(c).map((r) => ({ value: `store:${r.value}`, label: `${tr("countStore")} · ${r.label}` })),
        ...lists.items.map((i) => ({ value: `sacks:${i.id}`, label: `${tr("emptyBags")} · ${i.name}` })),
        ...WALLETS.map((w) => ({ value: `cash:${w}`, label: `${tr("cashBox")} · ${walletName(tr, w)}` })),
      ];
    }
    default:
      return [];
  }
}

/** Whether a field means anything on this line. The others stay empty. */
export function applies(c: DayContext, section: DaySection, field: string, row: DayRow): boolean {
  const { what } = row;
  switch (field) {
    case "age":
      return (row.ageUnit || "NOW") !== "NOW";
    case "unloadingPaid":
      return typedNumber(row.unloading ?? "") > 0;
    case "bag":
      return (section !== "charcoal" && section !== "hadCharcoal") || !isSorted(c, row.grade ?? "");
    case "average":
      return section === "finished" || isSorted(c, row.grade ?? "");
    case "part":
      return row.how === "part";
    case "transportPaid":
      return typedNumber(row.transport ?? "") > 0;
    case "item":
      return section === "sacks" || c.lists.items.length > 0;
    case "sacks":
      return Boolean(row.item);
    case "supplier":
      return section === "boxes" ? what === "cost" && row.paid === "CreditOnAccount" : section !== "spent" || row.paid === "CreditOnAccount";
    case "who":
      return what === "supplier" || what === "customer" || what === "wages";
    case "toBox":
      return what === "move";
    case "box":
      return section === "boxes" || section === "cash" ? Boolean(what) : row.how !== "none";
    case "kind":
      return what === "cost";
    case "amount":
      return section === "boxes" ? what === "cost" || what === "paid" : section !== "cash" || Boolean(what);
    case "paid":
      return section !== "boxes" || what === "cost" || what === "paid";
    case "egp":
      return what === "paid" && boxOf(c, row.box ?? "")?.currency !== "EGP";
    case "rate":
      return what === "invoice" && boxOf(c, row.box ?? "")?.currency !== "EGP";
    case "perTon":
      return what === "invoice";
    case "counted":
      return Boolean(what);
    default:
      return true;
  }
}

/** A new line keeps the choices of the line above it, and leaves the figures open. */
export function newRow(c: DayContext, section: DaySection, above?: DayRow): DayRow {
  const row: DayRow = { key: nonce() };
  const keep = (field: string, usual: string) => {
    row[field] = above?.[field] || usual;
  };
  const first = (field: string) => choicesFor(c, section, field, row)[0]?.value ?? "";
  const bag20 = activeBags(c).find((b) => Number(b.weight_kg) === 20) ?? activeBags(c)[0];
  switch (section) {
    case "wood":
      keep("supplier", first("supplier"));
      keep("wood", first("wood"));
      keep("ageUnit", "NOW");
      keep("unloadingPaid", "CashVault");
      break;
    case "charcoal":
      keep("supplier", first("supplier"));
      keep("grade", String(rawGrades(c)[0]?.id ?? ""));
      keep("bag", String(bag20?.id ?? ""));
      keep("paid", "CreditOnAccount");
      break;
    case "sacks":
      keep("supplier", first("supplier"));
      keep("item", first("item"));
      keep("paid", "CashVault");
      break;
    case "loads":
      keep("kiln", "1");
      keep("wood", first("wood"));
      break;
    case "steps":
      row.kiln = "";
      keep("step", "InProgress");
      break;
    case "spent":
      keep("category", first("category"));
      keep("paid", "CashVault");
      keep("supplier", first("supplier"));
      row.kiln = "";
      break;
    case "finished":
      row.kiln = first("kiln");
      keep("bag", String(bag20?.id ?? ""));
      keep("item", "");
      break;
    case "sorted":
      row.raw = first("raw");
      break;
    case "shop":
    case "sales":
      keep("customer", section === "shop" ? String(c.boot.customers.find((x) => x.walk_in)?.id ?? first("customer")) : first("customer"));
      keep("grade", String(sortedGrades(c)[0]?.id ?? ""));
      keep("bag", String(bag20?.id ?? ""));
      keep("how", section === "shop" ? "full" : "none");
      keep("box", section === "shop" ? "Shop" : "Vault");
      row.transportPaid = "CashVault";
      break;
    case "boxes":
      keep("box", first("box"));
      row.kind = "LocalShipping";
      row.paid = "CashVault";
      break;
    case "cash":
      keep("box", "CashVault");
      row.toBox = "Bank";
      break;
    case "hadCash":
      row.box = WALLETS[Math.min(above ? WALLETS.indexOf(above.box as Wallet) + 1 : 0, WALLETS.length - 1)]!;
      break;
    case "hadDebts":
      row.what = above?.what || "customer";
      row.side = above?.side || usualSide(row.what);
      return row;
    case "hadWood":
      keep("wood", first("wood"));
      keep("ageUnit", "NOW");
      break;
    case "hadKilns":
      row.kiln = above ? String(Math.min(Number(above.kiln) + 1, c.boot.chambers.length)) : "1";
      keep("wood", first("wood"));
      keep("step", "InProgress");
      break;
    case "hadCharcoal":
      keep("grade", String(rawGrades(c)[0]?.id ?? ""));
      keep("bag", String(bag20?.id ?? ""));
      break;
    case "hadAssets":
      keep("center", "Factory");
      break;
  }
  row.what = "";
  return row;
}

const NEEDS: Partial<Record<DaySection, [field: string, say: DictKey]>> = {
  wood: ["supplier", "needSupplier"], charcoal: ["supplier", "needSupplier"], sacks: ["item", "needSackKind"],
  steps: ["kiln", "needFullKiln"], finished: ["kiln", "needFullKiln"], sorted: ["raw", "needRawCharcoal"], boxes: ["box", "needContainer"],
};

/** The names a typed name may already have. */
export function knownNames(c: DayContext, section: DaySection, row: DayRow): string[] {
  if (section === "hadSacks") return c.lists.items.map((i) => i.name);
  const { suppliers, customers, workers } = c.boot;
  return (row.what === "supplier" ? suppliers : row.what === "worker" ? workers : customers.filter((x) => !x.walk_in)).map((x) => x.name);
}

/** What has to be there before a section can be used, when it is not. */
export function whatIsNeeded(c: DayContext, section: DaySection): DictKey | null {
  if (section === "labor") return c.lists.workers.length ? null : "needWorker";
  const need = NEEDS[section];
  if (!need || typedRows(c.body, section).length) return null;
  return choicesFor(c, section, need[0], { key: "" }).some((choice) => choice.value) ? null : need[1];
}

/** The money of a line, to compare with the notebook. */
export function lineTotal(c: DayContext, section: DaySection, row: DayRow): Cents | null {
  try {
    if (section === "wood" || section === "hadWood" || section === "hadKilns") return tonsTimesPrice(parseTons(kgInputToTons(row.kg || "0")), parseCents(kgPriceToPerTon(row.price || "0")));
    if (section === "charcoal" || section === "hadCharcoal") return timesPrice(typedNumber(row.quantity ?? "") || 0, parsePrice(row.price || "0"));
    if (section !== "shop" && section !== "sales") return null;
    const sorted = isSorted(c, row.grade ?? "");
    const bags = typedNumber(row.bags ?? "") || 0;
    const listed = activeBags(c).find((b) => String(b.id) === row.bag)?.weight_kg ?? "0";
    const sift = String((c.boot.company as { sift_percent?: string } | null)?.sift_percent ?? "0");
    return saleAmounts({
      sorted, bags, averageKg: row.average?.trim() || listed, price: row.price ?? "", dust: sorted ? 0 : dustBagsFor(bags, sift),
    }).total;
  } catch {
    return null;
  }
}

const WARNING: Record<DayWarning["what"], DictKey> = {
  countAgain: "countAgain", countMoved: "countMoved", yieldOutside: "warnYield", sortGap: "sortGap", woodGap: "warnWood", countGap: "warnCount",
  advance: "warnAdvance", paidAhead: "warnPaidAhead", taxOver: "taxOver", taxOverLast: "taxOverLast", cashGap: "warnCash",
  tooEarly: "tooEarly", newName: "newName", boxBelowZero: "boxBelowZero",
};
const FAULT = { missing: "isMissing", notNumber: "isNoNumber", notWhole: "isNotWhole" } as const;

export function problemText(tr: (key: DictKey) => string, p: DayProblem): string {
  if (p.what === "refused") return errorText(p.text);
  const field = DAY_FIELDS[p.section].find((f) => f.key === p.field);
  return tr(FAULT[p.what]).replace("{field}", field ? tr(field.label) : "");
}

export const warningText = (tr: (key: DictKey) => string, w: DayWarning) =>
  w.what === "countMoved" ? countMovedText(w.count!) : tr(WARNING[w.what])
    .replace("{text}", isolate(w.text ?? ""))
    .replace("{box}", w.box ? walletName(tr, w.box) : "")
    .replace("{what}", w.count ? countName(w.count) : "");

/** The lines with one empty line under them, ready for the next one. */
export function withEmptyLine(c: DayContext, section: DaySection, rows: DayRow[]): DayRow[] {
  if (section === "labor") return rows;
  const last = rows[rows.length - 1];
  return last && isBlank(section, last) ? rows : [...rows, newRow(c, section, last)];
}

export const EMPTY_PAGE: DayPage = { rows: [], book: "", page: "" };

/** Only what was typed is kept. */
export const typedPages = (body: DayBody, sections: readonly DaySection[]): DayBody =>
  Object.fromEntries(sections.map((s) => [s, { ...(body[s] ?? EMPTY_PAGE), rows: typedRows(body, s) }]));
