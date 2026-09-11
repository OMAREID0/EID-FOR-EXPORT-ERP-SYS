import { AuthScreen, AuthSplash } from "@/components/auth-screen";
import { UserButton } from "@/lib/auth/gates";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { t, type DictKey } from "@/lib/plant/i18n";
import { primaryNav } from "@/lib/plant/rbac";
import { cn } from "@/lib/utils";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  Boxes,
  CloudFog,
  Coins,
  Factory,
  FileSpreadsheet,
  Flame,
  Home,
  Logs,
  Menu,
  Settings,
  Ship,
  Truck,
  Users,
  Wallet,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { PlantState, useNav, usePlant } from "./plant-state";
import { Button } from "./ui";

const ICONS: Record<string, typeof Home> = {
  home: Home,
  chambers: Flame,
  attendance: Users,
  attendanceLabor: Factory,
  wood: Logs,
  inventory: Boxes,
  charcoalBags: Boxes,
  dust: CloudFog,
  sales: Coins,
  customers: Users,
  export: Ship,
  labor: Factory,
  expenses: Truck,
  treasury: Wallet,
  reports: FileSpreadsheet,
  staff: Users,
  settings: Settings,
};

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
  const { tr, lang, setLang, boot, loading, error, role } = usePlant();
  const items = useNav();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const [more, setMore] = useState(false);

  if (loading && !boot) {
    return (
      <div className="grid min-h-dvh place-items-center bg-bg px-4 text-center">
        <div>
          <p className="font-display text-3xl tracking-tight text-ink">{tr("app")}</p>
          <p className="mt-1 text-sm text-ink-soft">{tr("demoPinned")}</p>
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
        <nav className="plant-nav">
          {items.map((it) => {
            const Icon = ICONS[it.key] ?? Home;
            const active = it.to === "/" ? path === "/" : path.startsWith(it.to);
            return (
              <Link
                key={it.to}
                to={it.to}
                className={cn(
                  "flex min-h-11 items-center gap-2 rounded-[var(--radius-sm)] px-3 text-sm",
                  it.child && "ms-4",
                  active ? "bg-rail-raised text-rail-fg" : "text-rail-muted hover:bg-rail-raised hover:text-rail-fg",
                )}
              >
                <Icon className="size-4" />
                {tr(it.key as DictKey)}
              </Link>
            );
          })}
        </nav>
        <div className="plant-aside-foot">
          {tr("actingAs")} {role}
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
            className="min-h-11 rounded-full border border-line px-3 text-sm"
            onClick={() => setLang(lang === "en" ? "ar" : "en")}
          >
            {lang === "en" ? "العربية" : "English"}
          </button>
          <UserButton />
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
        <div className="fixed inset-0 z-40 lg:hidden">
          <button className="absolute inset-0 bg-ink/40" type="button" onClick={() => setMore(false)} />
          <div className="absolute inset-x-0 bottom-0 rounded-t-[var(--radius-xl)] bg-surface p-5 pb-8">
            <div className="more-grid">
              {items.map((it) => (
                <Link
                  key={it.to}
                  to={it.to}
                  onClick={() => setMore(false)}
                  className={cn(
                    "flex min-h-11 items-center rounded-[var(--radius-md)] border border-line px-3 text-sm",
                    it.child && "ms-3",
                  )}
                >
                  {tr(it.key as DictKey)}
                </Link>
              ))}
            </div>
            <Button className="mt-3 w-full" variant="ghost" onClick={() => setMore(false)}>
              {tr("cancel")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return <ShellInner>{children}</ShellInner>;
}

void t;
