import { desktop } from "@/components/desktop";
import { currentLang, displayMoney, displayPrice, displayPriceOrDash } from "@/components/language";
import { cn } from "@/lib/utils";
import { latinDigits } from "@/lib/plant/decimal";
import { t } from "@/lib/plant/i18n";
import { formatWeightFromKg, formatWeightFromTons } from "@/lib/plant/units";
import * as Dialog from "@radix-ui/react-dialog";
import { Branch as DismissableBranch } from "@radix-ui/react-dismissable-layer";
import { Children, isValidElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, InputHTMLAttributes, KeyboardEvent, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { createPortal } from "react-dom";

export function Button({
  variant = "primary",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost" | "danger" | "rail";
}) {
  const styles = {
    primary:
      "border border-ember bg-ember text-accent-fg hover:bg-molten hover:shadow-[0_0_24px_rgba(224,122,61,0.28)] [&_svg]:transition-transform [&_svg]:duration-200 hover:[&_svg]:translate-x-1",
    ghost:
      "border border-bone bg-transparent text-bone hover:border-ember",
    danger: "border border-oxide bg-oxide text-bone hover:border-molten",
    rail: "border border-ash bg-transparent text-bone hover:border-ember",
  } as const;
  return (
    <button
      className={cn(
        "inline-flex h-12 min-h-12 items-center justify-center gap-2 rounded-full px-6 text-sm font-medium transition-[background,border-color,box-shadow] duration-[240ms] disabled:opacity-40",
        styles[variant],
        className,
      )}
      {...props}
    />
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  const isNumber = props.inputMode === "decimal" || props.inputMode === "numeric";
  return (
    <input
      {...props}
      onChange={(e) => {
        const field = e.currentTarget;
        const latin = isNumber ? latinDigits(field.value) : field.value;
        if (latin !== field.value) {
          // Typed with an Arabic keyboard. Every sign keeps its place, so the cursor does too.
          const place = field.selectionStart;
          field.value = latin;
          field.setSelectionRange(place, place);
        }
        props.onChange?.(e);
      }}
      className={cn(
        "h-12 min-h-12 w-full rounded-[12px] border border-ash bg-shelf px-4 text-bone outline-none",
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
        "min-h-24 w-full rounded-[12px] border border-ash bg-shelf px-4 py-3 text-bone outline-none",
        props.className,
      )}
    />
  );
}

const DROP_CLOSE_MS = 500;

function optionText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(optionText).join("");
  if (isValidElement(node)) return optionText((node.props as { children?: ReactNode }).children);
  return "";
}

function readOptions(children: ReactNode): { value: string; label: string; disabled: boolean }[] {
  const out: { value: string; label: string; disabled: boolean }[] = [];
  const walk = (nodes: ReactNode) => {
    Children.forEach(nodes, (child) => {
      if (!isValidElement(child)) return;
      const props = child.props as { value?: string | number; disabled?: boolean; children?: ReactNode };
      if (child.type === "option") {
        const label = optionText(props.children).trim();
        out.push({
          value: props.value != null ? String(props.value) : label,
          label,
          disabled: Boolean(props.disabled),
        });
      } else {
        walk(props.children);
      }
    });
  };
  walk(children);
  return out;
}

function useHoverDismiss(close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  const timer = useRef<number | null>(null);
  const roots = useRef<Set<HTMLElement>>(new Set());
  const cancel = () => {
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);
  const watch = useCallback((node: HTMLElement | null) => {
    if (node) roots.current.add(node);
  }, []);
  const unwatch = useCallback((node: HTMLElement | null) => {
    if (node) roots.current.delete(node);
  }, []);
  const held = (target: EventTarget | null) =>
    target instanceof Node && [...roots.current].some((root) => root.isConnected && root.contains(target));
  const enter = useCallback(() => cancel(), []);
  const leave = useCallback((event: { relatedTarget: EventTarget | null }) => {
    if (held(event.relatedTarget)) return;
    if (!window.matchMedia("(hover: hover)").matches) return;
    cancel();
    timer.current = window.setTimeout(() => {
      timer.current = null;
      closeRef.current();
    }, DROP_CLOSE_MS);
  }, []);
  return { enter, leave, watch, unwatch };
}

function measureMenu(anchor: HTMLElement, menu: HTMLElement, mode: "field" | "menu") {
  const rect = anchor.getBoundingClientRect();
  const width = mode === "field" ? Math.max(rect.width, 192) : Math.max(192, menu.offsetWidth);
  const gap = 8;
  let top = rect.bottom + gap;
  const height = menu.offsetHeight;
  if (top + height > window.innerHeight - 8 && rect.top - gap - height > 8) {
    top = rect.top - gap - height;
  }
  let left = mode === "menu" ? rect.right - width : rect.left;
  if (left + width > window.innerWidth - 8) left = window.innerWidth - 8 - width;
  if (left < 8) left = 8;
  return { top, left, width };
}

function MenuPanel({
  anchor,
  open,
  mode,
  onClose,
  enter,
  leave,
  watch,
  unwatch,
  children,
}: {
  anchor: React.RefObject<HTMLElement | null>;
  open: boolean;
  mode: "field" | "menu";
  onClose: () => void;
  enter: () => void;
  leave: (event: { relatedTarget: EventTarget | null }) => void;
  watch: (node: HTMLElement | null) => void;
  unwatch: (node: HTMLElement | null) => void;
  children: ReactNode;
}) {
  // Compiler drops the measured top/left and the panel jumps off the control.
  "use no memo";
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -9999, left: 8, width: 192 });
  useLayoutEffect(() => {
    if (!open) return;
    const menu = panel.current;
    if (menu) {
      watch(menu);
      const active = menu.querySelector(".is-on");
      if (active instanceof HTMLElement) {
        const nextTop = active.offsetTop - 8;
        const below = active.offsetTop + active.offsetHeight > menu.scrollTop + menu.clientHeight;
        if (nextTop < menu.scrollTop || below) menu.scrollTop = Math.max(0, nextTop);
      }
    }
    const place = () => {
      const host = anchor.current;
      const node = panel.current;
      if (!host || !node) return;
      const next = measureMenu(host, node, mode);
      setPos((prev) => (prev.top === next.top && prev.left === next.left && prev.width === next.width ? prev : next));
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      if (menu) unwatch(menu);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, mode, open, children, watch, unwatch]);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (anchor.current?.contains(target) || panel.current?.contains(target)) return;
      onClose();
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [anchor, onClose, open]);
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <DismissableBranch style={{ pointerEvents: "auto" }}>
      <div
        ref={panel}
        className="nk-drop nk-drop-panel"
        role="listbox"
        style={{ pointerEvents: "auto", top: pos.top, left: pos.left, width: pos.width }}
        onMouseEnter={enter}
        onMouseLeave={leave}
      >
        {children}
      </div>
    </DismissableBranch>,
    document.body,
  );
}

export function DropItem({
  children,
  onClick,
  active,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="option"
      disabled={disabled}
      className={cn("nk-drop-item", active && "is-on")}
      onPointerDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function DropMenu({
  label,
  open,
  onOpenChange,
  children,
}: {
  label: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  // Compiler rebuilds the anchor ref and the menu measures before it is set.
  "use no memo";
  const anchor = useRef<HTMLDivElement>(null);
  const close = () => onOpenChange(false);
  const { enter, leave, watch, unwatch } = useHoverDismiss(close);
  const setAnchor = useCallback((node: HTMLDivElement | null) => {
    if (anchor.current && anchor.current !== node) unwatch(anchor.current);
    anchor.current = node;
    if (node) watch(node);
  }, [watch, unwatch]);
  return (
    <div
      ref={setAnchor}
      className="relative"
      onMouseEnter={enter}
      onMouseLeave={leave}
    >
      <Button
        type="button"
        variant="ghost"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
      >
        {label}
      </Button>
      <MenuPanel anchor={anchor} open={open} mode="menu" onClose={close} enter={enter} leave={leave} watch={watch} unwatch={unwatch}>
        {children}
      </MenuPanel>
    </div>
  );
}

export function Select({
  children,
  className,
  value,
  defaultValue,
  onChange,
  disabled,
  name,
  required,
  "aria-label": says,
}: SelectHTMLAttributes<HTMLSelectElement>) {
  // Compiler rebuilds the anchor ref and the menu measures before it is set.
  "use no memo";
  const options = useMemo(() => readOptions(children), [children]);
  const controlled = value != null;
  const native = useRef<HTMLSelectElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [uncontrolled, setUncontrolled] = useState(() =>
    defaultValue != null ? String(defaultValue) : (options[0]?.value ?? ""),
  );
  const current = controlled ? String(value) : uncontrolled;
  const label = options.find((option) => option.value === current)?.label ?? current;
  const { enter, leave, watch, unwatch } = useHoverDismiss(() => setOpen(false));
  const setAnchor = useCallback((node: HTMLDivElement | null) => {
    if (anchor.current && anchor.current !== node) unwatch(anchor.current);
    anchor.current = node;
    if (node) watch(node);
  }, [watch, unwatch]);
  const choose = (next: string) => {
    const el = native.current;
    if (!el) return;
    if (!controlled) setUncontrolled(next);
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    if (setter) setter.call(el, next);
    else el.value = next;
    el.dispatchEvent(new Event("change", { bubbles: true }));
    setOpen(false);
  };
  return (
    <div
      ref={setAnchor}
      className={cn("relative w-full", className)}
      onMouseEnter={enter}
      onMouseLeave={leave}
    >
      <button
        type="button"
        className="nk-select"
        disabled={disabled}
        aria-label={says ? `${says}: ${label}` : undefined}
        aria-expanded={open}
        onClick={() => setOpen((next) => !next)}
      >
        <span className="min-w-0 flex-1 truncate">{label || "—"}</span>
        <span className="nk-select-mark" aria-hidden="true" />
      </button>
      <select
        ref={native}
        name={name}
        required={required}
        disabled={disabled}
        className="nk-native-select"
        tabIndex={-1}
        aria-hidden="true"
        value={controlled ? current : undefined}
        defaultValue={controlled ? undefined : defaultValue}
        onChange={(event) => {
          if (!controlled) setUncontrolled(event.target.value);
          onChange?.(event);
        }}
      >
        {children}
      </select>
      <MenuPanel anchor={anchor} open={open} mode="field" onClose={() => setOpen(false)} enter={enter} leave={leave} watch={watch} unwatch={unwatch}>
        {options.map((option) => (
          <DropItem
            key={`${option.value}-${option.label}`}
            active={option.value === current}
            disabled={option.disabled}
            onClick={() => choose(option.value)}
          >
            {option.label || "—"}
          </DropItem>
        ))}
      </MenuPanel>
    </div>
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
    <label className="grid content-start gap-2 text-sm">
      <span className={tone === "rail" ? "nk-label text-clay" : "nk-label"}>{label}</span>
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
        "nk-card rounded-[16px] p-6 md:p-8",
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
    <span className={cn("inline-flex min-h-6 items-center rounded-full px-2 py-1 text-xs font-medium", map[tone])}>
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
        <Dialog.Overlay className="fixed inset-0 z-40 bg-soot/80" />
        <Dialog.Content
          className={cn(
            "nk-card fixed top-1/2 left-1/2 z-50 max-h-[90vh] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-[16px] p-6 md:p-8",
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
  locked,
}: {
  children: ReactNode;
  className?: string;
  roomy?: boolean;
  /** Nothing on the page can be typed or clicked. Left out: the page is never locked. */
  locked?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        }
      },
      { threshold: 0.08, rootMargin: "0px 0px -4% 0px" },
    );
    const watch = () => {
      let index = 0;
      for (const child of root.children) {
        const el = child as HTMLElement;
        if (!el.classList.contains("is-in") && !el.classList.contains("nk-await")) {
          el.classList.add("nk-await");
          el.style.animationDelay = `${Math.min(index, 5) * 80}ms`;
        }
        if (!el.classList.contains("is-in")) io.observe(el);
        index += 1;
      }
    };
    watch();
    const mo = new MutationObserver(watch);
    mo.observe(root, { childList: true });
    const fallback = window.setTimeout(() => {
      for (const child of root.children) {
        const el = child as HTMLElement;
        const box = el.getBoundingClientRect();
        if (box.top < window.innerHeight && box.bottom > 0) el.classList.add("is-in");
      }
    }, 800);
    return () => {
      window.clearTimeout(fallback);
      io.disconnect();
      mo.disconnect();
    };
  }, []);
  const page = (
    <div ref={ref} className={cn(roomy ? "page-stack-roomy" : "page-stack", className)}>
      {children}
    </div>
  );
  return locked === undefined ? page : <fieldset disabled={locked} className="contents">{page}</fieldset>;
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
          <h1 className="font-display text-3xl">{title}</h1>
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

export function Money({
  value,
  hide,
  currency,
}: {
  value: string | number | null | undefined;
  hide?: boolean;
  currency?: string;
}) {
  if (hide || value == null || value === "") return <span className="text-ink-faint">—</span>;
  return <span className="tabular">{displayMoney(value, currency)}</span>;
}

/** The price of one bag or one kilogram, with all its decimals. */
export function UnitPrice({ value }: { value: string | number | null | undefined }) {
  return <span className="tabular">{displayPrice(value)}</span>;
}

export function Price({ value }: { value: string | number | null | undefined }) {
  return <span className="tabular">{displayPriceOrDash(value)}</span>;
}

export function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="nk-label">{label}</dt>
      <dd className="mt-2 font-display text-2xl tabular">{value}</dd>
    </div>
  );
}

export function EmptyState({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <Card>
      <p className="text-sm text-clay">{text}</p>
      {action ? <div className="mt-6">{action}</div> : null}
    </Card>
  );
}

export function confirmAction(message: string): boolean {
  const lang = currentLang();
  return desktop()?.confirm(message, t(lang, "yes"), t(lang, "cancel")) ?? window.confirm(message);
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
    form.querySelectorAll<HTMLElement>("input:not(.nk-native-select), textarea, button.nk-select, button[type='submit']"),
  ).filter((n) => !n.hasAttribute("disabled"));
  const i = nodes.indexOf(el);
  if (i >= 0 && i < nodes.length - 1) nodes[i + 1]?.focus();
}

export function downloadFile(filename: string, content: BlobPart, mime: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  // Not at once: the browser still needs it to start the download.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
