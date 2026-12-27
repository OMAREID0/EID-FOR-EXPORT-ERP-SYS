import type { Role } from "./types";

export type Permission =
  | "seeProfit"
  | "seeMoney"
  | "seeCost"
  | "seeRevenue"
  | "chambers"
  | "attendance"
  | "wood"
  | "sales"
  | "laborPayout"
  | "expenses"
  | "treasury"
  | "ledgers"
  | "reports"
  | "export"
  | "reopen"
  | "openings"
  | "users"
  | "settings"
  | "startBatch"
  | "closeBatch"
  | "daily"
  | "monthClose"
  | "dashboard";

const ADMIN: Permission[] = [
  "seeProfit",
  "seeMoney",
  "seeCost",
  "seeRevenue",
  "chambers",
  "attendance",
  "wood",
  "sales",
  "laborPayout",
  "expenses",
  "treasury",
  "ledgers",
  "reports",
  "export",
  "reopen",
  "openings",
  "users",
  "settings",
  "startBatch",
  "closeBatch",
  "daily",
  "monthClose",
  "dashboard",
];

const ACCOUNTANT: Permission[] = [
  "seeMoney",
  "seeRevenue",
  "wood",
  "sales",
  "laborPayout",
  "expenses",
  "treasury",
  "ledgers",
  "reports",
  "export",
  "attendance",
];

const SUPERVISOR: Permission[] = [
  "chambers",
  "attendance",
  "startBatch",
  "closeBatch",
  "export",
];

const MAP: Record<Role, Permission[]> = {
  Admin: ADMIN,
  Accountant: ACCOUNTANT,
  SiteSupervisor: SUPERVISOR,
};

export function can(role: Role, perm: Permission): boolean {
  return MAP[role].includes(perm);
}

/** Mobile four slots = these three + More. */
export function primaryNav(role: Role): { to: string; key: string }[] {
  if (role === "SiteSupervisor") {
    return [
      { to: "/chambers", key: "chambers" },
      { to: "/attendance", key: "labor" },
      { to: "/inventory", key: "charcoalBags" },
    ];
  }
  if (role === "Accountant") {
    return [
      { to: "/sales", key: "sales" },
      { to: "/treasury", key: "treasury" },
      { to: "/wood", key: "wood" },
    ];
  }
  return [
    { to: "/", key: "home" },
    { to: "/chambers", key: "chambers" },
    { to: "/sales", key: "sales" },
  ];
}

export function navFor(role: Role): { to: string; key: string; child?: boolean }[] {
  const items: { to: string; key: string; need: Permission | Permission[]; child?: boolean }[] = [
    { to: "/", key: "home", need: role === "SiteSupervisor" ? "chambers" : "dashboard" },
    { to: "/opening", key: "openingPage", need: "openings" },
    { to: "/daily", key: "dailyEntry", need: "daily" },
    { to: "/chambers", key: "chambers", need: "chambers" },
    { to: "/attendance", key: "labor", need: "attendance" },
    { to: "/wood", key: "wood", need: "wood" },
    { to: "/inventory", key: "charcoalBags", need: ["chambers", "wood", "sales"] },
    { to: "/sorting", key: "sorting", need: ["chambers", "wood"], child: true },
    { to: "/dust", key: "dust", need: ["chambers", "wood", "sales"], child: true },
    { to: "/sales", key: "sales", need: "sales" },
    { to: "/customers", key: "customers", need: "sales" },
    { to: "/export", key: "export", need: "export" },
    { to: "/expenses", key: "expenses", need: "expenses" },
    { to: "/treasury", key: "treasury", need: "treasury" },
    { to: "/assets", key: "assets", need: "treasury", child: true },
    { to: "/reports", key: "reports", need: "reports" },
    { to: "/close", key: "monthClose", need: "monthClose" },
    { to: "/staff", key: "staff", need: "users" },
    { to: "/settings", key: "settings", need: "settings" },
  ];
  return items
    .filter((i) => {
      const need = Array.isArray(i.need) ? i.need : [i.need];
      return need.some((p) => can(role, p));
    })
    .map(({ to, key, child }) => ({ to, key, child }));
}
