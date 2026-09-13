export const APP_FOLDER: string;
export const APP_ID: string;
export const PRODUCT_NAME: string;
export const DESKTOP_PORT: number;
export function isDesktopMode(env?: NodeJS.ProcessEnv): boolean;
export function isPortableLock(dir: string, exists?: (p: string) => boolean): boolean;
export function exeDir(env?: NodeJS.ProcessEnv): string;
export function resolvePlantRoot(opts?: {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  home?: string;
  platform?: NodeJS.Platform;
  exists?: (p: string) => boolean;
  packaged?: boolean;
}): string;
export function plantPaths(opts?: Parameters<typeof resolvePlantRoot>[0]): {
  root: string;
  plant: string;
  files: string;
  backups: string;
  logs: string;
  lock: string;
  config: string;
};
