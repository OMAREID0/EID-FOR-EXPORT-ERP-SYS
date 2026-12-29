/** The result of a month in plain words: is he making money, and how much. */
import { isolate } from "@/components/language";
import { usePlant } from "@/components/plant-state";
import { Money, Stat } from "@/components/ui";
import { walletName } from "@/components/wallet-options";
import type { Markup, MarkupLimits, MarkupState } from "@/lib/plant/company-pnl";
import { groupThousands } from "@/lib/plant/decimal";
import { type DictKey, type Lang, MONTH_NAMES } from "@/lib/plant/i18n";
import type { MonthFigures } from "@/lib/plant/month-close";
import { cn } from "@/lib/utils";

/** "2026-03" as "March 2026". */
export function monthName(lang: Lang, code: string): string {
  const [year, month] = code.split("-");
  return `${MONTH_NAMES[lang][Number(month) - 1]} ${year}`;
}

const SAYS: Record<MarkupState, [DictKey, string]> = {
  Loss: ["stLoss", "text-danger"],
  BelowMinimum: ["stBelow", "text-danger"],
  Acceptable: ["stAcceptable", "text-warn"],
  OnTarget: ["stOnTarget", "text-ok"],
  CheckData: ["stCheck", "text-warn"],
  NoSales: ["stNoSales", "text-ink-soft"],
  NotComputable: ["stNoCost", "text-danger"],
};

/** One sentence and its colour. A month without sales is red when it cost money. */
export function MarkupSays({ markup, limits, className }: { markup: Markup; limits: MarkupLimits; className?: string }) {
  const { tr } = usePlant();
  const [says, tone] = SAYS[markup.state];
  return (
    <p className={cn(className, markup.alert ? "text-danger" : tone)}>
      {tr(says).replace("{min}", String(limits.minimum)).replace("{target}", String(limits.target)).replace("{max}", String(limits.ceiling))}
    </p>
  );
}

const percent = (value: string | null) => (value == null ? "—" : isolate(`${value}%`));

export function MonthHeadline({ figures }: { figures: MonthFigures }) {
  const { tr } = usePlant();
  const { withoutFound, corrections, rebates = "0", counts = "0" } = figures;
  // Version 11.1 kept only the sum of the counts.
  const { missed = counts.startsWith("-") ? counts.slice(1) : "0", found = counts.startsWith("-") ? "0" : counts, soldAbove = "0" } = figures;
  const said: [DictKey, string][] = [
    ["whyDiffer", corrections], ["whyRebates", rebates], ["countsTook", missed], ["countsGave", found], ["soldAbove", soldAbove],
  ];
  return (
    <>
      <MarkupSays markup={figures.markup} limits={figures.limits} className="font-display text-2xl" />
      <dl className="card-grid card-grid-sm mt-4">
        <Stat label={tr("netProfit")} value={<Money value={figures.netProfit} />} />
        <Stat label={tr("markupLine")} value={percent(figures.markup.afterTax)} />
        <Stat label={tr("sales")} value={<Money value={figures.sales} />} />
        <Stat label={tr("totalCost")} value={<Money value={figures.cost} />} />
      </dl>
      {said.map(([why, amount]) =>
        Number(amount) === 0 ? null : (
          <p key={why} className="mt-3 text-sm text-ink-soft">{tr(why).replace("{amount}", isolate(groupThousands(amount)))}</p>
        ),
      )}
      {withoutFound ? (
        <p className={cn("text-sm", withoutFound.alert ? "text-danger" : "text-ink-soft")}>
          {tr("withoutFound").replace("{percent}", percent(withoutFound.afterTax))}
        </p>
      ) : null}
    </>
  );
}

function Lines({ title, rows }: { title: string; rows: [string, string, boolean?][] }) {
  return (
    <div className="text-sm">
      <h3 className="nk-label mb-1">{title}</h3>
      <dl>
        {rows.map(([name, value, strong], i) => (
          <div key={i} className={cn("split-row py-1", strong && "border-t border-line font-medium")}>
            <dt className={strong ? undefined : "text-ink-soft"}>{name}</dt>
            <dd><Money value={value} /></dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Every figure that is kept when a month closes. Costs and tax have a minus, so each block adds up. */
export function MonthDetails({ figures: f }: { figures: MonthFigures }) {
  const { tr, lang } = usePlant();
  const minus = (v: string) => (Number(v) === 0 ? v : v.startsWith("-") ? v.slice(1) : `-${v}`);
  const total = (rows: { amount: string }[]) => rows.reduce((sum, r) => sum + Number(r.amount), 0).toFixed(2);
  return (
    <>
      <div className="card-grid mt-6">
        <Lines
          title={tr("profit")}
          rows={[
            [tr("factoryProfit"), f.factoryProfit],
            [tr("tradingProfit"), f.tradingProfit],
            [tr("adminCosts"), minus(f.adminCosts)],
            [tr("internalChange"), minus(f.internalChange)],
            [tr("operatingProfit"), f.operatingProfit, true],
            [`${tr("incomeTax")}${f.taxPercent ? ` (${Number(f.taxPercent)}%)` : ""}`, minus(f.incomeTax)],
            [tr("correctionsLine"), f.corrections],
            ...(Number(f.rebates ?? "0") === 0 ? [] : [[tr("rebatesLine"), f.rebates!] as [string, string]]),
            [tr("netProfit"), f.netProfit, true],
          ]}
        />
        <Lines title={tr("whatHeHas")} rows={[...f.has.map((r): [string, string] => [r.name[lang], r.amount]), [tr("total"), total(f.has), true]]} />
        <Lines title={tr("whatItOwes")} rows={[...f.owes.map((r): [string, string] => [r.name[lang], r.amount]), [tr("total"), total(f.owes), true]]} />
        <Lines title={tr("boxesAtEnd")} rows={f.boxes.map((b) => [walletName(tr, b.wallet), b.amount])} />
      </div>
      <table className="mt-6 text-sm">
        <thead className="text-ink-faint">
          <tr><th /><th>{tr("netProfit")}</th><th>{tr("markupLine")}</th></tr>
        </thead>
        <tbody>
          <tr className="border-t border-line">
            <td>{tr("lastThreeMonths")}</td>
            <td><Money value={f.threeMonths.netProfit} /></td>
            <td className={f.threeMonths.markup.alert ? "text-danger" : undefined}>{percent(f.threeMonths.markup.afterTax)}</td>
          </tr>
          <tr className="border-t border-line">
            <td>{tr("sinceDay").replace("{day}", isolate(f.year.from))}</td>
            <td><Money value={f.year.netProfit} /></td>
            <td className={f.year.markup.alert ? "text-danger" : undefined}>{percent(f.year.markup.afterTax)}</td>
          </tr>
        </tbody>
      </table>
      {f.rebates == null ? null : <p className="mt-2 text-sm text-ink-faint">{tr("wholePercents")}</p>}
    </>
  );
}
