/** Descriptive only. A CLI using the wiring codec outside Vite has no browser build to identify. */
export interface BuildInfo {
  appVersion: string;
  commit: string | null;
  dirty: boolean;
  buildDate: string;
}

declare const __BOARD_BUILD__: BuildInfo;
export const buildInfo = typeof __BOARD_BUILD__ === 'undefined' ? undefined : __BOARD_BUILD__;
