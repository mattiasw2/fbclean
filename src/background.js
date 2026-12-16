import {
  DEFAULT_SETTINGS,
  FACEBOOK_URL_PATTERNS,
  STORAGE_KEY,
  TEMP_STORAGE_KEY,
  findAlwaysAllowMatch,
  normalizeAllowlist,
  normalizeKeepFeedback,
  normalizeSettings,
  normalizeTempState
} from "./lib/defaults.js";
import { LRUCache, computeSettingsKey } from "./lib/cache.js";
import { classifyWithProvider } from "./lib/provider.js";

const ext = globalThis.browser ?? globalThis.chrome;

const TEST_SAMPLE_POST = {
  author: "Viral Buzz Daily",
  context: "Suggested for you · Sponsored",
  text: "BREAKING: You won't believe this shocking political scandal celebrities are fighting over right now! Click here before it gets deleted!",
  links: ["viralbuzz.example.com/shocking-story"],
  mediaAlt: []
};

const cache = new LRUCache(1000);
const inFlight = new Map();
const pendingQueue = [];
const recentHidden = [];
const localHiddenFingerprints = new Set();
const alwaysAllowedFingerprints = new Set();

let activeRequests = 0;
let initialized = false;
let initPromise = null;
let peekMode = false;

let currentSettings = normalizeSettings(DEFAULT_SETTINGS);
let currentSettingsKey = computeSettingsKey(currentSettings);
let appliedSettingsKey = currentSettingsKey;
let appliedHidePymk = currentSettings.hidePeopleYouMayKnow;
let appliedAllowKey = currentSettings.alwaysAllow.join("|");
let stats = createEmptyStats();

function buildSnippet(post) {
  const raw = String(
    post?.text || post?.context || post?.links?.[0] || post?.mediaAlt?.[0] || ""
  )
    .replace(/\s+/g, " ")
    .trim();
  if (raw.length <= 140) {
    return raw;
  }
  return `${raw.slice(0, 137).trimEnd()}...`;
}

function recordHiddenItem({
  fingerprint,
  author,
  context,
  snippet,
  text,
  links,
  mediaAlt,
  reason,
  ruleType
}) {
  if (!fingerprint) return;
  const existingIdx = recentHidden.findIndex((item) => item.fingerprint === fingerprint);
  if (existingIdx !== -1) {
    recentHidden.splice(existingIdx, 1);
  }
  recentHidden.unshift({
    fingerprint,
    author: author || (ruleType === "pymk" ? "People you may know" : "Hidden post"),
    context: context || "",
    snippet: snippet || "",
    text: String(text || "").trim().slice(0, 4000),
    links: Array.isArray(links) ? links.slice(0, 3) : [],
    mediaAlt: Array.isArray(mediaAlt) ? mediaAlt.slice(0, 3) : [],
    reason: reason || "",
    ruleType: ruleType || "ai"
  });
  if (recentHidden.length > 200) {
    recentHidden.length = 200;
  }
}

function createEmptyStats() {
  return {
    scanned: 0,
    hidden: 0,
    allowed: 0,
    errors: 0,
    lastError: null
  };
}

async function updateBadge() {
  if (!ext?.action?.setBadgeText) {
    return;
  }
  try {
    if (!currentSettings.enabled) {
      await ext.action.setBadgeText({ text: "OFF" });
      await ext.action.setBadgeBackgroundColor({ color: "#64748b" });
      return;
    }
    const text = stats.hidden > 0 ? String(stats.hidden > 999 ? "999+" : stats.hidden) : "";
    await ext.action.setBadgeText({ text });
    if (text) {
      await ext.action.setBadgeBackgroundColor({ color: "#4f46e5" });
    }
  } catch {
    // Ignore badge errors in headless/test contexts.
  }
}

function getTempStorage() {
  return ext?.storage?.session ?? null;
}

async function persistTempState() {
  const tempStorage = getTempStorage();
  if (!tempStorage?.set) {
    return;
  }
  const makePayload = (maxItems) => ({
    stats: { ...stats },
    peekMode,
    recentHidden: recentHidden.slice(0, maxItems),
    localHiddenFingerprints: Array.from(localHiddenFingerprints).slice(-500),
    alwaysAllowedFingerprints: Array.from(alwaysAllowedFingerprints).slice(-500)
  });

  try {
    await tempStorage.set({ [TEMP_STORAGE_KEY]: makePayload(200) });
  } catch {
    try {
      await tempStorage.set({ [TEMP_STORAGE_KEY]: makePayload(50) });
    } catch {
      // Ignore temp storage quota/context errors so filtering never breaks.
    }
  }
}

async function ensureInitialized() {
  if (initialized) {
    return;
  }
  if (!initPromise) {
    initPromise = (async () => {
      try {
        const stored = await ext.storage.local.get(STORAGE_KEY);
        currentSettings = normalizeSettings(stored?.[STORAGE_KEY]);
      } catch {
        currentSettings = normalizeSettings(DEFAULT_SETTINGS);
      }
      currentSettingsKey = computeSettingsKey(currentSettings);
      appliedSettingsKey = currentSettingsKey;
      appliedHidePymk = currentSettings.hidePeopleYouMayKnow;
      appliedAllowKey = currentSettings.alwaysAllow.join("|");

      const tempStorage = getTempStorage();
      if (tempStorage?.get) {
        try {
          const tempRaw = await tempStorage.get(TEMP_STORAGE_KEY);
          const restored = normalizeTempState(tempRaw?.[TEMP_STORAGE_KEY]);
          if (restored) {
            stats = restored.stats;
            peekMode = restored.peekMode;
            recentHidden.splice(0, recentHidden.length, ...restored.recentHidden);
            localHiddenFingerprints.clear();
            for (const fp of restored.localHiddenFingerprints) {
              localHiddenFingerprints.add(fp);
            }
            alwaysAllowedFingerprints.clear();
            for (const fp of restored.alwaysAllowedFingerprints) {
              alwaysAllowedFingerprints.add(fp);
            }
          }
        } catch {
          // Ignore temp storage read errors.
        }
      }

      initialized = true;
      await updateBadge();
    })();
  }
  await initPromise;
}

async function broadcastToFacebookTabs(payload) {
  if (!ext?.tabs?.query) {
    return;
  }
  try {
    const tabs = await ext.tabs.query({ url: FACEBOOK_URL_PATTERNS });
    await Promise.all(
      tabs.map((tab) => {
        if (typeof tab.id !== "number") return Promise.resolve();
        return ext.tabs.sendMessage(tab.id, payload).catch(() => {});
      })
    );
  } catch {
    // Ignore tab query errors when no matching tabs exist.
  }
}

function drainQueue() {
  while (activeRequests < currentSettings.concurrency && pendingQueue.length > 0) {
    const task = pendingQueue.shift();
    activeRequests += 1;
    task()
      .catch(() => {})
      .finally(() => {
        activeRequests -= 1;
        drainQueue();
      });
  }
}

function enqueueClassification(fn) {
  return new Promise((resolve, reject) => {
    pendingQueue.push(async () => {
      try {
        resolve(await fn());
      } catch (err) {
        reject(err);
      }
    });
    drainQueue();
  });
}

async function handleClassifyPost(message) {
  if (!currentSettings.enabled) {
    return { hide: false, reason: "Filtering disabled" };
  }
  if (!currentSettings.filterPrompt) {
    return { hide: false, reason: "No filter rules configured" };
  }

  const fingerprint = String(message.fingerprint || "");
  if (!fingerprint) {
    return { hide: false, reason: "Missing post fingerprint" };
  }

  const allowMatch = findAlwaysAllowMatch(message.post, currentSettings.alwaysAllow);
  if (allowMatch) {
    if (!alwaysAllowedFingerprints.has(fingerprint)) {
      alwaysAllowedFingerprints.add(fingerprint);
      stats.scanned += 1;
      stats.allowed += 1;
      await updateBadge();
      await persistTempState();
    }
    return { hide: false, reason: `Always allowed: ${allowMatch}` };
  }

  const cacheKey = `${currentSettingsKey}:${fingerprint}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    if (cached.hide === true && !recentHidden.some((item) => item.fingerprint === fingerprint)) {
      recordHiddenItem({
        fingerprint,
        author: message.post?.author,
        context: message.post?.context,
        snippet: buildSnippet(message.post),
        text: message.post?.text,
        links: message.post?.links,
        mediaAlt: message.post?.mediaAlt,
        reason: cached.reason,
        ruleType: "ai"
      });
      await persistTempState();
    }
    return cached;
  }

  if (inFlight.has(cacheKey)) {
    return inFlight.get(cacheKey);
  }

  const settingsSnapshot = { ...currentSettings };
  const settingsKeySnapshot = currentSettingsKey;

  const jobPromise = enqueueClassification(async () => {
    try {
      const result = await classifyWithProvider(message.post, settingsSnapshot);
      const verdict = {
        hide: Boolean(result.hide),
        reason: result.reason || ""
      };
      if (!result.parseError && settingsKeySnapshot === currentSettingsKey) {
        cache.set(cacheKey, verdict);
      }
      stats.scanned += 1;
      if (verdict.hide) {
        stats.hidden += 1;
        recordHiddenItem({
          fingerprint,
          author: message.post?.author,
          context: message.post?.context,
          snippet: buildSnippet(message.post),
          text: message.post?.text,
          links: message.post?.links,
          mediaAlt: message.post?.mediaAlt,
          reason: verdict.reason,
          ruleType: "ai"
        });
      } else {
        stats.allowed += 1;
      }
      stats.lastError = null;
      await updateBadge();
      await persistTempState();
      return verdict;
    } catch (err) {
      const errorMsg = err?.message || String(err);
      stats.scanned += 1;
      stats.errors += 1;
      stats.lastError = errorMsg;
      await updateBadge();
      await persistTempState();
      // Fail open so posts are never erroneously hidden when a provider errors out.
      return {
        hide: false,
        error: errorMsg
      };
    } finally {
      inFlight.delete(cacheKey);
    }
  });

  inFlight.set(cacheKey, jobPromise);
  return jobPromise;
}

async function handleRecordLocalHide(message) {
  if (!currentSettings.enabled || !currentSettings.hidePeopleYouMayKnow) {
    return { ok: false };
  }
  const fingerprint = String(message.fingerprint || "");
  if (!fingerprint) {
    return { ok: false };
  }

  if (!localHiddenFingerprints.has(fingerprint)) {
    localHiddenFingerprints.add(fingerprint);
    stats.scanned += 1;
    stats.hidden += 1;
    await updateBadge();
  }

  recordHiddenItem({
    fingerprint,
    author: message.post?.author,
    context: message.post?.context,
    snippet: buildSnippet(message.post),
    text: message.post?.text,
    links: message.post?.links,
    mediaAlt: message.post?.mediaAlt,
    reason: message.reason || "People you may know",
    ruleType: message.ruleType || "pymk"
  });
  await persistTempState();

  return {
    ok: true,
    stats: { ...stats }
  };
}

async function handleGetHiddenLog() {
  let targetTab = null;
  let pageItems = null;

  if (ext?.tabs?.query) {
    try {
      const tabs = await ext.tabs.query({ url: FACEBOOK_URL_PATTERNS });
      targetTab = tabs.find((t) => t.active) || tabs[0] || null;
      if (targetTab && typeof targetTab.id === "number") {
        const resp = await ext.tabs
          .sendMessage(targetTab.id, { type: "GET_HIDDEN_POSTS" })
          .catch(() => null);
        if (Array.isArray(resp?.items)) {
          pageItems = resp.items;
        }
      }
    } catch {
      // Ignore tab query errors when no matching tabs exist.
    }
  }

  return {
    ok: true,
    peekMode,
    stats: { ...stats },
    activeTabId: typeof targetTab?.id === "number" ? targetTab.id : null,
    pageItems,
    recentHidden: [...recentHidden]
  };
}

async function handleSetPeekMode(message) {
  peekMode = Boolean(message.peek);
  await persistTempState();
  await broadcastToFacebookTabs({
    type: "SET_PEEK_MODE",
    peek: peekMode
  });
  return {
    ok: true,
    peekMode
  };
}

async function handlePostVisibility(message) {
  const payload = {
    type: message.type,
    fingerprint: message.fingerprint,
    scroll: message.scroll
  };
  if (typeof message.tabId === "number" && ext?.tabs?.sendMessage) {
    await ext.tabs.sendMessage(message.tabId, payload).catch(() => {});
  } else {
    await broadcastToFacebookTabs(payload);
  }
  return { ok: true };
}

async function revealFingerprintsOnTabs(tabId, fingerprints) {
  for (const fp of fingerprints) {
    if (!fp) continue;
    const payload = {
      type: "REVEAL_POST",
      fingerprint: fp,
      scroll: false
    };
    if (typeof tabId === "number" && ext?.tabs?.sendMessage) {
      await ext.tabs.sendMessage(tabId, payload).catch(() => {});
    } else {
      await broadcastToFacebookTabs(payload);
    }
  }
}

async function handleUnhideWithFeedback(message) {
  const fingerprint = String(message.fingerprint || "");
  const author = String(message.author || "").trim();
  const text = String(message.text || "").trim();
  const snippet = String(message.snippet || "").trim();
  const aiReason = String(message.aiReason || "").trim();
  const userNote = String(message.userNote || "").trim();
  const alsoAlwaysAllow = Boolean(message.alsoAlwaysAllow && author);

  const entryList = normalizeKeepFeedback([
    {
      id: `${fingerprint || "item"}-${Date.now()}`,
      author,
      excerpt: (text || snippet || "").slice(0, 220),
      aiReason,
      userNote
    }
  ]);

  const nextFeedback =
    entryList.length > 0
      ? normalizeKeepFeedback([entryList[0], ...currentSettings.keepFeedback])
      : currentSettings.keepFeedback;

  const nextAllow = alsoAlwaysAllow
    ? normalizeAllowlist([...currentSettings.alwaysAllow, author])
    : currentSettings.alwaysAllow;

  const hadUnappliedChanges = currentSettingsKey !== appliedSettingsKey;
  currentSettings = normalizeSettings({
    ...currentSettings,
    keepFeedback: nextFeedback,
    alwaysAllow: nextAllow
  });
  currentSettingsKey = computeSettingsKey(currentSettings);
  if (!hadUnappliedChanges) {
    appliedSettingsKey = currentSettingsKey;
  }
  appliedAllowKey = currentSettings.alwaysAllow.join("|");
  await ext.storage.local.set({ [STORAGE_KEY]: currentSettings });

  const fingerprintsToReveal = new Set();
  if (fingerprint) {
    fingerprintsToReveal.add(fingerprint);
  }

  let removedCount = 0;
  for (let i = recentHidden.length - 1; i >= 0; i -= 1) {
    const item = recentHidden[i];
    const isTarget = fingerprint && item.fingerprint === fingerprint;
    const matchedAllow =
      alsoAlwaysAllow &&
      item.ruleType !== "pymk" &&
      findAlwaysAllowMatch(
        {
          author: item.author,
          context: item.context,
          text: item.text || item.snippet,
          links: item.links,
          mediaAlt: item.mediaAlt
        },
        nextAllow
      );

    if (isTarget || matchedAllow) {
      if (item.fingerprint) {
        fingerprintsToReveal.add(item.fingerprint);
      }
      recentHidden.splice(i, 1);
      removedCount += 1;
    }
  }

  if (removedCount > 0 || fingerprint) {
    stats.hidden = Math.max(0, stats.hidden - Math.max(1, removedCount));
    stats.allowed += 1;
    await updateBadge();
  }

  await revealFingerprintsOnTabs(message.tabId, Array.from(fingerprintsToReveal));
  await persistTempState();

  return {
    ok: true,
    settings: currentSettings,
    stats: { ...stats }
  };
}

async function handleRemoveKeepFeedback(message) {
  const targetId = String(message.id || "");
  const nextFeedback = currentSettings.keepFeedback.filter((item) => item.id !== targetId);
  const hadUnappliedChanges = currentSettingsKey !== appliedSettingsKey;
  currentSettings = normalizeSettings({
    ...currentSettings,
    keepFeedback: nextFeedback
  });
  currentSettingsKey = computeSettingsKey(currentSettings);
  if (!hadUnappliedChanges) {
    appliedSettingsKey = currentSettingsKey;
  }
  await ext.storage.local.set({ [STORAGE_KEY]: currentSettings });
  return {
    ok: true,
    settings: currentSettings
  };
}

async function handleSaveSettings(message) {
  const applyNow = message.applyNow !== false;
  const nextSettings = normalizeSettings(message.settings);
  const nextKey = computeSettingsKey(nextSettings);

  currentSettings = nextSettings;
  currentSettingsKey = nextKey;

  await ext.storage.local.set({ [STORAGE_KEY]: currentSettings });

  if (!applyNow) {
    return {
      ok: true,
      settings: currentSettings,
      stats: { ...stats },
      applied: false
    };
  }

  const prevHidePymk = appliedHidePymk;
  const prevAllowKey = appliedAllowKey;
  const classificationChanged = nextKey !== appliedSettingsKey;

  stats.lastError = null;
  if (!nextSettings.enabled) {
    peekMode = false;
  }

  if (classificationChanged) {
    cache.clear();
    localHiddenFingerprints.clear();
    alwaysAllowedFingerprints.clear();
    recentHidden.length = 0;
    stats = createEmptyStats();
  } else {
    if (prevHidePymk !== nextSettings.hidePeopleYouMayKnow) {
      localHiddenFingerprints.clear();
      if (!nextSettings.hidePeopleYouMayKnow) {
        let removed = 0;
        for (let i = recentHidden.length - 1; i >= 0; i -= 1) {
          if (recentHidden[i].ruleType === "pymk") {
            recentHidden.splice(i, 1);
            removed += 1;
          }
        }
        if (removed > 0) {
          stats.hidden = Math.max(0, stats.hidden - removed);
          stats.scanned = Math.max(0, stats.scanned - removed);
        }
      }
    }

    if (prevAllowKey !== nextSettings.alwaysAllow.join("|")) {
      alwaysAllowedFingerprints.clear();
      let removed = 0;
      for (let i = recentHidden.length - 1; i >= 0; i -= 1) {
        const item = recentHidden[i];
        if (
          item.ruleType !== "pymk" &&
          findAlwaysAllowMatch(
            { author: item.author, context: item.context, text: item.snippet },
            nextSettings.alwaysAllow
          )
        ) {
          recentHidden.splice(i, 1);
          removed += 1;
        }
      }
      if (removed > 0) {
        stats.hidden = Math.max(0, stats.hidden - removed);
      }
    }
  }

  appliedSettingsKey = nextKey;
  appliedHidePymk = nextSettings.hidePeopleYouMayKnow;
  appliedAllowKey = nextSettings.alwaysAllow.join("|");

  await updateBadge();
  await persistTempState();
  await broadcastToFacebookTabs({
    type: "SETTINGS_UPDATED",
    settings: currentSettings
  });

  return {
    ok: true,
    settings: currentSettings,
    stats: { ...stats },
    applied: true
  };
}

async function handleAddAlwaysAllow(message) {
  const entry = String(message.entry || "").replace(/\s+/g, " ").trim();
  if (!entry) {
    return { ok: false, error: "Empty allow entry" };
  }
  const nextAllow = normalizeAllowlist([...currentSettings.alwaysAllow, entry]);
  return handleSaveSettings({
    settings: {
      ...currentSettings,
      alwaysAllow: nextAllow
    }
  });
}

async function handleClearCache() {
  cache.clear();
  localHiddenFingerprints.clear();
  alwaysAllowedFingerprints.clear();
  recentHidden.length = 0;
  stats = createEmptyStats();
  appliedSettingsKey = currentSettingsKey;
  appliedHidePymk = currentSettings.hidePeopleYouMayKnow;
  appliedAllowKey = currentSettings.alwaysAllow.join("|");
  const tempStorage = getTempStorage();
  if (tempStorage?.remove) {
    try {
      await tempStorage.remove(TEMP_STORAGE_KEY);
    } catch {
      await persistTempState();
    }
  } else {
    await persistTempState();
  }
  await updateBadge();
  await broadcastToFacebookTabs({ type: "RESCAN" });
  return {
    ok: true,
    stats: { ...stats }
  };
}

async function handleTestConnection(message) {
  const candidate = normalizeSettings(message.settings ?? currentSettings);
  try {
    const result = await classifyWithProvider(TEST_SAMPLE_POST, candidate);
    return {
      ok: true,
      hide: result.hide,
      reason: result.reason,
      latencyMs: result.latencyMs,
      parseError: result.parseError
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || String(err)
    };
  }
}

if (ext?.runtime?.onMessage) {
  ext.runtime.onMessage.addListener((message) => {
    if (!message || typeof message !== "object") {
      return undefined;
    }

    return (async () => {
      await ensureInitialized();

      switch (message.type) {
        case "GET_STATE":
          return {
            settings: currentSettings,
            stats: { ...stats },
            peekMode
          };
        case "SAVE_SETTINGS":
          return handleSaveSettings(message);
        case "ADD_ALWAYS_ALLOW":
          return handleAddAlwaysAllow(message);
        case "CLEAR_CACHE":
          return handleClearCache();
        case "TEST_CONNECTION":
          return handleTestConnection(message);
        case "CLASSIFY_POST":
          return handleClassifyPost(message);
        case "RECORD_LOCAL_HIDE":
          return handleRecordLocalHide(message);
        case "GET_HIDDEN_LOG":
          return handleGetHiddenLog();
        case "SET_PEEK_MODE":
          return handleSetPeekMode(message);
        case "REVEAL_POST":
        case "REHIDE_POST":
          return handlePostVisibility(message);
        case "UNHIDE_WITH_FEEDBACK":
          return handleUnhideWithFeedback(message);
        case "REMOVE_KEEP_FEEDBACK":
          return handleRemoveKeepFeedback(message);
        default:
          return undefined;
      }
    })();
  });
}

if (ext?.runtime?.onInstalled) {
  ext.runtime.onInstalled.addListener(() => {
    ensureInitialized().catch(() => {});
  });
}

ensureInitialized().catch(() => {});
