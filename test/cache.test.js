import test from "node:test";
import assert from "node:assert/strict";
import { LRUCache, computeSettingsKey, hashString } from "../src/lib/cache.js";
import {
  findAlwaysAllowMatch,
  getOriginPattern,
  mergeHiddenItems,
  normalizeSettings,
  normalizeTempState
} from "../src/lib/defaults.js";

test("hashString is deterministic across calls", () => {
  assert.equal(hashString("hello world"), hashString("hello world"));
  assert.notEqual(hashString("hello world"), hashString("hello world!"));
});

test("computeSettingsKey changes when relevant settings change", () => {
  const base = {
    apiFormat: "openai",
    baseUrl: "http://localhost:11434/v1",
    model: "openbmb/minicpm5-2b",
    disableThinking: true,
    filterPrompt: "Hide ads"
  };

  assert.equal(computeSettingsKey(base), computeSettingsKey({ ...base }));
  assert.notEqual(
    computeSettingsKey(base),
    computeSettingsKey({ ...base, filterPrompt: "Hide politics" })
  );
  assert.notEqual(
    computeSettingsKey(base),
    computeSettingsKey({ ...base, disableThinking: false })
  );
});

test("LRUCache evicts least recently used entry and refreshes on get", () => {
  const cache = new LRUCache(2);
  cache.set("a", 1);
  cache.set("b", 2);
  // Access "a" so "b" becomes least recently used.
  assert.equal(cache.get("a"), 1);
  cache.set("c", 3);

  assert.equal(cache.size, 2);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), 1);
  assert.equal(cache.get("c"), 3);

  cache.clear();
  assert.equal(cache.size, 0);
});

test("normalizeSettings defaults hidePeopleYouMayKnow to true and preserves explicit false", () => {
  assert.equal(normalizeSettings({}).hidePeopleYouMayKnow, true);
  assert.equal(normalizeSettings({ hidePeopleYouMayKnow: false }).hidePeopleYouMayKnow, false);
});

test("normalizeSettings defaults alwaysAllow to VEVOR and normalizes comma-separated input", () => {
  assert.deepEqual(normalizeSettings({}).alwaysAllow, ["VEVOR"]);
  assert.deepEqual(normalizeSettings({ alwaysAllow: "VEVOR, Prusa, vevor, " }).alwaysAllow, [
    "VEVOR",
    "Prusa"
  ]);
  assert.deepEqual(normalizeSettings({ alwaysAllow: "" }).alwaysAllow, []);
});

test("findAlwaysAllowMatch matches authors, domains, and text without partial-word false positives", () => {
  assert.equal(
    findAlwaysAllowMatch({ author: "VEVOR", context: "Sponsored", text: "Workshop lathe deal" }, [
      "VEVOR"
    ]),
    "VEVOR"
  );
  assert.equal(
    findAlwaysAllowMatch({ author: "VEVOR Europe", text: "Bench grinder" }, ["vevor"]),
    "vevor"
  );
  assert.equal(
    findAlwaysAllowMatch(
      { author: "Tool Deals", links: ["vevor.com/tools/welder"], text: "MIG welder" },
      ["VEVOR"]
    ),
    "VEVOR"
  );
  assert.equal(
    findAlwaysAllowMatch({ author: "Catherine", text: "Baked a cake" }, ["CAT"]),
    null
  );
  assert.equal(
    findAlwaysAllowMatch({ author: "Crypto Bros", text: "Buy coin now" }, ["VEVOR"]),
    null
  );
});

test("normalizeSettings normalizes keepFeedback, drops empty items, and deduplicates", () => {
  const normalized = normalizeSettings({
    keepFeedback: [
      { author: "Upsala-Lenna Jernväg", excerpt: "Steam train schedule", userNote: "Local heritage railway" },
      { author: "Upsala-Lenna Jernväg", excerpt: "Steam train schedule", userNote: "Local heritage railway" },
      { author: "", excerpt: "", userNote: "" }
    ]
  });

  assert.equal(normalized.keepFeedback.length, 1);
  assert.equal(normalized.keepFeedback[0].author, "Upsala-Lenna Jernväg");
  assert.equal(normalized.keepFeedback[0].userNote, "Local heritage railway");
});

test("computeSettingsKey changes when keepFeedback changes", () => {
  const base = {
    apiFormat: "openai",
    baseUrl: "http://localhost:11434/v1",
    model: "openbmb/minicpm5-2b",
    disableThinking: true,
    filterPrompt: "Hide ads",
    keepFeedback: []
  };
  const updated = {
    ...base,
    keepFeedback: [
      { author: "Upsala-Lenna Jernväg", excerpt: "Steam train", userNote: "Keep local railways" }
    ]
  };
  assert.notEqual(computeSettingsKey(base), computeSettingsKey(updated));
});

test("mergeHiddenItems combines live pageItems with scrolled-off recentHidden and backfills details", () => {
  const pageItems = [
    { fingerprint: "fp1", author: "Page One", snippet: "Short", revealed: true },
    { fingerprint: "fp2", author: "Page Two", text: "Mounted post", revealed: false }
  ];
  const recentHidden = [
    { fingerprint: "fp1", author: "Page One", text: "Full text from session", links: ["example.com"] },
    { fingerprint: "fp3", author: "Scrolled Off", text: "Unmounted by Facebook", reason: "Sponsored" }
  ];

  const merged = mergeHiddenItems(pageItems, recentHidden);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].fingerprint, "fp1");
  assert.equal(merged[0].onPage, true);
  assert.equal(merged[0].revealed, true);
  assert.equal(merged[0].text, "Full text from session");
  assert.deepEqual(merged[0].links, ["example.com"]);

  assert.equal(merged[1].fingerprint, "fp2");
  assert.equal(merged[1].onPage, true);

  assert.equal(merged[2].fingerprint, "fp3");
  assert.equal(merged[2].onPage, false);
  assert.equal(merged[2].revealed, false);

  const sessionOnly = mergeHiddenItems(null, recentHidden);
  assert.equal(sessionOnly.length, 2);
  assert.equal(sessionOnly[0].onPage, false);
});

test("normalizeTempState restores valid stats, hidden items, and fingerprint sets safely", () => {
  assert.equal(normalizeTempState(null), null);
  assert.equal(normalizeTempState([]), null);

  const longText = "A".repeat(5000);
  const restored = normalizeTempState({
    stats: { scanned: 14, hidden: 5, allowed: 9, errors: -2, lastError: "Timeout" },
    peekMode: 1,
    recentHidden: [
      {
        fingerprint: "fp1",
        author: "Some Brand",
        context: "Sponsored",
        snippet: "Buy now",
        text: longText,
        links: ["example.com", "example.com", "two.com", "three.com", "four.com"],
        mediaAlt: ["Photo 1"],
        reason: "Ad",
        ruleType: "ai"
      },
      { fingerprint: "fp1", author: "Duplicate" },
      { fingerprint: "" }
    ],
    localHiddenFingerprints: ["l1", "l1", "l2"],
    alwaysAllowedFingerprints: ["a1"]
  });

  assert.deepEqual(restored.stats, {
    scanned: 14,
    hidden: 5,
    allowed: 9,
    errors: 0,
    lastError: "Timeout"
  });
  assert.equal(restored.peekMode, true);
  assert.equal(restored.recentHidden.length, 1);
  assert.equal(restored.recentHidden[0].text.length, 4000);
  assert.deepEqual(restored.recentHidden[0].links, ["example.com", "two.com", "three.com"]);
  assert.deepEqual(restored.localHiddenFingerprints, ["l1", "l2"]);
  assert.deepEqual(restored.alwaysAllowedFingerprints, ["a1"]);
});

test("getOriginPattern strips port numbers and rejects non-HTTP(S) URLs", () => {
  assert.equal(getOriginPattern("http://localhost:11434/v1"), "http://localhost/*");
  assert.equal(getOriginPattern("http://127.0.0.1:8080/v1"), "http://127.0.0.1/*");
  assert.equal(getOriginPattern("https://api.anthropic.com/v1"), "https://api.anthropic.com/*");
  assert.equal(getOriginPattern("not-a-url"), null);
  assert.equal(getOriginPattern("ftp://example.com/file"), null);
});
