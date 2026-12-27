/** What the window of the factory program offers to its pages (desktop/preload.cjs). */
type Desktop = {
  openDataFolder: () => void;
  openBackupsFolder: () => void;
  chooseFolder: () => Promise<string | null>;
  confirm: (question: string, yes: string, no: string) => boolean;
};

/** Null in a browser. */
export const desktop = (): Desktop | null =>
  typeof window === "undefined" ? null : ((window as { plantDesktop?: Desktop }).plantDesktop ?? null);
