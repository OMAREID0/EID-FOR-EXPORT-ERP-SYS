import { AuthScreen, AuthSplash } from "@/components/auth-screen";
import { UserButton } from "@/lib/auth/gates";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { t, type DictKey } from "@/lib/plant/i18n";
import { cn } from "@/lib/utils";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  Boxes,
  Coins,
  Factory,
  FileSpreadsheet,
  Flame,
  Home,
  Landmark,
  Menu,
  Settings,
  Ship,
  Truck,
  Users,
  Wallet,
  Wheat,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { PlantState, useNav, usePlant } from "./plant-state";
import { Button } from "./ui";

const ICONS: Record<string, typeof Home> = {
  home: Home,
  chambers: Flame,
  attendance: Users,
  attendanceLabor: Factory,
  wood: Wheat,
  inventory: Boxes,
  charcoalBags: Boxes,
  sales: Coins,
  customers: Users,
  export: Ship,
  labor: Factory,
  expenses: Truck,
  treasury: Wallet,
  ledgers: Landmark,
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

  const primary = items.slice(0, 4);

  return (
    <div className="min-h-dvh bg-bg text-ink">
      <aside className="fixed inset-y-0 start-0 hidden w-56 flex-col bg-rail text-rail-fg lg:flex">
        <div className="px-5 pt-6 pb-4">
          <p className="font-display text-2xl leading-none tracking-tight">{tr("app")}</p>
          <p className="mt-1 text-xs text-rail-muted">{tr("tagline")}</p>
        </div>
        <nav className="flex flex-1 flex-col gap-0.5 px-3">
          {items.map((it) => {
            const Icon = ICONS[it.key] ?? Home;
            const active = it.to === "/" ? path === "/" : path.startsWith(it.to);
            return (
              <Link
                key={it.to}
                to={it.to}
                className={cn(
                  "flex min-h-11 items-center gap-2 rounded-[var(--radius-sm)] px-3 text-sm",
                  active ? "bg-rail-raised text-rail-fg" : "text-rail-muted hover:bg-rail-raised hover:text-rail-fg",
                )}
              >
                <Icon className="size-4" />
                {tr(it.key as DictKey)}
              </Link>
            );
          })}
        </nav>
        <div className="px-4 py-4 text-xs text-rail-muted">
          {tr("actingAs")} {role}
        </div>
      </aside>

      <div className="lg:ps-56">
        <header className="sticky top-0 z-20 flex min-h-14 items-center justify-between gap-3 border-b border-line bg-bg/90 px-4 backdrop-blur">
          <div className="lg:hidden">
            <p className="font-display text-lg">{tr("app")}</p>
          </div>
          <div className="ms-auto flex items-center gap-2">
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
        <main className="mx-auto w-full max-w-6xl px-4 py-5 pb-24 lg:pb-8">{children}</main>
      </div>

      <nav className="fixed inset-x-0 bottom-0 z-20 flex border-t border-line bg-surface lg:hidden">
        {primary.map((it) => {
          const Icon = ICONS[it.key] ?? Home;
          const active = it.to === "/" ? path === "/" : path.startsWith(it.to);
          return (
            <Link
              key={it.to}
              to={it.to}
              className={cn(
                "flex min-h-14 flex-1 flex-col items-center justify-center gap-1 text-[11px]",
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
          className="flex min-h-14 flex-1 flex-col items-center justify-center gap-1 text-[11px] text-ink-faint"
          onClick={() => setMore(true)}
        >
          <Menu className="size-4" />
          {tr("more")}
        </button>
      </nav>

      {more ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button className="absolute inset-0 bg-ink/40" type="button" onClick={() => setMore(false)} />
          <div className="absolute inset-x-0 bottom-0 rounded-t-[var(--radius-xl)] bg-surface p-4 pb-8">
            <div className="grid grid-cols-2 gap-2">
              {items.map((it) => (
                <Link
                  key={it.to}
                  to={it.to}
                  onClick={() => setMore(false)}
                  className="flex min-h-11 items-center rounded-[var(--radius-md)] border border-line px-3 text-sm"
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
