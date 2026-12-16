import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, STORAGE_KEY } from "../src/lib/defaults.js";

const localStore = new Map();
const sessionStore = new Map();
const tabMessages = [];
let messageListener = null;

globalThis.browser = {
  storage: {
    local: {
      async get(key) {
        return { [key]: localStore.get(key) };
      },
      async set(obj) {
        for (const [key, val] of Object.entries(obj)) {
          localStore.set(key, structuredClone(val));
        }
      }
    },
    session: {
      async get(key) {
        return { [key]: sessionStore.get(key) };
      },
      async set(obj) {
        for (const [key, val] of Object.entries(obj)) {
          sessionStore.set(key, structuredClone(val));
        }
      },
      async remove(key) {
        sessionStore.delete(key);
      }
    }
  },
  runtime: {
    onMessage: {
      addListener(fn) {
        messageListener = fn;
      }
    },
    onInstalled: {
      addListener() {}
    }
  },
  tabs: {
    async query() {
      return [{ id: 101, active: true }];
    },
    async sendMessage(tabId, payload) {
      tabMessages.push({ tabId, payload });
      return { ok: true };
    }
  },
  action: {
    async setBadgeText() {},
    async setBadgeBackgroundColor() {}
  }
};

await import("../src/background.js");

async function send(message) {
  assert.equal(typeof messageListener, "function");
  return messageListener(message);
}

test("draft auto-save (applyNow: false) persists filterPrompt and Save & Apply detects change", async () => {
  tabMessages.length = 0;

  // Record a hidden item so stats are non-zero before draft auto-save.
  const hideRes = await send({
    type: "RECORD_LOCAL_HIDE",
    fingerprint: "pymk-1",
    post: { author: "People you may know", text: "Friend suggestion" }
  });
  assert.equal(hideRes.ok, true);
  assert.equal(hideRes.stats.scanned, 1);
  assert.equal(hideRes.stats.hidden, 1);

  const updatedPrompt = `${DEFAULT_SETTINGS.filterPrompt} My hobbies are band sawmills, carpentry.`;
  const draftSettings = {
    ...DEFAULT_SETTINGS,
    filterPrompt: updatedPrompt
  };

  // 1. applyNow: false persists to storage.local and GET_STATE without resetting stats or broadcasting.
  const draftRes = await send({
    type: "SAVE_SETTINGS",
    settings: draftSettings,
    applyNow: false
  });
  assert.equal(draftRes.ok, true);
  assert.equal(draftRes.applied, false);
  assert.equal(draftRes.stats.scanned, 1);
  assert.equal(draftRes.stats.hidden, 1);
  assert.equal(localStore.get(STORAGE_KEY).filterPrompt, updatedPrompt);
  assert.equal(
    tabMessages.some((m) => m.payload?.type === "SETTINGS_UPDATED"),
    false
  );

  const stateAfterDraft = await send({ type: "GET_STATE" });
  assert.equal(stateAfterDraft.settings.filterPrompt, updatedPrompt);
  assert.equal(stateAfterDraft.stats.scanned, 1);

  // 2. Subsequent applyNow: true detects change since last apply, resets stats, and broadcasts.
  const applyRes = await send({
    type: "SAVE_SETTINGS",
    settings: draftSettings,
    applyNow: true
  });
  assert.equal(applyRes.ok, true);
  assert.equal(applyRes.applied, true);
  assert.equal(applyRes.stats.scanned, 0);
  assert.equal(applyRes.stats.hidden, 0);
  assert.equal(
    tabMessages.filter((m) => m.payload?.type === "SETTINGS_UPDATED").length,
    1
  );

  // 3. Follow-up applyNow: true with no changes does not wipe stats.
  await send({
    type: "RECORD_LOCAL_HIDE",
    fingerprint: "pymk-2",
    post: { author: "People you may know", text: "Friend suggestion 2" }
  });
  const noopApplyRes = await send({
    type: "SAVE_SETTINGS",
    settings: draftSettings,
    applyNow: true
  });
  assert.equal(noopApplyRes.ok, true);
  assert.equal(noopApplyRes.stats.scanned, 1);
  assert.equal(noopApplyRes.stats.hidden, 1);

  // 4. CLEAR_CACHE after an applyNow: false save keeps saved filterPrompt and updates applied state.
  const hobbyPrompt2 = `${updatedPrompt} Also motorcycles.`;
  await send({
    type: "SAVE_SETTINGS",
    settings: { ...draftSettings, filterPrompt: hobbyPrompt2 },
    applyNow: false
  });
  const clearRes = await send({ type: "CLEAR_CACHE" });
  assert.equal(clearRes.ok, true);
  assert.equal(clearRes.stats.scanned, 0);

  const stateAfterClear = await send({ type: "GET_STATE" });
  assert.equal(stateAfterClear.settings.filterPrompt, hobbyPrompt2);

  await send({
    type: "RECORD_LOCAL_HIDE",
    fingerprint: "pymk-3",
    post: { author: "People you may know", text: "Friend suggestion 3" }
  });
  const applyAfterClear = await send({
    type: "SAVE_SETTINGS",
    settings: { ...draftSettings, filterPrompt: hobbyPrompt2 },
    applyNow: true
  });
  assert.equal(applyAfterClear.stats.scanned, 1);
  assert.equal(applyAfterClear.stats.hidden, 1);
});
