import { bootstrapPlant } from "@/lib/plant/api";
import type { Lang } from "@/lib/plant/i18n";
import { t, type DictKey } from "@/lib/plant/i18n";
import { can, navFor, type Permission } from "@/lib/plant/rbac";
import type { Role } from "@/lib/plant/types";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type PlantBoot = Awaited<ReturnType<typeof bootstrapPlant>>;

type Ctx = {
  boot: PlantBoot | null;
  loading: boolean;
  error: string | null;
  lang: Lang;
  role: Role;
  reload: () => Promise<void>;
  setLang: (l: Lang) => void;
  tr: (k: DictKey) => string;
  allow: (p: Permission) => boolean;
};

const C = createContext<Ctx | null>(null);

export function PlantState({ children }: { children: ReactNode }) {
  const [boot, setBoot] = useState<PlantBoot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const b = await bootstrapPlant();
      setBoot(b);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load plant");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const lang: Lang = "en";
  const role: Role = (boot?.staff.role as Role) ?? "Admin";

  const setLang = useCallback((_l: Lang) => {
    document.documentElement.lang = "en";
    document.documentElement.dir = "ltr";
  }, []);

  useEffect(() => {
    document.documentElement.lang = "en";
    document.documentElement.dir = "ltr";
  }, []);

  const value = useMemo<Ctx>(
    () => ({
      boot,
      loading,
      error,
      lang,
      role,
      reload,
      setLang,
      tr: (k) => t(lang, k),
      allow: (p) => can(role, p),
    }),
    [boot, loading, error, lang, role, reload, setLang],
  );

  return <C.Provider value={value}>{children}</C.Provider>;
}

export function usePlant() {
  const v = useContext(C);
  if (!v) throw new Error("usePlant outside provider");
  return v;
}

export function useNav() {
  const { role } = usePlant();
  return navFor(role);
}
