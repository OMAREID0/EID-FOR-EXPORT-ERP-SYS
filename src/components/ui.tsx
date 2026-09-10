import { cn } from "@/lib/utils";
import { displayMoney, displayPriceOrDash } from "@/lib/plant/decimal";
import { formatWeightFromKg, formatWeightFromTons } from "@/lib/plant/units";
import * as Dialog from "@radix-ui/react-dialog";
import type { ButtonHTMLAttributes, InputHTMLAttributes, KeyboardEvent, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

export function Button({
  variant = "primary",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost" | "danger" | "rail";
}) {
  const styles = {
    primary:
      "bg-accent text-accent-fg hover:opacity-90 shadow-[0_1px_0_rgba(255,255,255,0.12)_inset]",
    ghost: "bg-surface text-ink border border-line hover:bg-surface-2",
    danger: "bg-danger text-accent-fg hover:opacity-90",
    rail: "bg-transparent text-rail-fg hover:bg-rail-raised border border-rail-line",
  } as const;
  return (
    <button
      className={cn(
        "inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--radius-sm)] px-4 text-sm font-medium transition-opacity duration-[var(--motion-quick)] disabled:opacity-40",
        styles[variant],
        className,
      )}
      {...props}
    />
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={cn(
        "min-h-11 w-full rounded-[var(--radius-sm)] border border-line bg-surface px-3 text-ink outline-none ring-accent/30 focus:ring-2",
        props.className,
      )}
    />
  );
}

export function DateInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const lang = typeof document !== "undefined" ? document.documentElement.lang || "en" : "en";
  return <Input type="date" lang={lang} dir="ltr" {...props} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={cn(
        "min-h-24 w-full rounded-[var(--radius-sm)] border border-line bg-surface px-3 py-2 text-ink outline-none ring-accent/30 focus:ring-2",
        props.className,
      )}
    />
  );
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={cn(
        "min-h-11 w-full rounded-[var(--radius-sm)] border border-line bg-surface px-3 text-ink outline-none ring-accent/30 focus:ring-2",
        props.className,
      )}
    />
  );
}

export function Field({
  label,
  children,
  tone = "paper",
  error,
}: {
  label: string;
  children: ReactNode;
  tone?: "paper" | "rail";
  error?: string | null;
}) {
  return (
    <label className="grid gap-2 text-sm">
      <span className={tone === "rail" ? "font-medium text-rail-muted" : "font-medium text-ink-soft"}>{label}</span>
      {children}
      {error ? <span className="text-xs text-ember">{error}</span> : null}
    </label>
  );
}

export function WeightInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <Field label={label}>
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        inputMode="decimal"
      />
    </Field>
  );
}

export function Card({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={cn(
        "rounded-[var(--radius-xl)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] sm:p-6",
        className,
      )}
    >
      {children}
    </section>
  );
}

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "ok" | "warn" | "ember" | "danger";
  children: ReactNode;
}) {
  const map = {
    neutral: "bg-bg-sunken text-ink-soft",
    ok: "bg-ok/12 text-ok",
    warn: "bg-warn/12 text-warn",
    ember: "bg-ember/12 text-ember",
    danger: "bg-danger/12 text-danger",
  } as const;
  return (
    <span className={cn("inline-flex rounded-full px-2.5 py-1 text-xs font-medium", map[tone])}>
      {children}
    </span>
  );
}

export function Modal({
  open,
  onOpenChange,
  title,
  children,
  wide,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/40" />
        <Dialog.Content
          className={cn(
            "fixed top-1/2 left-1/2 z-50 max-h-[90vh] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-[var(--radius-xl)] border border-line bg-surface p-6 shadow-[var(--shadow-card)]",
            wide ? "w-[min(92vw,40rem)]" : "w-[min(92vw,640px)]",
          )}
        >
          <Dialog.Title className="font-display text-xl tracking-tight">{title}</Dialog.Title>
          <div className="mt-5">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function PageStack({
  children,
  className,
  roomy,
}: {
  children: ReactNode;
  className?: string;
  roomy?: boolean;
}) {
  return <div className={cn(roomy ? "page-stack-roomy" : "page-stack", className)}>{children}</div>;
}

export function PageHead({
  title,
  sub,
  children,
  align = "center",
}: {
  title: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
  align?: "center" | "end";
}) {
  return (
    <header className={cn("page-head", align === "end" && "page-head-end")}>
      <div>
        {typeof title === "string" || typeof title === "number" ? (
          <h1 className="font-display text-3xl tracking-tight">{title}</h1>
        ) : (
          title
        )}
        {sub ? <div className="mt-1 text-sm text-ink-soft">{sub}</div> : null}
      </div>
      {children ? <div className="page-actions">{children}</div> : null}
    </header>
  );
}

export function CardGrid({
  children,
  min = "md",
  className,
}: {
  children: ReactNode;
  min?: "sm" | "md" | "lg";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "card-grid",
        min === "sm" && "card-grid-sm",
        min === "lg" && "card-grid-lg",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Money({ value, hide }: { value: string | number | null | undefined; hide?: boolean }) {
  if (hide || value == null || value === "") return <span className="text-ink-faint">—</span>;
  return <span className="tabular">{displayMoney(value)}</span>;
}

export function Price({ value }: { value: string | number | null | undefined }) {
  return <span className="tabular">{displayPriceOrDash(value)}</span>;
}

export function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-ink-faint">{label}</dt>
      <dd className="font-display text-2xl tabular tracking-tight">{value}</dd>
    </div>
  );
}

export function EmptyState({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <Card className="text-center">
      <p className="text-sm text-ink-soft">{text}</p>
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </Card>
  );
}

export function confirmAction(message: string): boolean {
  return typeof window === "undefined" ? false : window.confirm(message);
}

export function WeightPair({
  tons,
  kg,
  kgLabel = "kg",
  tonLabel = "ton",
}: {
  tons?: string | number | null;
  kg?: string | number | null;
  kgLabel?: string;
  tonLabel?: string;
}) {
  const w = kg != null && String(kg) !== "" ? formatWeightFromKg(kg) : formatWeightFromTons(tons);
  return (
    <span className="tabular">
      {w.value} {w.unit === "ton" ? tonLabel : kgLabel}
    </span>
  );
}

export function todayISO() {
  const d = new Date();
  const z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

export function nonce() {
  return crypto.randomUUID();
}

export function onEnterNext(e: KeyboardEvent<HTMLFormElement>) {
  if (e.key !== "Enter") return;
  const el = e.target as HTMLElement;
  if (el.tagName === "TEXTAREA" || el.tagName === "BUTTON") return;
  e.preventDefault();
  const form = e.currentTarget;
  const nodes = Array.from(
    form.querySelectorAll<HTMLElement>("input, select, textarea, button[type='submit']"),
  ).filter((n) => !n.hasAttribute("disabled"));
  const i = nodes.indexOf(el);
  if (i >= 0 && i < nodes.length - 1) nodes[i + 1]?.focus();
}

export function downloadText(filename: string, text: string, mime = "text/csv") {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function backupFileName(d = new Date()) {
  const z = (n: number) => String(n).padStart(2, "0");
  return `plant-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}.json`;
}
