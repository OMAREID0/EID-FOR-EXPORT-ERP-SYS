/**
 * What the day page and the page of the first day share: reading one typed line, and posting many
 * lines one after the other, where a refused line leaves nothing behind.
 */
import { type DayBody, type DayProblem, type DayRow, type DaySection, type DayWarning, DAY_FIELDS } from "./day-rows.ts";
import { parseScaled, plainNumber } from "./decimal.ts";
import { runStructuralChecks } from "./invariants.ts";
import { type CountNews, letCountsStand } from "./counts.ts";
import { type Q, assertNoWalletBelowZero, withSetting } from "./posting.ts";

export type Said = DayWarning["what"] | { what: DayWarning["what"]; text: string };
export type Job = {
  section: DaySection;
  key: string;
  /** The lowest is posted first. */
  order: number;
  /** Returns what is worth a second look. */
  run: (q: Q) => Promise<Said[] | void>;
};

/** Reads one line, and notes every field that is empty or is not a number. */
export class Line {
  readonly section: DaySection;
  readonly row: DayRow;
  private readonly problems: DayProblem[];
  private ok = true;

  constructor(section: DaySection, row: DayRow, problems: DayProblem[]) {
    this.section = section;
    this.row = row;
    this.problems = problems;
  }

  get clean() {
    return this.ok;
  }
  /** One fault for each field is enough. */
  fault(field: string, what: DayProblem["what"]) {
    const { section, problems, row: { key } } = this;
    if (!problems.some((p) => p.section === section && p.key === key && p.field === field)) {
      problems.push({ section, key, field, what });
    }
    this.ok = false;
  }
  text(field: string) {
    return this.row[field]?.trim() ?? "";
  }
  pick(field: string) {
    const value = this.text(field);
    if (!value) this.fault(field, "missing");
    return value;
  }
  id(field: string) {
    return Number(this.pick(field));
  }
  /** Above zero, without its thousands signs. */
  number(field: string): string {
    if (!this.text(field)) {
      this.fault(field, "missing");
      return "0";
    }
    const value = this.zeroOrMore(field);
    if (Number(value) === 0) this.fault(field, "notNumber");
    return value;
  }
  zeroOrMore(field: string): string {
    if (!this.text(field)) return "0";
    try {
      const plain = plainNumber(this.text(field));
      if (parseScaled(plain, 6) < 0n) throw new Error("below zero");
      return plain;
    } catch {
      this.fault(field, "notNumber");
      return "0";
    }
  }
  whole(field: string): number {
    const value = Number(this.number(field));
    if (this.ok && !Number.isInteger(value)) this.fault(field, "notWhole");
    return value;
  }
}

/** The problems as they stand on the page, from the top down. */
export function fromTheTop(problems: DayProblem[], body: DayBody, sections: readonly DaySection[]): DayProblem[] {
  const place = (p: DayProblem) => {
    const row = (body[p.section]?.rows ?? []).findIndex((r) => r.key === p.key);
    const field = DAY_FIELDS[p.section].findIndex((f) => f.key === p.field);
    return sections.indexOf(p.section) * 1_000_000 + row * 100 + field;
  };
  return problems.sort((a, b) => place(a) - place(b));
}

/** The notebook and page of a section, for example "Wood book, page 12". */
function noteOf(body: DayBody, section: DaySection): string {
  const page = body[section];
  return [page?.book.trim(), page?.page.trim()].filter(Boolean).join(" · ");
}

type Read = { jobs: Job[]; problems: DayProblem[]; body: DayBody };
type Posted = { problems: DayProblem[]; warnings: DayWarning[] };
type Counted = Posted & { counts: CountNews[] };

/** Posts every line. A line the books refuse leaves nothing behind, and the next one is still tried. */
async function postLines(q: Q, { jobs, problems, body }: Read): Promise<Posted> {
  jobs.sort((a, b) => a.order - b.order);
  const warnings: DayWarning[] = [];
  await withSetting(q, "app.defer_wallets", "on", async () => {
    for (const { section, key, run } of jobs) {
      await q("savepoint day_line");
      try {
        const said = (await withSetting(q, "app.source_note", noteOf(body, section), () => run(q))) ?? [];
        for (const w of said) warnings.push({ section, key, ...(typeof w === "string" ? { what: w } : w) });
      } catch (e) {
        await q("rollback to savepoint day_line");
        problems.push({ section, key, what: "refused", text: e instanceof Error ? e.message : String(e) });
      }
      await q("release savepoint day_line");
    }
  });
  if (!problems.length) {
    try {
      await assertNoWalletBelowZero(q);
    } catch (e) {
      problems.push({ section: "cash", key: "", what: "refused", text: (e as Error).message });
    }
  }
  return { problems, warnings };
}

const failingChecks = async (q: Q) => (await runStructuralChecks(q)).filter((c) => !c.ok).map((c) => c.id);

/**
 * Posts the lines and runs the book checks once at the end. A check that failed before these lines
 * does not stop them. When there are problems the caller rolls back. `at` is the table of the page
 * where a count stands that these lines changed.
 */
export async function postAndCheck(
  q: Q,
  createdBy: string,
  read: () => Read,
  at: (what: CountNews["what"]) => DaySection,
): Promise<Posted> {
  const post = () => letCountsStand(q, createdBy, () => postLines(q, read()), (done) => done.problems.length > 0);
  const { problems, warnings, counts } = await postChecked(q, post);
  if (problems.length) return { problems, warnings };
  const told = counts.map((count) => ({
    section: at(count.what), key: "", what: count.again ? ("countAgain" as const) : ("countMoved" as const), count,
  }));
  return { problems, warnings: [...warnings, ...told] };
}

async function postChecked(q: Q, post: () => Promise<Counted>): Promise<Counted> {
  await q("savepoint page");
  const done = await post();
  if (done.problems.length) return done;
  const failing = await failingChecks(q);
  if (!failing.length) return done;
  await q("rollback to savepoint page");
  const before = await failingChecks(q);
  const broken = failing.filter((id) => !before.includes(id));
  if (!broken.length) return post();
  const text = `The book check ${broken.join(", ")} would fail after this day. Nothing was posted.`;
  return { problems: [{ section: "counts", key: "", what: "refused", text }], warnings: [], counts: [] };
}
