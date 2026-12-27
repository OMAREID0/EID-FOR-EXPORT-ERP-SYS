import { AuthScreen, AuthSplash } from "@/components/auth-screen";
import { UserButton } from "@/lib/auth/gates";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { type DictKey } from "@/lib/plant/i18n";
import { primaryNav } from "@/lib/plant/rbac";
import { cn } from "@/lib/utils";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  Boxes,
  CloudFog,
  Coins,
  Factory,
  Flag,
  FileSpreadsheet,
  Filter,
  Flame,
  Home,
  Landmark,
  LockKeyhole,
  Logs,
  Menu,
  NotebookPen,
  Settings,
  Ship,
  Truck,
  Users,
  Wallet,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { chooseLang } from "./language";
import { PlantState, useNav, usePlant } from "./plant-state";
import { Button } from "./ui";

const ICONS: Record<string, typeof Home> = {
  home: Home,
  openingPage: Flag,
  dailyEntry: NotebookPen,
  chambers: Flame,
  attendance: Users,
  attendanceLabor: Factory,
  wood: Logs,
  inventory: Boxes,
  charcoalBags: Boxes,
  dust: CloudFog,
  sorting: Filter,
  sales: Coins,
  customers: Users,
  export: Ship,
  labor: Factory,
  expenses: Truck,
  treasury: Wallet,
  assets: Landmark,
  reports: FileSpreadsheet,
  monthClose: LockKeyhole,
  staff: Users,
  settings: Settings,
};

const ROLE_NAME = { Admin: "admin", Accountant: "accountant", SiteSupervisor: "supervisor" } as const;

function ShellInner({ children }: { children: ReactNode }) {
  const { user, isPending } = useCurrentUserState();
  if (isPending) return <AuthSplash />;
  if (!user) return <AuthScreen />;
  return (
    <PlantState>
      <LoadedShell>{children}</LoadedShell>
    </PlantState>
  );
}

function LoadedShell({ children }: { children: ReactNode }) {
  const { tr, lang, boot, loading, error, role } = usePlant();
  const items = useNav();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const [more, setMore] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const [mark, setMark] = useState({ top: 0, height: 0, left: 0, on: false });
  const dest = items.map((it) => it.to).join("|");
  const showShell = !(loading && !boot) && !error;

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const place = () => {
      const active = nav.querySelector<HTMLElement>("[data-active='true']");
      if (!active) {
        setMark((prev) => (prev.on ? { ...prev, on: false } : prev));
        return;
      }
      const next = {
        top: active.offsetTop,
        height: active.offsetHeight,
        // The mark sits where the line of text begins.
        left: getComputedStyle(nav).direction === "rtl" ? active.offsetLeft + active.offsetWidth - 2 : active.offsetLeft,
        on: true,
      };
      setMark((prev) =>
        prev.top === next.top && prev.height === next.height && prev.left === next.left && prev.on
          ? prev
          : next,
      );
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [path, dest, showShell]);

  useEffect(() => {
    if (!more) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMore(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [more]);

  if (loading && !boot) {
    return (
      <div className="grid min-h-dvh place-items-center bg-bg px-6 text-center">
        <div>
          <p className="font-display text-3xl tracking-tight text-ink">{tr("app")}</p>
          <p className="mt-1 text-sm text-ink-soft">{tr("openingBooks")}</p>
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="grid min-h-dvh place-items-center bg-bg p-6 text-center">
        <p className="text-danger">{error}</p>
      </div>
    );
  }

  const primary = primaryNav(role);
  const demo = Boolean((boot as { demo?: boolean } | null)?.demo);

  return (
    <div className="plant-shell">
      <aside className="plant-aside">
        <div className="plant-aside-brand">
          <p className="font-display text-2xl leading-none tracking-tight">{tr("app")}</p>
          <p className="mt-1 text-xs text-rail-muted">{tr("tagline")}</p>
        </div>
        <nav className="plant-nav" ref={navRef}>
          <span
            className="nk-nav-mark"
            style={{ top: mark.top, height: mark.height, left: mark.left, opacity: mark.on ? 1 : 0 }}
            aria-hidden="true"
          />
          {items.map((it) => {
            const Icon = ICONS[it.key] ?? Home;
            const active = it.to === "/" ? path === "/" : path.startsWith(it.to);
            return (
              <Link
                key={it.to}
                to={it.to}
                data-active={active ? "true" : undefined}
                className={cn(
                  "flex min-h-11 items-center gap-2 px-4 text-sm",
                  it.child && "ms-4",
                  active ? "text-bone" : "text-clay hover:text-bone",
                )}
              >
                <Icon className="size-4" />
                {tr(it.key as DictKey)}
              </Link>
            );
          })}
        </nav>
        <div className="plant-aside-foot">
          {tr("actingAs")} {tr(ROLE_NAME[role])}
          {demo ? <span className="ms-2 rounded-full bg-ember/20 px-2 py-0.5 text-[10px] text-ember">{tr("demoChip")}</span> : null}
        </div>
      </aside>

      <header className="plant-header">
        <div className="plant-header-brand">
          <p className="font-display text-lg">{tr("app")}</p>
        </div>
        <div className="plant-header-tools">
          {demo ? (
            <span className="hidden rounded-full border border-line px-2 py-1 text-[11px] text-ink-faint sm:inline">
              {tr("demoChip")}
            </span>
          ) : null}
          <button
            type="button"
            className="inline-flex min-h-11 items-center px-3 text-sm text-clay hover:text-bone"
            onClick={() => chooseLang(lang === "ar" ? "en" : "ar")}
          >
            {lang === "ar" ? "English" : "العربية"}
          </button>
          <UserButton signOutText={tr("signOut")} />
        </div>
      </header>

      <main className="plant-main">
        <div className="plant-main-inner">{children}</div>
      </main>

      <nav className="plant-bottom">
        {primary.map((it) => {
          const Icon = ICONS[it.key] ?? Home;
          const active = it.to === "/" ? path === "/" : path.startsWith(it.to);
          return (
            <Link
              key={it.to}
              to={it.to}
              className={cn(
                "plant-tab",
                active ? "text-accent" : "text-ink-faint",
              )}
            >
              <Icon className="size-4" />
              {tr(it.key as DictKey)}
            </Link>
          );
        })}
        <button
          type="button"
          className="plant-tab text-ink-faint"
          onClick={() => setMore(true)}
        >
          <Menu className="size-4" />
          {tr("more")}
        </button>
      </nav>

      {more ? (
        <div className="nk-more" role="dialog" aria-modal="true" aria-label={tr("more")}>
          <div className="nk-more-bar">
            <p className="font-display text-lg">{tr("app")}</p>
            <Button variant="ghost" onClick={() => setMore(false)}>
              {tr("cancel")}
            </Button>
          </div>
          <nav className="nk-more-nav">
            {items.map((it) => {
              const active = it.to === "/" ? path === "/" : path.startsWith(it.to);
              return (
                <Link
                  key={it.to}
                  to={it.to}
                  onClick={() => setMore(false)}
                  className={cn("nk-more-link", active && "is-active", it.child && "is-child")}
                >
                  {tr(it.key as DictKey)}
                </Link>
              );
            })}
          </nav>
        </div>
      ) : null}
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return <ShellInner>{children}</ShellInner>;
}
