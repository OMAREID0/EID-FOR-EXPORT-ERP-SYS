/**
 * The lines of the day page, as text, the way they stand in the notebooks. Shared by the screen
 * and the program behind it. Nothing here touches the books.
 */
import type { DictKey } from "./i18n.ts";
import type { CountNews } from "./counts.ts";
import type { Wallet } from "./types.ts";

export const DAY_SECTIONS = [
  "wood", "charcoal", "sacks", "loads", "steps", "labor", "spent", "finished", "sorted", "shop", "sales", "boxes", "cash", "counts",
] as const;
/** The page of the first day: what the factory had already. */
export const OPENING_SECTIONS = [
  "hadCash", "hadDebts", "hadWood", "hadKilns", "hadCharcoal", "hadSacks", "hadAssets",
] as const;
export type DaySection = (typeof DAY_SECTIONS)[number] | (typeof OPENING_SECTIONS)[number];

/** `key` names the line on the screen. Every other field is what was typed. */
export type DayRow = { key: string; [field: string]: string };
export type DayPage = {
  rows: DayRow[];
  /** The notebook these lines come from, and its page. */
  book: string;
  page: string;
};
export type DayBody = Partial<Record<DaySection, DayPage>>;

export const SECTION_NAME: Record<DaySection, DictKey> = {
  wood: "dayWood", charcoal: "dayCharcoal", sacks: "daySacks", loads: "dayLoads", steps: "daySteps", labor: "dayLabor",
  spent: "daySpent", finished: "dayFinished", sorted: "daySorted", shop: "dayShop", sales: "daySales", boxes: "dayBoxes",
  cash: "dayCash", counts: "dayCounts",
  hadCash: "hadCash", hadDebts: "hadDebts", hadWood: "hadWood", hadKilns: "hadKilns", hadCharcoal: "hadCharcoal", hadSacks: "hadSacks",
  hadAssets: "hadAssets",
};

/** A name is typed, with the names there are already to choose from. */
export type FieldKind = "pick" | "number" | "whole" | "text" | "tick" | "name";
export type DayField = {
  key: string;
  label: DictKey;
  kind: FieldKind;
  /** A choice that starts a line. Whatever is typed starts one too. */
  starts?: true;
};

const field = (key: string, label: DictKey, kind: FieldKind, starts?: true): DayField => ({ key, label, kind, starts });

const SALE: DayField[] = [
  field("customer", "customer", "pick"), field("grade", "grade", "pick"), field("bag", "bagType", "pick"),
  field("bags", "bagsSold", "whole"), field("average", "averagePerBag", "number"), field("price", "dayPrice", "number"),
  field("how", "howPaid", "pick"), field("part", "amountPaid", "number"), field("box", "paidInto", "pick"),
  field("item", "emptyBags", "pick"), field("sacks", "howMany", "whole"),
  field("transport", "costTransport", "number"), field("transportPaid", "takeFrom", "pick"),
];

export const DAY_FIELDS: Record<DaySection, DayField[]> = {
  wood: [
    field("supplier", "supplier", "pick"), field("wood", "woodType", "pick"), field("kg", "weightKg", "number"),
    field("price", "pricePerKg", "number"), field("ageUnit", "howOld", "pick"), field("age", "howMany", "whole"),
    field("unloading", "unloadingCost", "number"), field("unloadingPaid", "unloadingPaid", "pick"),
  ],
  charcoal: [
    field("supplier", "supplier", "pick"), field("grade", "grade", "pick"), field("bag", "bagType", "pick"),
    field("quantity", "bagsOrKilos", "number"), field("price", "dayPrice", "number"), field("paid", "paymentMethod", "pick"),
  ],
  sacks: [
    field("supplier", "supplier", "pick"), field("item", "emptyBags", "pick"), field("quantity", "howMany", "whole"),
    field("total", "totalPrice", "number"), field("paid", "paymentMethod", "pick"),
  ],
  loads: [field("kiln", "kiln", "pick"), field("wood", "woodType", "pick"), field("kg", "kgPerKiln", "number")],
  steps: [field("kiln", "kiln", "pick", true), field("step", "stepNow", "pick")],
  labor: [
    field("worker", "worker", "pick"), field("attendance", "attendance", "pick", true), field("night", "nightShift", "tick"),
    field("bonus", "bonus", "number"), field("deduction", "deduction", "number"), field("work", "work", "pick"),
  ],
  spent: [
    field("category", "category", "pick"), field("amount", "amount", "number"), field("paid", "paymentMethod", "pick"),
    field("supplier", "supplier", "pick"), field("kiln", "forWhat", "pick"), field("note", "description", "text"),
  ],
  finished: [
    field("kiln", "kiln", "pick"), field("bags", "bagsOut", "whole"), field("bag", "bagType", "pick"),
    field("average", "averageBag", "number"), field("price", "marketPrice", "number"),
    field("item", "emptyBags", "pick"), field("sacks", "howMany", "whole"),
  ],
  sorted: [
    field("raw", "rawCharcoal", "pick"), field("bags", "bagsIn", "number"), field("natural", "gradeNatural", "number"),
    field("dars", "gradeDars", "number"), field("sinn", "gradeSinn", "number"), field("turaab", "gradeTuraab", "number"),
  ],
  shop: SALE,
  sales: SALE,
  boxes: [
    field("what", "whatHappened", "pick", true), field("box", "container", "pick"), field("kind", "containerExpense", "pick"),
    field("amount", "amount", "number"), field("egp", "egpArrived", "number"), field("rate", "usdRate", "number"),
    field("perTon", "dayPerTon", "number"), field("paid", "cashBox", "pick"), field("supplier", "supplier", "pick"),
  ],
  cash: [
    field("what", "whatHappened", "pick", true), field("who", "who", "pick"), field("amount", "amount", "number"),
    field("box", "cashBox", "pick"), field("toBox", "putInto", "pick"), field("note", "notes", "text"),
  ],
  counts: [field("what", "whatCounted", "pick", true), field("counted", "leftNow", "number")],
  hadCash: [field("box", "cashBox", "pick"), field("amount", "amount", "number")],
  hadDebts: [
    field("what", "type", "pick"), field("name", "name", "name"), field("side", "whoOwes", "pick"), field("amount", "amount", "number"),
  ],
  hadWood: [
    field("wood", "woodType", "pick"), field("kg", "weightKg", "number"), field("price", "costPerKg", "number"),
    field("ageUnit", "howOldNow", "pick"), field("age", "howMany", "whole"),
  ],
  hadKilns: [
    field("kiln", "chamber", "pick"), field("wood", "woodType", "pick"), field("kg", "weightKg", "number"),
    field("price", "costPerKg", "number"), field("days", "loadedDaysAgo", "whole"), field("step", "stepNow", "pick"),
    field("spent", "spentOnIt", "number"),
  ],
  hadCharcoal: [
    field("grade", "grade", "pick"), field("bag", "bagType", "pick"), field("quantity", "bagsOrKilos", "number"),
    field("price", "costEach", "number"),
  ],
  hadSacks: [field("name", "emptyBags", "name"), field("quantity", "howMany", "whole"), field("total", "worthNow", "number")],
  hadAssets: [
    field("name", "name", "text"), field("center", "usedBy", "pick"), field("value", "worthNow", "number"),
    field("months", "monthsLeft", "whole"),
  ],
};

/** Nothing was typed on this line yet. The choices that a new line starts with do not count. */
export function isBlank(section: DaySection, row: DayRow): boolean {
  return DAY_FIELDS[section].every((f) => (f.kind === "pick" && !f.starts) || !row[f.key]?.trim());
}

/** A customer owes the factory, and the factory owes the others, unless he says so. */
export const usualSide = (what: string) => (what === "customer" || what === "exporter" ? "owesUs" : "weOwe");

/** The line after one answer on it. An answer that belonged to the old type of the line goes with it. */
export function answered(section: DaySection, row: DayRow, field: string, value: string): DayRow {
  const next = { ...row, [field]: value };
  if (field !== "what") return next;
  if (section === "hadDebts") next.side = usualSide(value);
  if (section === "cash") next.who = "";
  return next;
}

export const typedRows = (body: DayBody, section: DaySection): DayRow[] =>
  (body[section]?.rows ?? []).filter((row) => !isBlank(section, row));

/** Why a line cannot be posted. `text` is the answer of the books, when they refused it. */
export type DayProblem = {
  section: DaySection;
  key: string;
  field?: string;
  what: "missing" | "notNumber" | "notWhole" | "refused";
  text?: string;
};

/** Worth a second look. It does not stop the day. */
export type DayWarning = {
  section: DaySection;
  key: string;
  what:
    | "countAgain" | "countMoved" | "yieldOutside" | "sortGap" | "woodGap" | "countGap" | "advance" | "paidAhead" | "cashGap" | "tooEarly" | "taxOver" | "taxOverLast"
    | "newName" | "boxBelowZero";
  /** The size of it, when it has one. */
  text?: string;
  /** The count that these lines changed, or that has to be done again. */
  count?: CountNews;
  /** The cash box or bank it is about. */
  box?: Wallet;
};

export type DayFigures = {
  boxes: { wallet: Wallet; came: string; went: string; end: string }[];
  woodInKg: string;
  woodLoadedKg: string;
  bagsMade: string;
  sortedKg: string;
  sales: string;
  wages: string;
  spent: string;
};
