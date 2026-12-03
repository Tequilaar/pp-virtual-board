/**
 * Browser storage for small per-viewer conveniences. Every access may throw (private mode, blocked site data,
 * quota): reads then return null and writes report false, so the page works without storage.
 */
export const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): boolean {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* nothing to do */
    }
  },
};
