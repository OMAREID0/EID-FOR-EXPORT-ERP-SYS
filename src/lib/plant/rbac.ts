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
];

const MAP: Record<Role, Permission[]> = {
  Admin: ADMIN,
  Accountant: ACCOUNTANT,
  SiteSupervisor: SUPERVISOR,
};

export function can(role: Role, perm: Permission): boolean {
  return MAP[role].includes(perm);
}

export function navFor(role: Role): { to: string; key: string }[] {
  const items: { to: string; key: string; need: Permission | Permission[] }[] = [
    { to: "/", key: "home", need: role === "SiteSupervisor" ? "chambers" : "dashboard" },
    { to: "/chambers", key: "chambers", need: "chambers" },
    { to: "/attendance", key: "attendance", need: "attendance" },
    { to: "/wood", key: "wood", need: "wood" },
    { to: "/inventory", key: "charcoalBags", need: "chambers" },
    { to: "/sales", key: "sales", need: "sales" },
    { to: "/customers", key: "customers", need: "sales" },
    { to: "/export", key: "export", need: "export" },
    { to: "/labor", key: "labor", need: "laborPayout" },
    { to: "/expenses", key: "expenses", need: "expenses" },
    { to: "/treasury", key: "treasury", need: "treasury" },
    { to: "/ledgers", key: "ledgers", need: "ledgers" },
    { to: "/reports", key: "reports", need: "reports" },
    { to: "/staff", key: "staff", need: "users" },
    { to: "/settings", key: "settings", need: "settings" },
  ];
  return items
    .filter((i) => {
      const need = Array.isArray(i.need) ? i.need : [i.need];
      return need.some((p) => can(role, p));
    })
    .map(({ to, key }) => ({ to, key }));
}
