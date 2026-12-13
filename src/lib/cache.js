/**
 * Deterministic 32-bit FNV-1a hex hash for cache keys and settings fingerprints.
 */
export function hashString(input) {
  const str = String(input || "");
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Computes a key representing all settings that affect classification output.
 */
export function computeSettingsKey(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  const feedbackKey = (Array.isArray(s.keepFeedback) ? s.keepFeedback : [])
    .map((f) => `${f?.author || ""}|${f?.userNote || ""}|${f?.excerpt || ""}`)
    .join(";");
  return hashString(
    [
      s.apiFormat || "",
      s.baseUrl || "",
      s.model || "",
      String(Boolean(s.disableThinking)),
      s.filterPrompt || "",
      feedbackKey
    ].join("|")
  );
}

/**
 * Simple Map-backed LRU cache that preserves insertion/access recency.
 */
export class LRUCache {
  constructor(maxEntries = 1000) {
    this.maxEntries = Math.max(1, Number(maxEntries) || 1000);
    this.map = new Map();
  }

  get size() {
    return this.map.size;
  }

  get(key) {
    if (!this.map.has(key)) {
      return undefined;
    }
    const value = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key, value) {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, value);
    return this;
  }

  delete(key) {
    return this.map.delete(key);
  }

  clear() {
    this.map.clear();
  }
}
