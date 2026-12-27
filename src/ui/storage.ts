/**
 * Browser storage for small per-viewer conveniences. Every access may throw (private mode, blocked site data,
 * quota): reads then return null and writes report false, so the page works without storage.
 */
export const storage = {
  /** Distinguish an unavailable store from a missing key when deciding whether it is safe to write. */
  read(key: string): string | null | undefined {
    try {
      return localStorage.getItem(key);
    } catch {
      return undefined;
    }
  },
  get(key: string): string | null {
    return storage.read(key) ?? null;
  },
  set(key: string, value: string): boolean {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  },
  remove(key: string): boolean {
    try {
      localStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  },
};
