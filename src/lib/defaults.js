export const STORAGE_KEY = "fbcleanSettings";
export const TEMP_STORAGE_KEY = "fbcleanTempState";

export const FACEBOOK_URL_PATTERNS = [
  "https://www.facebook.com/*",
  "https://web.facebook.com/*",
  "https://m.facebook.com/*"
];

export const PROVIDER_PRESETS = {
  ollama: {
    id: "ollama",
    label: "Ollama (Local)",
    apiFormat: "openai",
    baseUrl: "http://localhost:11434/v1",
    model: "openbmb/minicpm5-2b",
    requiresApiKey: false,
    concurrency: 2,
    disableThinking: true
  },
  gemini: {
    id: "gemini",
    label: "Gemini",
    apiFormat: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-2.5-flash-lite",
    requiresApiKey: true,
    concurrency: 4,
    disableThinking: true
  },
  claude: {
    id: "claude",
    label: "Claude",
    apiFormat: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-haiku-4-5",
    requiresApiKey: true,
    concurrency: 4,
    disableThinking: false
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    apiFormat: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    requiresApiKey: true,
    concurrency: 4,
    disableThinking: false
  }
};

export const DEFAULT_SETTINGS = {
  enabled: true,
  hidePeopleYouMayKnow: true,
  alwaysAllow: ["VEVOR"],
  keepFeedback: [],
  apiFormat: "openai",
  baseUrl: "http://localhost:11434/v1",
  model: "openbmb/minicpm5-2b",
  apiKey: "",
  filterPrompt:
    "Hide political ragebait, clickbait, celebrity gossip, AI-generated engagement slop, crypto promos, and ads/sponsored posts. Keep posts from friends, family, hobbies, science, and technology.",
  concurrency: 2,
  timeoutMs: 25000,
  disableThinking: true
};

function clampInt(value, min, max, fallback) {
  const num = Number.parseInt(value, 10);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, num));
}

function stripTrailingSlashes(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

/**
 * Normalizes an allowlist from an array or comma/newline-separated string.
 */
export function normalizeAllowlist(raw) {
  const rawItems = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[,;\n]+/)
      : [];

  const result = [];
  const seen = new Set();

  for (const entry of rawItems) {
    const cleaned = String(entry || "").replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= 200) break;
  }

  return result;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cleanStr(value, maxLen) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * Normalizes user unhide feedback items used to teach the AI what to keep.
 */
export function normalizeKeepFeedback(raw) {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result = [];
  const seen = new Set();

  for (let idx = 0; idx < raw.length; idx += 1) {
    const item = raw[idx];
    if (!item || typeof item !== "object") continue;
    const author = cleanStr(item.author, 120);
    const excerpt = cleanStr(item.excerpt, 220);
    const aiReason = cleanStr(item.aiReason, 120);
    const userNote = cleanStr(item.userNote, 240);

    if (!author && !excerpt && !userNote) continue;

    const dedupKey = `${author}::${excerpt}::${userNote}`.toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    result.push({
      id: cleanStr(item.id, 80) || `fb-${idx}`,
      author,
      excerpt,
      aiReason,
      userNote
    });

    if (result.length >= 30) break;
  }

  return result;
}

/**
 * Returns the first allowlist entry matching a post's author, context, text, links, or mediaAlt.
 */
export function findAlwaysAllowMatch(post, allowlist) {
  if (!post || typeof post !== "object") {
    return null;
  }
  const entries = normalizeAllowlist(allowlist);
  if (entries.length === 0) {
    return null;
  }

  const haystack = [
    post.author,
    post.context,
    post.text,
    ...(Array.isArray(post.links) ? post.links : []),
    ...(Array.isArray(post.mediaAlt) ? post.mediaAlt : [])
  ]
    .filter(Boolean)
    .join(" ");

  if (!haystack) {
    return null;
  }

  for (const entry of entries) {
    if (entry.length < 2) continue;
    const escaped = escapeRegExp(entry);
    const re = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:[^\\p{L}\\p{N}]|$)`, "iu");
    if (re.test(haystack)) {
      return entry;
    }
  }

  return null;
}

/**
 * Normalizes partial or stored user settings against defaults and bounds.
 */
export function normalizeSettings(raw = {}) {
  const source = raw && typeof raw === "object" ? raw : {};
  const apiFormat = source.apiFormat === "anthropic" ? "anthropic" : "openai";

  const baseUrl =
    typeof source.baseUrl === "string" && source.baseUrl.trim()
      ? stripTrailingSlashes(source.baseUrl)
      : DEFAULT_SETTINGS.baseUrl;

  const model =
    typeof source.model === "string" && source.model.trim()
      ? source.model.trim()
      : DEFAULT_SETTINGS.model;

  const apiKey = typeof source.apiKey === "string" ? source.apiKey.trim() : "";

  const filterPrompt =
    typeof source.filterPrompt === "string"
      ? source.filterPrompt.trim()
      : DEFAULT_SETTINGS.filterPrompt;

  return {
    enabled:
      typeof source.enabled === "boolean"
        ? source.enabled
        : DEFAULT_SETTINGS.enabled,
    hidePeopleYouMayKnow:
      typeof source.hidePeopleYouMayKnow === "boolean"
        ? source.hidePeopleYouMayKnow
        : DEFAULT_SETTINGS.hidePeopleYouMayKnow,
    alwaysAllow:
      Array.isArray(source.alwaysAllow) || typeof source.alwaysAllow === "string"
        ? normalizeAllowlist(source.alwaysAllow)
        : [...DEFAULT_SETTINGS.alwaysAllow],
    keepFeedback: normalizeKeepFeedback(source.keepFeedback),
    apiFormat,
    baseUrl,
    model,
    apiKey,
    filterPrompt,
    concurrency: clampInt(source.concurrency, 1, 8, DEFAULT_SETTINGS.concurrency),
    timeoutMs: clampInt(source.timeoutMs, 3000, 120000, DEFAULT_SETTINGS.timeoutMs),
    disableThinking:
      typeof source.disableThinking === "boolean"
        ? source.disableThinking
        : DEFAULT_SETTINGS.disableThinking
  };
}

/**
 * Returns a WebExtension host-permission match pattern for an HTTP(S) base URL, or null.
 */
export function getOriginPattern(baseUrl) {
  try {
    const parsed = new URL(String(baseUrl || "").trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return `${parsed.protocol}//${parsed.hostname}/*`;
  } catch {
    return null;
  }
}

/**
 * Merges live DOM hidden items with session-level hidden history, preserving on-page items first
 * and keeping scrolled-off / virtualized items accessible.
 */
export function mergeHiddenItems(pageItems, recentHidden) {
  const ordered = [];
  const byFingerprint = new Map();

  if (Array.isArray(pageItems)) {
    for (const item of pageItems) {
      if (!item || typeof item !== "object") continue;
      const merged = { ...item, onPage: true };
      ordered.push(merged);
      if (merged.fingerprint && !byFingerprint.has(merged.fingerprint)) {
        byFingerprint.set(merged.fingerprint, merged);
      }
    }
  }

  if (Array.isArray(recentHidden)) {
    for (const item of recentHidden) {
      if (!item || typeof item !== "object") continue;
      const fp = item.fingerprint;
      const existing = fp ? byFingerprint.get(fp) : null;
      if (existing) {
        if (!existing.text && item.text) existing.text = item.text;
        if (!existing.snippet && item.snippet) existing.snippet = item.snippet;
        if (!existing.context && item.context) existing.context = item.context;
        if ((!Array.isArray(existing.links) || existing.links.length === 0) && Array.isArray(item.links) && item.links.length > 0) {
          existing.links = [...item.links];
        }
        if ((!Array.isArray(existing.mediaAlt) || existing.mediaAlt.length === 0) && Array.isArray(item.mediaAlt) && item.mediaAlt.length > 0) {
          existing.mediaAlt = [...item.mediaAlt];
        }
        if (!existing.reason && item.reason) existing.reason = item.reason;
      } else {
        const entry = { ...item, onPage: false, revealed: false };
        ordered.push(entry);
        if (fp) {
          byFingerprint.set(fp, entry);
        }
      }
    }
  }

  return ordered;
}

function clampNonNegInt(value) {
  const num = Number.parseInt(value, 10);
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }
  return num;
}

function sanitizeStringArray(raw, maxItems, maxItemLen) {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const val of raw) {
    const str = String(val || "").trim().slice(0, maxItemLen);
    if (!str || seen.has(str)) continue;
    seen.add(str);
    out.push(str);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Normalizes temporary session state restored from browser.storage.session.
 */
export function normalizeTempState(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }

  const rawStats = raw.stats && typeof raw.stats === "object" ? raw.stats : {};
  const stats = {
    scanned: clampNonNegInt(rawStats.scanned),
    hidden: clampNonNegInt(rawStats.hidden),
    allowed: clampNonNegInt(rawStats.allowed),
    errors: clampNonNegInt(rawStats.errors),
    lastError:
      typeof rawStats.lastError === "string" && rawStats.lastError.trim()
        ? rawStats.lastError.trim().slice(0, 300)
        : null
  };

  const recentHidden = [];
  const seenFp = new Set();
  if (Array.isArray(raw.recentHidden)) {
    for (const item of raw.recentHidden) {
      if (!item || typeof item !== "object") continue;
      const fingerprint = String(item.fingerprint || "").trim().slice(0, 64);
      if (!fingerprint || seenFp.has(fingerprint)) continue;
      seenFp.add(fingerprint);

      const ruleType = item.ruleType === "pymk" ? "pymk" : "ai";
      recentHidden.push({
        fingerprint,
        author:
          cleanStr(item.author, 120) ||
          (ruleType === "pymk" ? "People you may know" : "Hidden post"),
        context: cleanStr(item.context, 200),
        snippet: cleanStr(item.snippet, 200),
        text: String(item.text || "").trim().slice(0, 4000),
        links: sanitizeStringArray(item.links, 3, 200),
        mediaAlt: sanitizeStringArray(item.mediaAlt, 3, 240),
        reason: cleanStr(item.reason, 160),
        ruleType
      });
      if (recentHidden.length >= 200) break;
    }
  }

  return {
    stats,
    peekMode: Boolean(raw.peekMode),
    recentHidden,
    localHiddenFingerprints: sanitizeStringArray(raw.localHiddenFingerprints, 500, 64),
    alwaysAllowedFingerprints: sanitizeStringArray(raw.alwaysAllowedFingerprints, 500, 64)
  };
}
