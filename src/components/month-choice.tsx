import { usePlant } from "@/components/plant-state";
import { Select, todayISO } from "@/components/ui";
import type { ReactNode } from "react";

/** The months the books have, newest first. */
function monthsSince(first: string): string[] {
  const list: string[] = [];
  let [year, month] = todayISO().split("-").map(Number) as [number, number];
  for (;;) {
    const code = `${year}-${String(month).padStart(2, "0")}`;
    list.push(code);
    if (code <= first) return list;
    [year, month] = month === 1 ? [year - 1, 12] : [year, month - 1];
  }
}

/** The head of a list, with what it shows: the newest lines, or all of one month. */
export function ListHead({ title, month, onMonth, children }: {
  title: ReactNode;
  month: string;
  onMonth: (month: string) => void;
  /** More things to choose than a month. */
  children?: ReactNode;
}) {
  const { tr, boot } = usePlant();
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-medium">{title}</h2>
      <Select className="w-auto" aria-label={tr("month")} value={month} onChange={(e) => onMonth(e.target.value)}>
        <option value="">{tr("newestLines")}</option>
        {children}
        {monthsSince(boot?.firstMonth ?? "").map((m) => <option key={m} value={m}>{m}</option>)}
      </Select>
    </div>
  );
}
