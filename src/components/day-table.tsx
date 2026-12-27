/** One section of the day page: its lines as a table, like the page of a notebook. */
import {
  applies,
  type Choice,
  choicesFor,
  type DayContext,
  knownNames,
  lineTotal,
  problemText,
  warningText,
  whatIsNeeded,
  withEmptyLine,
} from "@/components/day-choices";
import { Button, Card, Input, onEnterNext } from "@/components/ui";
import {
  answered,
  DAY_FIELDS,
  type DayField,
  type DayPage,
  type DayProblem,
  type DayRow,
  type DaySection,
  type DayWarning,
  isBlank,
  SECTION_NAME,
} from "@/lib/plant/day-rows";
import { formatCents, groupThousands } from "@/lib/plant/decimal";
import type { DictKey } from "@/lib/plant/i18n";
import { cn } from "@/lib/utils";
import { Plus, X } from "lucide-react";
import { useId } from "react";

type Said = { problems: DayProblem[]; warnings: DayWarning[] };

/** A plain list of the browser: letters and arrows choose from it, which is faster than the mouse. */
function Pick({ value, choices, label, onChange }: { value: string; choices: Choice[]; label: string; onChange: (value: string) => void }) {
  const known = choices.some((c) => c.value === value);
  return (
    <select className="day-pick" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {known ? null : <option value={value}>—</option>}
      {choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
    </select>
  );
}

/** A name typed from the notebook. The ones that are known already are offered. */
function NameInput({ value, names, label, onChange }: { value: string; names: string[]; label: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <>
      <Input className="day-cell w-44" aria-label={label} list={id} value={value} onChange={(e) => onChange(e.target.value)} />
      <datalist id={id}>{names.map((name) => <option key={name} value={name} />)}</datalist>
    </>
  );
}

/** One job or several. The day's pay is shared equally over them. */
function Work({ value, choices, label, more, onChange }: {
  value: string;
  choices: Choice[];
  label: string;
  more: string;
  onChange: (value: string) => void;
}) {
  const jobs = value ? value.split(",") : ["General"];
  const free = choices.find((c) => !jobs.includes(c.value));
  return (
    <span className="flex items-center gap-1">
      {jobs.map((job, i) => (
        <Pick
          key={i}
          value={job}
          label={label}
          choices={choices}
          onChange={(next) => onChange([...new Set(jobs.map((j, n) => (n === i ? next : j)))].join(","))}
        />
      ))}
      {jobs.length > 1 ? (
        <button type="button" className="day-icon" aria-label="−" onClick={() => onChange(jobs.slice(0, -1).join(","))}><X className="size-4" /></button>
      ) : null}
      {free ? (
        <button type="button" className="day-icon" title={more} aria-label={more} onClick={() => onChange([...jobs, free.value].join(","))}>
          <Plus className="size-4" />
        </button>
      ) : null}
    </span>
  );
}

function Cell({ c, section, field, row, onChange }: {
  c: DayContext;
  section: DaySection;
  field: DayField;
  row: DayRow;
  onChange: (value: string) => void;
}) {
  const value = row[field.key] ?? "";
  const label = c.tr(field.label);
  if (field.key === "worker") {
    const worker = c.boot.workers.find((w) => String(w.id) === value);
    const typed = c.lists.workers.find((w) => String(w.id) === value)?.typed;
    return <span className="whitespace-nowrap">{worker?.name}{typed ? <span className="ms-2 text-xs text-ok">{c.tr("dayIsPosted")}</span> : null}</span>;
  }
  if (field.key === "work") {
    return <Work value={value} choices={choicesFor(c, section, "work", row)} label={label} more={c.tr("addWork")} onChange={onChange} />;
  }
  if (field.kind === "pick") return <Pick value={value} choices={choicesFor(c, section, field.key, row)} label={label} onChange={onChange} />;
  if (field.kind === "tick") {
    return <input type="checkbox" aria-label={label} checked={value === "1"} onChange={(e) => onChange(e.target.checked ? "1" : "")} />;
  }
  if (field.kind === "name") {
    return <NameInput value={value} label={label} names={knownNames(c, section, row)} onChange={onChange} />;
  }
  const bag = field.key === "average" ? c.boot.bagTypes.find((b) => String(b.id) === row.bag)?.weight_kg : null;
  return (
    <Input
      className={cn("day-cell", field.kind === "text" ? "w-44" : "w-24 tabular")}
      aria-label={label}
      value={value}
      placeholder={bag ? String(Number(bag)) : undefined}
      inputMode={field.kind === "text" ? undefined : field.kind === "whole" ? "numeric" : "decimal"}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function DayTable({ c, section, page, said, onChange }: {
  c: DayContext;
  section: DaySection;
  page: DayPage;
  said: Said;
  onChange: (page: DayPage, changed?: string) => void;
}) {
  const { tr } = c;
  const id = useId();
  const { rows } = page;
  const fields = DAY_FIELDS[section].filter((f) => rows.some((row) => applies(c, section, f.key, row)));
  const totals = rows.map((row) => lineTotal(c, section, row));
  const hasTotal = totals.some((t) => t != null);
  const needed = whatIsNeeded(c, section);
  const patch = (row: DayRow, field: string, value: string) =>
    onChange({ ...page, rows: withEmptyLine(c, section, rows.map((r) => (r.key === row.key ? answered(section, r, field, value) : r))) }, row.key);

  if (needed) {
    return (
      <Card>
        <h2 id={`day-${section}`} className="font-display text-xl">{tr(SECTION_NAME[section])}</h2>
        <p className="mt-2 text-sm text-ink-faint">{tr(needed)}</p>
      </Card>
    );
  }
  return (
    <Card>
      <div id={`day-${section}`} className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="font-display text-xl">{tr(SECTION_NAME[section])}</h2>
        <div className="flex items-center gap-2 text-sm">
          <label htmlFor={`${id}b`} className="text-ink-faint">{tr("notebook")}</label>
          <Input id={`${id}b`} className="day-cell w-32" value={page.book} onChange={(e) => onChange({ ...page, book: e.target.value })} />
          <label htmlFor={`${id}p`} className="text-ink-faint">{tr("notebookPage")}</label>
          <Input id={`${id}p`} className="day-cell w-16" value={page.page} onChange={(e) => onChange({ ...page, page: e.target.value })} />
        </div>
      </div>
      {section === "labor" ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={() => onChange({ ...page, rows: rows.map((r) => ({ ...r, attendance: r.attendance || "Full" })) })}
          >
            {tr("everyoneCame")}
          </Button>
        </div>
      ) : null}
      <form className="mt-3 overflow-x-auto" onKeyDown={onEnterNext} onSubmit={(e) => e.preventDefault()}>
        <table className="day-table text-sm">
          <thead className="text-ink-faint">
            <tr>
              {fields.map((f) => <th key={f.key}>{tr(f.label)}</th>)}
              {hasTotal ? <th>{tr("total")}</th> : null}
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              const problems = said.problems.filter((p) => p.key === row.key);
              const warnings = said.warnings.filter((w) => w.key === row.key);
              const total = totals[i];
              return [
                <tr key={row.key} className={cn(problems.length && "is-wrong")}>
                  {fields.map((f) => (
                    <td key={f.key} className={cn(problems.some((p) => p.field === f.key) && "is-wrong-cell")}>
                      {applies(c, section, f.key, row) ? (
                        <Cell c={c} section={section} field={f} row={row} onChange={(value) => patch(row, f.key, value)} />
                      ) : null}
                    </td>
                  ))}
                  {hasTotal ? <td className="tabular">{total ? groupThousands(formatCents(total)) : null}</td> : null}
                  <td>
                    {section !== "labor" && !isBlank(section, row) ? (
                      <button
                        type="button"
                        className="day-icon"
                        title={tr("removeRow")}
                        aria-label={tr("removeRow")}
                        onClick={() => onChange({ ...page, rows: withEmptyLine(c, section, rows.filter((r) => r.key !== row.key)) }, row.key)}
                      >
                        <X className="size-4" />
                      </button>
                    ) : null}
                  </td>
                </tr>,
                problems.length || warnings.length ? (
                  <tr key={`${row.key}-said`} className="day-said">
                    <td colSpan={fields.length + 2}>
                      {problems.map((p) => <p key={`${p.field}${p.what}`} className="text-danger">{problemText(tr, p)}</p>)}
                      {warnings.map((w) => <p key={w.what} className="text-warn">{warningText(tr, w)}</p>)}
                    </td>
                  </tr>
                ) : null,
              ];
            })}
          </tbody>
        </table>
      </form>
    </Card>
  );
}

/** Everything the books said, in one place, with its section and line. */
export function DaySaid({ c, result, empty }: { c: DayContext; result: Said; empty: readonly DaySection[] }) {
  const { tr } = c;
  const place = (x: DayProblem | DayWarning) => {
    const rows = (c.body[x.section]?.rows ?? []).filter((r) => !isBlank(x.section, r));
    const line = rows.findIndex((r) => r.key === x.key) + 1;
    return [tr(SECTION_NAME[x.section]), line ? tr("lineIs").replace("{n}", String(line)) : ""].filter(Boolean).join(" · ");
  };
  const list = (title: DictKey, tone: string, rows: { at: string; section: DaySection; text: string }[]) =>
    rows.length ? (
      <div className="mb-4 text-sm">
        <p className={cn("mb-2 font-medium", tone)}>{tr(title)}</p>
        <ul className="space-y-1">
          {rows.map((r, i) => <li key={i}><a href={`#day-${r.section}`}>{r.at}</a>: {r.text}</li>)}
        </ul>
      </div>
    ) : null;
  return (
    <>
      {list("dayProblems", "text-danger", result.problems.map((p) => ({ at: place(p), section: p.section, text: problemText(tr, p) })))}
      {list("dayLook", "text-warn", result.warnings.map((w) => ({ at: place(w), section: w.section, text: warningText(tr, w) })))}
      {empty.length ? (
        <p className="mb-4 text-sm text-ink-soft">{tr("emptySections")}: {empty.map((s) => tr(SECTION_NAME[s])).join("، ")}</p>
      ) : null}
    </>
  );
}
