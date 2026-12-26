import type { PerformanceMonth, PerformanceSeries } from "@/lib/plant/dashboard";
import { parseCents, roundAway } from "@/lib/plant/decimal";
import { useEffect, useRef, useState } from "react";

const FULL = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;
const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

const GUTTER = 64;
const TOP = 16;
const BOTTOM = 32;
const BAR_GAP = 3;
const BAR_MAX = 18;
const DOT_R = 4.5;

/** en-US currency, no decimals. Swap `currency` here if the ledger currency changes. */
export function chartMoney(value: string | null | undefined): string {
  if (value == null || value === "" || value === "—") return "—";
  try {
    const whole = roundAway(parseCents(value), 2, 0);
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "EGP",
      maximumFractionDigits: 0,
      minimumFractionDigits: 0,
    }).format(Number(whole));
  } catch {
    return "—";
  }
}

/** Four ticks. Ceiling is a clean step so an empty year cannot collapse to 0–4. */
export function axisTop(max: number): number {
  if (!(max > 0)) return 1200;
  const steps = [1, 2, 2.5, 5, 10];
  const rough = max / 3;
  const exp = Math.floor(Math.log10(rough));
  const pow = 10 ** exp;
  const n = rough / pow;
  let stepIdx = steps.findIndex((step) => n <= step + 1e-9);
  if (stepIdx < 0) stepIdx = steps.length - 1;
  let step = steps[stepIdx] * pow;
  let top = step * 3;
  if (top + 1e-6 < max) {
    stepIdx += 1;
    step = stepIdx >= steps.length ? steps[0] * pow * 10 : steps[stepIdx] * pow;
    top = step * 3;
  }
  if (top < 12) return 1200;
  return top;
}

function egpUnits(value: string | null): number | null {
  if (value == null) return null;
  return Number(roundAway(parseCents(value), 2, 0));
}

function centsOf(value: string | null): bigint {
  if (value == null) return 0n;
  return parseCents(value);
}

function hasActivity(row: { revenue: string; spend: string }): boolean {
  return centsOf(row.revenue) !== 0n || centsOf(row.spend) !== 0n;
}

function compactAxis(n: number): string {
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  const unit = abs >= 1_000_000 ? "m" : abs >= 1000 ? "k" : "";
  const scaled = unit === "m" ? abs / 1_000_000 : unit === "k" ? abs / 1000 : abs;
  const rounded = Math.round(scaled * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${sign}${text}${unit}`;
}

function barPath(x: number, y: number, width: number, height: number): string {
  if (height < 1 || width < 1) return "";
  const r = Math.min(3, width / 2, height);
  return `M ${x} ${y + height} L ${x} ${y + r} Q ${x} ${y} ${x + r} ${y} L ${x + width - r} ${y} Q ${x + width} ${y} ${x + width} ${y + r} L ${x + width} ${y + height} Z`;
}

function YearColumns({
  year,
  rows,
  month,
  onMonth,
  ready,
}: {
  year: number;
  rows: PerformanceMonth[];
  month: number | null;
  onMonth: (month: number | null) => void;
  ready: boolean;
}) {
  // Measured plot size is painted. The compiler drops that state without this opt-out.
  "use no memo";
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const units = rows.map((row) => ({
    revenue: egpUnits(row.revenue) ?? 0,
    spend: egpUnits(row.spend) ?? 0,
    net: row.net == null ? null : egpUnits(row.net),
    live: ready && hasActivity(row),
  }));
  const maxBar = Math.max(0, ...units.map((row) => Math.max(row.revenue, row.spend)));
  const minNet = Math.min(0, ...units.map((row) => (row.live && row.net != null ? row.net : 0)));
  const top = axisTop(maxBar);
  const bottom = minNet < 0 ? -axisTop(-minNet) : 0;
  const ticks = [0, 1, 2, 3].map((i) => bottom + ((top - bottom) * i) / 3);
  const plotW = Math.max(0, box.w - GUTTER);
  const plotH = Math.max(0, box.h - TOP - BOTTOM);
  const slot = plotW / 12;
  const barW = Math.min(BAR_MAX, Math.max(0, (slot - BAR_GAP) / 2));

  const yOf = (value: number) => {
    const span = top - bottom || 1;
    return TOP + plotH - ((value - bottom) / span) * plotH;
  };
  const centerOf = (index: number) => GUTTER + slot * index + slot / 2;
  const dimmed = (index: number) => month != null && month !== index + 1;

  const points = units.flatMap((row, index) => {
    if (!row.live || row.net == null) return [];
    return [{ index, x: centerOf(index), y: yOf(row.net) }];
  });
  const segments: { x1: number; y1: number; x2: number; y2: number; hot: boolean }[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const next = points[i];
    if (next.index !== prev.index + 1) continue;
    const hot = month == null || month === prev.index + 1 || month === next.index + 1;
    segments.push({ x1: prev.x, y1: prev.y, x2: next.x, y2: next.y, hot });
  }

  const hoverRow = hover != null ? rows[hover] : null;
  const hoverLive = hover != null && units[hover]?.live;
  const tipLeft = hover == null ? 0 : Math.min(Math.max(8, centerOf(hover) + 12), Math.max(8, box.w - 220));

  return (
    <div className="perf-plot" ref={ref}>
      {box.w > 0 && box.h > 0 ? (
        <svg viewBox={`0 0 ${box.w} ${box.h}`} width={box.w} height={box.h} role="img" aria-label={`${year}`}>
          {ticks.map((tick) => {
            const y = yOf(tick);
            return (
              <g key={tick}>
                <line x1={GUTTER} y1={y} x2={box.w} y2={y} stroke="rgba(232, 223, 210, 0.08)" />
                <text x={GUTTER - 10} y={y} textAnchor="end" dominantBaseline="middle" className="perf-axis">
                  {compactAxis(tick)}
                </text>
              </g>
            );
          })}
          {bottom < 0 ? <line x1={GUTTER} y1={yOf(0)} x2={box.w} y2={yOf(0)} stroke="rgba(232, 223, 210, 0.16)" /> : null}
          {units.map((row, index) => {
            const baseline = yOf(0);
            const cx = centerOf(index);
            const revH = row.live && row.revenue > 0 ? baseline - yOf(row.revenue) : 0;
            const spendH = row.live && row.spend > 0 ? baseline - yOf(row.spend) : 0;
            const opacity = dimmed(index) ? 0.35 : 1;
            return (
              <g key={index} opacity={opacity}>
                {revH > 0 ? <path d={barPath(cx - BAR_GAP / 2 - barW, baseline - revH, barW, revH)} fill="#e07a3d" /> : null}
                {spendH > 0 ? <path d={barPath(cx + BAR_GAP / 2, baseline - spendH, barW, spendH)} fill="#8d8378" /> : null}
              </g>
            );
          })}
          {segments.map((segment) => (
            <line
              key={`${segment.x1}-${segment.x2}`}
              x1={segment.x1}
              y1={segment.y1}
              x2={segment.x2}
              y2={segment.y2}
              stroke="#f2b56b"
              strokeWidth={2}
              opacity={month != null && !segment.hot ? 0.35 : 1}
            />
          ))}
          {points.map((point) => (
            <circle
              key={point.index}
              cx={point.x}
              cy={point.y}
              r={DOT_R}
              fill="#14110f"
              stroke="#f2b56b"
              strokeWidth={1.5}
              opacity={dimmed(point.index) ? 0.35 : 1}
            />
          ))}
          {SHORT.map((name, index) => (
            <text
              key={name}
              x={centerOf(index)}
              y={box.h - 8}
              textAnchor="middle"
              className="perf-axis"
              fill={month === index + 1 ? "#e07a3d" : "#a79a8c"}
              opacity={dimmed(index) ? 0.35 : 1}
            >
              {name}
            </text>
          ))}
        </svg>
      ) : null}
      <div
        className="perf-hits"
        style={{ left: GUTTER, bottom: BOTTOM, top: TOP }}
        onMouseLeave={() => setHover(null)}
      >
        {rows.map((row, index) => (
          <button
            key={row.month}
            type="button"
            className={month === row.month ? "is-on" : undefined}
            aria-pressed={month === row.month}
            aria-label={`${FULL[index]} ${year}`}
            onMouseEnter={() => setHover(index)}
            onFocus={() => setHover(index)}
            onBlur={() => setHover((current) => (current === index ? null : current))}
            onClick={() => onMonth(month === row.month ? null : row.month)}
          />
        ))}
      </div>
      {hoverRow && hover != null ? (
        <div className="perf-tip" style={{ left: tipLeft, top: 8 }} role="tooltip">
          <p className="perf-tip-title">{FULL[hover]} {year}</p>
          <p><span>Revenue</span><span>{hoverLive ? chartMoney(hoverRow.revenue) : "—"}</span></p>
          <p><span>Spend</span><span>{hoverLive ? chartMoney(hoverRow.spend) : "—"}</span></p>
          <p><span>Net profit</span><span>{hoverLive && hoverRow.net != null ? chartMoney(hoverRow.net) : "—"}</span></p>
        </div>
      ) : null}
    </div>
  );
}

const EMPTY: PerformanceMonth[] = FULL.map((_, index) => ({
  month: index + 1,
  revenue: "0.00",
  spend: "0.00",
  net: "0.00",
}));

export function PerformanceBoard({
  year,
  month,
  onMonth,
  series,
  seeProfit,
}: {
  year: number;
  month: number | null;
  onMonth: (month: number | null) => void;
  series: PerformanceSeries | null | undefined;
  seeProfit: boolean;
}) {
  const ready = series?.year === year && series.months.length === 12;
  const rows = (ready ? series.months : EMPTY).map((row) => (seeProfit ? row : { ...row, net: null }));
  const totals = ready ? (seeProfit ? series.allTime : { ...series.allTime, net: null }) : null;
  const picked = month != null ? rows[month - 1] : null;
  const scoped = month == null ? totals : picked ? { revenue: picked.revenue, spend: picked.spend, net: picked.net } : null;
  const scopeLine = month == null ? "Every closed period" : `${FULL[month - 1]} ${year}`;

  return (
    <section className="perf" aria-label="Main page performance">
      <div className="perf-board">
        <div className="perf-panel">
          <div className="perf-chart-head">
            <h3>{year}</h3>
            <ul className="perf-legend">
              <li><span className="perf-swatch perf-swatch-rev" />Revenue</li>
              <li><span className="perf-swatch perf-swatch-spend" />Spend</li>
              <li><span className="perf-swatch perf-swatch-net" />Net profit</li>
            </ul>
          </div>
          <YearColumns year={year} rows={rows} month={month} onMonth={onMonth} ready={ready} />
        </div>
        <aside className="perf-side">
          <Kpi label="Revenue" value={scoped ? chartMoney(scoped.revenue) : "…"} sub={scopeLine} />
          <Kpi label="Spend" value={scoped ? chartMoney(scoped.spend) : "…"} sub="Charcoal sold plus expenses" />
          <Kpi label="Net profit" value={scoped ? (scoped.net == null ? "—" : chartMoney(scoped.net)) : "…"} sub="Same figure as Reports" />
        </aside>
        <div className="perf-panel perf-table-wrap">
          <table className="perf-table">
            <thead>
              <tr>
                <th>Month</th>
                <th>Revenue</th>
                <th>Spend</th>
                <th>Net profit</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const empty = !ready || !hasActivity(row);
                const on = month === row.month;
                return (
                  <tr key={row.month} className={on ? "is-on" : undefined}>
                    <th scope="row">{SHORT[index]}</th>
                    <td>{empty ? "—" : chartMoney(row.revenue)}</td>
                    <td>{empty ? "—" : chartMoney(row.spend)}</td>
                    <td>{empty || row.net == null ? "—" : chartMoney(row.net)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <article className="perf-kpi">
      <p className="perf-kpi-label">{label}</p>
      <p className="perf-kpi-value">{value}</p>
      <p className="perf-kpi-sub">{sub}</p>
    </article>
  );
}
