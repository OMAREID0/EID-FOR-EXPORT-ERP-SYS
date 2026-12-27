import { errorText, learnNames, useLang } from "@/components/language";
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
      learnNames([...b.woodTypes, ...b.grades, ...b.categories]);
      setBoot(b);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const lang = useLang();
  const role: Role = (boot?.staff.role as Role) ?? "Admin";

  const value = useMemo<Ctx>(
    () => ({
      boot,
      loading,
      error,
      lang,
      role,
      reload,
      tr: (k) => t(lang, k),
      allow: (p) => can(role, p),
    }),
    [boot, loading, error, lang, role, reload],
  );

  return <C.Provider value={value}>{children}</C.Provider>;
}

export function usePlant() {
  const v = useContext(C);
  if (!v) throw new Error("usePlant outside provider");
  return v;
}

export function useNav() {
  const { role, boot } = usePlant();
  // The page of the first day goes when the first month is closed.
  return navFor(role).filter((item) => item.to !== "/opening" || boot?.opening.open);
}
