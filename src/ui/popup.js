import {
  PROVIDER_PRESETS,
  getOriginPattern,
  mergeHiddenItems,
  normalizeSettings
} from "../lib/defaults.js";

const ext = globalThis.browser ?? globalThis.chrome;

const els = {
  enabledToggle: document.getElementById("enabledToggle"),
  expandBtn: document.getElementById("expandBtn"),
  statScanned: document.getElementById("statScanned"),
  statHidden: document.getElementById("statHidden"),
  statAllowed: document.getElementById("statAllowed"),
  hiddenCardBtn: document.getElementById("hiddenCardBtn"),
  hiddenPanel: document.getElementById("hiddenPanel"),
  hiddenPanelTitle: document.getElementById("hiddenPanelTitle"),
  peekBtn: document.getElementById("peekBtn"),
  refreshHiddenBtn: document.getElementById("refreshHiddenBtn"),
  hiddenList: document.getElementById("hiddenList"),
  lastErrorBanner: document.getElementById("lastErrorBanner"),
  settingsForm: document.getElementById("settingsForm"),
  filterPrompt: document.getElementById("filterPrompt"),
  alwaysAllow: document.getElementById("alwaysAllow"),
  feedbackDetails: document.getElementById("feedbackDetails"),
  feedbackSummary: document.getElementById("feedbackSummary"),
  feedbackList: document.getElementById("feedbackList"),
  hidePeopleYouMayKnow: document.getElementById("hidePeopleYouMayKnow"),
  presetButtons: Array.from(document.querySelectorAll(".preset-btn")),
  apiFormat: document.getElementById("apiFormat"),
  concurrency: document.getElementById("concurrency"),
  baseUrl: document.getElementById("baseUrl"),
  model: document.getElementById("model"),
  apiKey: document.getElementById("apiKey"),
  toggleKeyBtn: document.getElementById("toggleKeyBtn"),
  disableThinkingRow: document.getElementById("disableThinkingRow"),
  disableThinking: document.getElementById("disableThinking"),
  saveBtn: document.getElementById("saveBtn"),
  testBtn: document.getElementById("testBtn"),
  clearBtn: document.getElementById("clearBtn"),
  statusBox: document.getElementById("statusBox")
};

let currentKeepFeedback = [];
let formInitialized = false;
let hasUnsavedDraft = false;
let autoSaveTimer = null;
const knownMissingPermissionOrigins = new Set();

function renderStats(stats = {}) {
  els.statScanned.textContent = String(stats.scanned ?? 0);
  els.statHidden.textContent = String(stats.hidden ?? 0);
  els.statAllowed.textContent = String(stats.allowed ?? 0);

  if (stats.lastError) {
    els.lastErrorBanner.textContent = `Last error: ${stats.lastError}`;
    els.lastErrorBanner.classList.remove("hidden");
  } else {
    els.lastErrorBanner.textContent = "";
    els.lastErrorBanner.classList.add("hidden");
  }
}

function updateThinkingVisibility() {
  const show = els.apiFormat.value === "openai";
  els.disableThinkingRow.classList.toggle("hidden", !show);
}

function highlightActivePreset() {
  const currentUrl = els.baseUrl.value.trim().replace(/\/+$/, "");
  const currentFormat = els.apiFormat.value;
  for (const btn of els.presetButtons) {
    const preset = PROVIDER_PRESETS[btn.dataset.preset];
    const match =
      preset &&
      preset.baseUrl === currentUrl &&
      preset.apiFormat === currentFormat;
    btn.classList.toggle("active", Boolean(match));
  }
}

function updatePeekButton(isPeek) {
  const active = Boolean(isPeek);
  els.peekBtn.classList.toggle("active", active);
  els.peekBtn.setAttribute("aria-pressed", String(active));
  els.peekBtn.textContent = active ? "Peek: ON" : "Peek on page";
}

function renderFeedbackList(list) {
  const items = Array.isArray(list) ? list : [];
  currentKeepFeedback = items;
  els.feedbackSummary.textContent = `AI unhide feedback (${items.length})`;
  els.feedbackList.textContent = "";
  els.feedbackDetails.classList.toggle("hidden", items.length === 0);

  for (const entry of items) {
    const row = document.createElement("div");
    row.className = "feedback-entry";

    const textCol = document.createElement("div");
    textCol.className = "feedback-entry-text";
    const labelParts = [];
    if (entry.author) labelParts.push(entry.author);
    if (entry.userNote) labelParts.push(`"${entry.userNote}"`);
    else if (entry.excerpt) labelParts.push(entry.excerpt);
    textCol.textContent = labelParts.join(" — ");

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "feedback-remove-btn";
    removeBtn.textContent = "×";
    removeBtn.title = "Remove this feedback example";
    removeBtn.addEventListener("click", async () => {
      removeBtn.disabled = true;
      try {
        const res = await ext.runtime.sendMessage({
          type: "REMOVE_KEEP_FEEDBACK",
          id: entry.id
        });
        if (res?.settings) {
          syncSecondarySettings(res.settings);
        }
        showStatus("ok", "Removed feedback example.");
      } catch (err) {
        showStatus("error", err?.message || String(err));
        removeBtn.disabled = false;
      }
    });

    row.appendChild(textCol);
    row.appendChild(removeBtn);
    els.feedbackList.appendChild(row);
  }
}

function buildFullTextBox(item) {
  const box = document.createElement("div");
  box.className = "hidden-full-text hidden";

  if (item.context) {
    const ctxEl = document.createElement("div");
    ctxEl.className = "hidden-full-meta";
    ctxEl.textContent = `Context: ${item.context}`;
    box.appendChild(ctxEl);
  }

  const bodyText = item.text || item.snippet;
  if (bodyText) {
    const bodyEl = document.createElement("div");
    bodyEl.textContent = bodyText;
    box.appendChild(bodyEl);
  }

  if (Array.isArray(item.links) && item.links.length > 0) {
    const linksEl = document.createElement("div");
    linksEl.className = "hidden-full-meta";
    linksEl.textContent = `Links: ${item.links.join(" | ")}`;
    box.appendChild(linksEl);
  }

  if (Array.isArray(item.mediaAlt) && item.mediaAlt.length > 0) {
    const altEl = document.createElement("div");
    altEl.className = "hidden-full-meta";
    altEl.textContent = `Image alt: ${item.mediaAlt.join(" | ")}`;
    box.appendChild(altEl);
  }

  if (item.reason) {
    const reasonEl = document.createElement("div");
    reasonEl.className = "hidden-full-meta";
    reasonEl.textContent = `Hide reason: ${item.reason}`;
    box.appendChild(reasonEl);
  }

  return box;
}

function renderHiddenLog(log) {
  updatePeekButton(log?.peekMode);
  const items = mergeHiddenItems(log?.pageItems, log?.recentHidden);
  const onPageCount = items.filter((item) => item.onPage).length;
  const activeTabId = typeof log?.activeTabId === "number" ? log.activeTabId : null;

  if (onPageCount > 0 && onPageCount < items.length) {
    els.hiddenPanelTitle.textContent = `Hidden (${items.length} · ${onPageCount} on page)`;
  } else if (onPageCount > 0) {
    els.hiddenPanelTitle.textContent = `Hidden on this page (${items.length})`;
  } else {
    els.hiddenPanelTitle.textContent = `Hidden this session (${items.length})`;
  }
  els.hiddenList.textContent = "";

  if (items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "hidden-empty";
    empty.textContent = Array.isArray(log?.pageItems)
      ? "No hidden items on this Facebook tab yet."
      : "No items hidden yet in this session.";
    els.hiddenList.appendChild(empty);
    return;
  }

  for (const item of items) {
    const isRevealed = Boolean(item.revealed);
    const card = document.createElement("div");
    card.className = `hidden-item${isRevealed ? " is-revealed" : ""}`;

    const top = document.createElement("div");
    top.className = "hidden-item-top";

    const meta = document.createElement("div");
    meta.className = "hidden-item-meta";

    const authorEl = document.createElement("span");
    authorEl.className = "hidden-author";
    authorEl.textContent = item.author || "Hidden post";
    meta.appendChild(authorEl);

    top.appendChild(meta);

    const actionsWrap = document.createElement("div");
    actionsWrap.className = "hidden-item-actions";

    let unhideForm = null;

    if (item.ruleType !== "pymk") {
      if (!isRevealed) {
        const unhideBtn = document.createElement("button");
        unhideBtn.type = "button";
        unhideBtn.className = "mini-btn";
        unhideBtn.textContent = "Unhide";
        unhideBtn.title = "Unhide this post and optionally explain why to teach the AI";
        unhideBtn.addEventListener("click", () => {
          if (unhideForm) {
            const hidden = unhideForm.classList.toggle("hidden");
            if (!hidden) {
              const input = unhideForm.querySelector('input[type="text"]');
              if (input) input.focus();
            }
          }
        });
        actionsWrap.appendChild(unhideBtn);
      } else if (item.onPage && activeTabId !== null && item.fingerprint) {
        const rehideBtn = document.createElement("button");
        rehideBtn.type = "button";
        rehideBtn.className = "mini-btn";
        rehideBtn.textContent = "Re-hide";
        rehideBtn.addEventListener("click", async () => {
          try {
            await ext.runtime.sendMessage({
              type: "REHIDE_POST",
              tabId: activeTabId,
              fingerprint: item.fingerprint
            });
            await loadHiddenLog();
          } catch (err) {
            showStatus("error", err?.message || String(err));
          }
        });
        actionsWrap.appendChild(rehideBtn);
      }

      if (item.author && item.author !== "Hidden post") {
        const allowBtn = document.createElement("button");
        allowBtn.type = "button";
        allowBtn.className = "mini-btn";
        allowBtn.textContent = "Allow";
        allowBtn.title = `Always allow posts matching ${item.author}`;
        allowBtn.addEventListener("click", async () => {
          allowBtn.disabled = true;
          try {
            const response = await ext.runtime.sendMessage({
              type: "ADD_ALWAYS_ALLOW",
              entry: item.author
            });
            if (response?.settings) {
              syncSecondarySettings(response.settings);
            }
            if (response?.stats) {
              renderStats(response.stats);
            }
            await loadHiddenLog();
            showStatus("ok", `Always allowing "${item.author}" — matching posts restored.`);
          } catch (err) {
            showStatus("error", err?.message || String(err));
            allowBtn.disabled = false;
          }
        });
        actionsWrap.appendChild(allowBtn);
      }
    } else if (item.onPage && activeTabId !== null && item.fingerprint) {
      let revealed = isRevealed;
      const actionBtn = document.createElement("button");
      actionBtn.type = "button";
      actionBtn.className = "mini-btn";
      actionBtn.textContent = revealed ? "Re-hide" : "Show";
      actionBtn.addEventListener("click", async () => {
        const nextReveal = !revealed;
        try {
          await ext.runtime.sendMessage({
            type: nextReveal ? "REVEAL_POST" : "REHIDE_POST",
            tabId: activeTabId,
            fingerprint: item.fingerprint
          });
          revealed = nextReveal;
          actionBtn.textContent = revealed ? "Re-hide" : "Show";
        } catch (err) {
          showStatus("error", err?.message || String(err));
        }
      });
      actionsWrap.appendChild(actionBtn);
    }

    if (actionsWrap.childElementCount > 0) {
      top.appendChild(actionsWrap);
    }

    card.appendChild(top);

    if (item.reason || isRevealed) {
      const badgesEl = document.createElement("div");
      badgesEl.className = "hidden-badges";
      if (item.reason) {
        const reasonEl = document.createElement("span");
        reasonEl.className = "hidden-reason";
        reasonEl.textContent = item.reason;
        badgesEl.appendChild(reasonEl);
      }
      if (isRevealed) {
        const unhiddenPill = document.createElement("span");
        unhiddenPill.className = "unhidden-pill";
        unhiddenPill.textContent = "Unhidden";
        badgesEl.appendChild(unhiddenPill);
      }
      card.appendChild(badgesEl);
    }

    let snippetEl = null;
    const snippetText = item.snippet || item.context;
    if (snippetText) {
      snippetEl = document.createElement("div");
      snippetEl.className = "hidden-snippet";
      snippetEl.textContent = snippetText;
      card.appendChild(snippetEl);
    }

    const hasFullDetails =
      (item.text && item.text.length > (item.snippet || "").length) ||
      Boolean(item.context) ||
      (Array.isArray(item.links) && item.links.length > 0) ||
      (Array.isArray(item.mediaAlt) && item.mediaAlt.length > 0);

    if (hasFullDetails) {
      const fullTextBox = buildFullTextBox(item);
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "text-toggle-btn";
      toggleBtn.textContent = "Show full text ▾";
      toggleBtn.addEventListener("click", () => {
        const isHidden = fullTextBox.classList.toggle("hidden");
        toggleBtn.textContent = isHidden ? "Show full text ▾" : "Hide full text ▴";
        if (snippetEl) {
          snippetEl.classList.toggle("hidden", !isHidden);
        }
        if (!isHidden && typeof card.scrollIntoView === "function") {
          card.scrollIntoView({ block: "nearest" });
        }
      });
      card.appendChild(toggleBtn);
      card.appendChild(fullTextBox);
    }

    if (item.ruleType !== "pymk" && !isRevealed) {
      unhideForm = document.createElement("div");
      unhideForm.className = "unhide-form hidden";

      const noteInput = document.createElement("input");
      noteInput.type = "text";
      noteInput.placeholder = "Why keep posts like this? (optional, helps AI)";
      unhideForm.appendChild(noteInput);

      let allowCheckbox = null;
      if (item.author && item.author !== "Hidden post") {
        const allowRow = document.createElement("label");
        allowRow.className = "checkbox-row";
        allowCheckbox = document.createElement("input");
        allowCheckbox.type = "checkbox";
        const allowLabel = document.createElement("span");
        allowLabel.textContent = `Also always allow "${item.author}"`;
        allowRow.appendChild(allowCheckbox);
        allowRow.appendChild(allowLabel);
        unhideForm.appendChild(allowRow);
      }

      const formActions = document.createElement("div");
      formActions.className = "unhide-form-actions";

      const submitBtn = document.createElement("button");
      submitBtn.type = "button";
      submitBtn.className = "mini-btn active";
      submitBtn.textContent = "Unhide & teach AI";
      submitBtn.addEventListener("click", async () => {
        submitBtn.disabled = true;
        try {
          const response = await ext.runtime.sendMessage({
            type: "UNHIDE_WITH_FEEDBACK",
            tabId: activeTabId,
            fingerprint: item.fingerprint,
            author: item.author,
            text: item.text,
            snippet: item.snippet,
            aiReason: item.reason,
            userNote: noteInput.value,
            alsoAlwaysAllow: Boolean(allowCheckbox?.checked)
          });
          if (response?.settings) {
            syncSecondarySettings(response.settings);
          }
          if (response?.stats) {
            renderStats(response.stats);
          }
          await loadHiddenLog();
          showStatus(
            "ok",
            "Unhidden and saved for AI. Future posts will use this feedback (or click Clear Cache & Re-scan to re-check remaining posts)."
          );
        } catch (err) {
          showStatus("error", err?.message || String(err));
          submitBtn.disabled = false;
        }
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "mini-btn";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", () => {
        unhideForm.classList.add("hidden");
      });

      formActions.appendChild(submitBtn);
      formActions.appendChild(cancelBtn);
      unhideForm.appendChild(formActions);
      card.appendChild(unhideForm);
    }

    els.hiddenList.appendChild(card);
  }
}

async function loadHiddenLog() {
  try {
    const log = await ext.runtime.sendMessage({ type: "GET_HIDDEN_LOG" });
    if (log?.stats) {
      renderStats(log.stats);
    }
    renderHiddenLog(log);
  } catch (err) {
    showStatus("error", err?.message || String(err));
  }
}

function syncSecondarySettings(settings) {
  if (!settings || typeof settings !== "object") {
    return;
  }
  if (document.activeElement !== els.alwaysAllow) {
    els.alwaysAllow.value = Array.isArray(settings.alwaysAllow)
      ? settings.alwaysAllow.join(", ")
      : "";
  }
  renderFeedbackList(settings.keepFeedback);
}

function populateForm(settings) {
  els.enabledToggle.checked = Boolean(settings.enabled);
  els.filterPrompt.value = settings.filterPrompt;
  els.alwaysAllow.value = Array.isArray(settings.alwaysAllow)
    ? settings.alwaysAllow.join(", ")
    : "";
  els.hidePeopleYouMayKnow.checked = settings.hidePeopleYouMayKnow !== false;
  els.apiFormat.value = settings.apiFormat;
  els.concurrency.value = String(settings.concurrency);
  els.baseUrl.value = settings.baseUrl;
  els.model.value = settings.model;
  els.apiKey.value = settings.apiKey;
  els.disableThinking.checked = Boolean(settings.disableThinking);
  renderFeedbackList(settings.keepFeedback);
  updateThinkingVisibility();
  highlightActivePreset();
}

function canAutoSave() {
  return (
    formInitialized &&
    Boolean(getOriginPattern(els.baseUrl.value)) &&
    Boolean(els.model.value.trim())
  );
}

function cancelPendingAutoSave() {
  if (autoSaveTimer !== null) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
}

function autoSaveDraft({ showIndicator = true } = {}) {
  cancelPendingAutoSave();
  if (!hasUnsavedDraft || !canAutoSave()) {
    return Promise.resolve(null);
  }
  hasUnsavedDraft = false;
  const settings = readFormSettings();
  try {
    return ext.runtime
      .sendMessage({
        type: "SAVE_SETTINGS",
        settings,
        applyNow: false
      })
      .then((response) => {
        if (showIndicator) {
          showStatus("ok", "Saved — click Save & Apply to re-scan open tabs.");
        }
        return response;
      })
      .catch((err) => {
        hasUnsavedDraft = true;
        if (showIndicator) {
          showStatus("error", err?.message || String(err));
        }
        return null;
      });
  } catch (err) {
    hasUnsavedDraft = true;
    if (showIndicator) {
      showStatus("error", err?.message || String(err));
    }
    return Promise.resolve(null);
  }
}

function scheduleAutoSave() {
  if (!formInitialized) {
    return;
  }
  hasUnsavedDraft = true;
  cancelPendingAutoSave();
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    autoSaveDraft({ showIndicator: true });
  }, 400);
}

function flushAutoSave(showIndicator = false) {
  if (!hasUnsavedDraft) {
    return Promise.resolve(null);
  }
  return autoSaveDraft({ showIndicator });
}

async function refreshHostPermissionStatus(baseUrl) {
  if (!ext?.permissions?.contains) {
    return;
  }
  const originPattern = getOriginPattern(baseUrl);
  if (!originPattern) {
    return;
  }
  try {
    const granted = await ext.permissions.contains({ origins: [originPattern] });
    if (granted) {
      knownMissingPermissionOrigins.delete(originPattern);
    } else {
      knownMissingPermissionOrigins.add(originPattern);
    }
  } catch {
    // Ignore permission status query errors.
  }
}

function readFormSettings() {
  return normalizeSettings({
    enabled: els.enabledToggle.checked,
    filterPrompt: els.filterPrompt.value,
    alwaysAllow: els.alwaysAllow.value,
    keepFeedback: currentKeepFeedback,
    hidePeopleYouMayKnow: els.hidePeopleYouMayKnow.checked,
    apiFormat: els.apiFormat.value,
    concurrency: els.concurrency.value,
    baseUrl: els.baseUrl.value,
    model: els.model.value,
    apiKey: els.apiKey.value,
    disableThinking: els.disableThinking.checked
  });
}

function showStatus(kind, message, verdictTag = "") {
  els.statusBox.className = `status-box ${kind === "error" ? "status-error" : "status-ok"}`;
  els.statusBox.textContent = "";
  if (verdictTag) {
    const badge = document.createElement("span");
    badge.className = "verdict-pill";
    badge.textContent = verdictTag;
    els.statusBox.appendChild(badge);
  }
  els.statusBox.appendChild(document.createTextNode(message));
  els.statusBox.classList.remove("hidden");
}

async function ensureHostPermission(baseUrl) {
  if (!ext?.permissions?.contains || !ext?.permissions?.request) {
    return true;
  }
  const originPattern = getOriginPattern(baseUrl);
  if (!originPattern) {
    return true;
  }
  try {
    if (knownMissingPermissionOrigins.has(originPattern)) {
      const granted = await ext.permissions.request({ origins: [originPattern] });
      if (granted) {
        knownMissingPermissionOrigins.delete(originPattern);
      }
      return granted;
    }
    const alreadyGranted = await ext.permissions.contains({ origins: [originPattern] });
    if (alreadyGranted) {
      knownMissingPermissionOrigins.delete(originPattern);
      return true;
    }
    knownMissingPermissionOrigins.add(originPattern);
    const granted = await ext.permissions.request({ origins: [originPattern] });
    if (granted) {
      knownMissingPermissionOrigins.delete(originPattern);
    }
    return granted;
  } catch {
    return true;
  }
}

async function saveSettings(showConfirmation = true, { requestPermission = false } = {}) {
  cancelPendingAutoSave();
  hasUnsavedDraft = false;
  const settings = readFormSettings();

  const savePromise = ext.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    settings,
    applyNow: true
  });

  const originPattern = getOriginPattern(settings.baseUrl);
  if (
    requestPermission &&
    originPattern &&
    knownMissingPermissionOrigins.has(originPattern) &&
    ext?.permissions?.request
  ) {
    try {
      const granted = await ext.permissions.request({ origins: [originPattern] });
      if (granted) {
        knownMissingPermissionOrigins.delete(originPattern);
      }
    } catch {
      // Ignore permission request errors.
    }
  }

  const response = await savePromise;
  if (response?.settings) {
    populateForm(response.settings);
  }
  if (response?.stats) {
    renderStats(response.stats);
  }
  if (showConfirmation) {
    showStatus("ok", "Settings saved and applied to open Facebook tabs.");
  }
  if (!els.hiddenPanel.classList.contains("hidden")) {
    await loadHiddenLog();
  }
  refreshHostPermissionStatus(settings.baseUrl);
}

for (const btn of els.presetButtons) {
  btn.addEventListener("click", () => {
    const preset = PROVIDER_PRESETS[btn.dataset.preset];
    if (!preset) return;
    els.apiFormat.value = preset.apiFormat;
    els.baseUrl.value = preset.baseUrl;
    els.model.value = preset.model;
    els.concurrency.value = String(preset.concurrency);
    els.disableThinking.checked = Boolean(preset.disableThinking);
    updateThinkingVisibility();
    highlightActivePreset();
    refreshHostPermissionStatus(els.baseUrl.value);
    if (formInitialized) {
      hasUnsavedDraft = true;
      autoSaveDraft({ showIndicator: true });
    }
  });
}

els.apiFormat.addEventListener("change", () => {
  updateThinkingVisibility();
  highlightActivePreset();
});

els.baseUrl.addEventListener("input", () => {
  highlightActivePreset();
  refreshHostPermissionStatus(els.baseUrl.value);
});

for (const inputEl of [
  els.filterPrompt,
  els.alwaysAllow,
  els.baseUrl,
  els.model,
  els.apiKey,
  els.concurrency
]) {
  inputEl.addEventListener("input", scheduleAutoSave);
  inputEl.addEventListener("blur", () => {
    flushAutoSave(true);
  });
}

for (const changeEl of [els.hidePeopleYouMayKnow, els.apiFormat, els.disableThinking]) {
  changeEl.addEventListener("change", () => {
    if (formInitialized) {
      hasUnsavedDraft = true;
      autoSaveDraft({ showIndicator: true });
    }
  });
}

els.filterPrompt.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    els.settingsForm.requestSubmit();
  }
});

window.addEventListener("pagehide", () => {
  flushAutoSave(false);
});

window.addEventListener("blur", () => {
  flushAutoSave(false);
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    flushAutoSave(false);
  }
});

els.toggleKeyBtn.addEventListener("click", () => {
  const isPassword = els.apiKey.type === "password";
  els.apiKey.type = isPassword ? "text" : "password";
  els.toggleKeyBtn.textContent = isPassword ? "Hide" : "Show";
});

els.expandBtn.addEventListener("click", () => {
  flushAutoSave(false);
  if (ext?.runtime?.openOptionsPage) {
    ext.runtime.openOptionsPage();
  }
});

els.enabledToggle.addEventListener("change", async () => {
  try {
    await saveSettings(false, { requestPermission: false });
    showStatus(
      "ok",
      els.enabledToggle.checked ? "FBClean enabled." : "FBClean paused — all posts restored."
    );
  } catch (err) {
    showStatus("error", err?.message || String(err));
  }
});

els.settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  els.saveBtn.disabled = true;
  try {
    await saveSettings(true, { requestPermission: true });
  } catch (err) {
    showStatus("error", err?.message || String(err));
  } finally {
    els.saveBtn.disabled = false;
  }
});

els.testBtn.addEventListener("click", async () => {
  const candidate = readFormSettings();
  els.testBtn.disabled = true;
  showStatus("ok", "Testing model connection with sample post...");

  try {
    const granted = await ensureHostPermission(candidate.baseUrl);
    if (!granted) {
      showStatus("error", "Host permission was denied for that Base URL.");
      return;
    }

    const result = await ext.runtime.sendMessage({
      type: "TEST_CONNECTION",
      settings: candidate
    });

    if (result?.ok) {
      const verdict = result.hide ? "HIDE" : "SHOW";
      showStatus(
        "ok",
        `${result.reason} (${result.latencyMs} ms)`,
        verdict
      );
    } else {
      showStatus("error", result?.error || "Test failed.");
    }
  } catch (err) {
    showStatus("error", err?.message || String(err));
  } finally {
    els.testBtn.disabled = false;
  }
});

els.hiddenCardBtn.addEventListener("click", async () => {
  const isHidden = els.hiddenPanel.classList.toggle("hidden");
  els.hiddenCardBtn.setAttribute("aria-expanded", String(!isHidden));
  if (!isHidden) {
    await loadHiddenLog();
  }
});

els.peekBtn.addEventListener("click", async () => {
  const nextPeek = els.peekBtn.getAttribute("aria-pressed") !== "true";
  try {
    const res = await ext.runtime.sendMessage({
      type: "SET_PEEK_MODE",
      peek: nextPeek
    });
    updatePeekButton(res?.peekMode);
  } catch (err) {
    showStatus("error", err?.message || String(err));
  }
});

els.refreshHiddenBtn.addEventListener("click", loadHiddenLog);

els.clearBtn.addEventListener("click", async () => {
  els.clearBtn.disabled = true;
  try {
    if (hasUnsavedDraft) {
      await autoSaveDraft({ showIndicator: false });
    }
    const result = await ext.runtime.sendMessage({ type: "CLEAR_CACHE" });
    if (result?.stats) {
      renderStats(result.stats);
    }
    if (!els.hiddenPanel.classList.contains("hidden")) {
      await loadHiddenLog();
    }
    showStatus("ok", "Cache cleared and open Facebook tabs are re-scanning.");
  } catch (err) {
    showStatus("error", err?.message || String(err));
  } finally {
    els.clearBtn.disabled = false;
  }
});

async function init() {
  try {
    const state = await ext.runtime.sendMessage({ type: "GET_STATE" });
    if (state?.settings) {
      populateForm(state.settings);
    }
    formInitialized = true;
    if (state?.stats) {
      renderStats(state.stats);
    }
    updatePeekButton(state?.peekMode);
    refreshHostPermissionStatus(els.baseUrl.value);
  } catch (err) {
    formInitialized = true;
    showStatus("error", `Failed to load extension state: ${err?.message || String(err)}`);
  }
}

init();
