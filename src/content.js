(function initFBCleanContent() {
  "use strict";

  const ext = globalThis.browser ?? globalThis.chrome;
  const extractor = globalThis.FBCleanExtractor;

  if (!ext || !extractor) {
    return;
  }

  let enabled = true;
  let hidePeopleYouMayKnow = true;
  let peekMode = false;
  let scanGeneration = 0;
  let scanTimer = null;
  const postMetaByEl = new WeakMap();

  function applyPeekMode(nextPeek) {
    peekMode = Boolean(nextPeek);
    if (document.documentElement) {
      document.documentElement.classList.toggle("fbclean-peek-mode", peekMode);
    }
  }

  function buildSnippet(data) {
    const raw = String(
      data?.text || data?.context || data?.links?.[0] || data?.mediaAlt?.[0] || ""
    )
      .replace(/\s+/g, " ")
      .trim();
    if (raw.length <= 140) {
      return raw;
    }
    return `${raw.slice(0, 137).trimEnd()}...`;
  }

  function clipFullText(value, maxLen = 4000) {
    return String(value || "").trim().slice(0, maxLen);
  }

  function unhideAll() {
    const marked = document.querySelectorAll(
      "[data-fbclean-status], .fbclean-hidden, .fbclean-revealed-flash"
    );
    for (const el of marked) {
      el.classList.remove("fbclean-hidden", "fbclean-revealed-flash");
      delete el.dataset.fbcleanFingerprint;
      delete el.dataset.fbcleanStatus;
      delete el.dataset.fbcleanReason;
      delete el.dataset.fbcleanRule;
    }
  }

  function applyVerdict(el, fingerprint, expectedGeneration, reply) {
    if (!enabled || expectedGeneration !== scanGeneration) {
      return;
    }
    if (!el.isConnected || el.dataset.fbcleanFingerprint !== fingerprint) {
      return;
    }

    if (reply && reply.hide === true) {
      const reason = reply.reason || "Filtered";
      el.classList.add("fbclean-hidden");
      el.dataset.fbcleanStatus = "hide";
      el.dataset.fbcleanReason = reason;
      el.dataset.fbcleanRule = "ai";
      const meta = postMetaByEl.get(el);
      if (meta) {
        meta.reason = reason;
        meta.ruleType = "ai";
      }
    } else {
      el.classList.remove("fbclean-hidden");
      el.dataset.fbcleanStatus = reply && reply.error ? "error" : "show";
      el.dataset.fbcleanReason = (reply && (reply.reason || reply.error)) || "";
      el.dataset.fbcleanRule = "ai";
    }
  }

  function isContainedInAny(el, containers) {
    for (const container of containers) {
      if (el === container) return true;
      if (typeof container.contains === "function" && container.contains(el)) {
        return true;
      }
    }
    return false;
  }

  function scanFeed() {
    if (!enabled) {
      return;
    }

    const currentGeneration = scanGeneration;
    let pymkElements = [];

    if (
      hidePeopleYouMayKnow &&
      typeof extractor.findPeopleYouMayKnowElements === "function" &&
      typeof extractor.extractPeopleYouMayKnowData === "function"
    ) {
      pymkElements = extractor.findPeopleYouMayKnowElements(document);
      for (const el of pymkElements) {
        const prevRule = el.dataset.fbcleanRule;
        const prevStatus = el.dataset.fbcleanStatus;
        if (
          prevRule === "pymk" &&
          (prevStatus === "hide" || prevStatus === "revealed")
        ) {
          continue;
        }

        const data = extractor.extractPeopleYouMayKnowData(el);
        const reason = "People you may know";
        el.classList.add("fbclean-hidden");
        el.dataset.fbcleanFingerprint = data.fingerprint;
        el.dataset.fbcleanStatus = "hide";
        el.dataset.fbcleanReason = reason;
        el.dataset.fbcleanRule = "pymk";

        postMetaByEl.set(el, {
          fingerprint: data.fingerprint,
          author: data.author,
          context: data.context,
          snippet: buildSnippet(data),
          text: clipFullText(data.text),
          links: Array.isArray(data.links) ? data.links.slice(0, 3) : [],
          mediaAlt: Array.isArray(data.mediaAlt) ? data.mediaAlt.slice(0, 3) : [],
          reason,
          ruleType: "pymk"
        });

        ext.runtime
          .sendMessage({
            type: "RECORD_LOCAL_HIDE",
            fingerprint: data.fingerprint,
            post: data,
            reason,
            ruleType: "pymk"
          })
          .catch(() => {});
      }
    }

    const postElements = extractor.findPostElements(document);

    for (const el of postElements) {
      if (pymkElements.length > 0 && isContainedInAny(el, pymkElements)) {
        continue;
      }

      const data = extractor.extractPostData(el);
      if (!data.hasContent) {
        continue;
      }

      const prevFingerprint = el.dataset.fbcleanFingerprint;
      const prevStatus = el.dataset.fbcleanStatus;

      if (
        prevFingerprint === data.fingerprint &&
        (prevStatus === "pending" ||
          prevStatus === "show" ||
          prevStatus === "hide" ||
          prevStatus === "revealed" ||
          prevStatus === "error")
      ) {
        continue;
      }

      // Reset visual state if React recycled this DOM node for a different post.
      el.classList.remove("fbclean-hidden", "fbclean-revealed-flash");
      el.dataset.fbcleanFingerprint = data.fingerprint;
      el.dataset.fbcleanStatus = "pending";
      el.dataset.fbcleanRule = "ai";
      delete el.dataset.fbcleanReason;

      postMetaByEl.set(el, {
        fingerprint: data.fingerprint,
        author: data.author,
        context: data.context,
        snippet: buildSnippet(data),
        text: clipFullText(data.text),
        links: Array.isArray(data.links) ? data.links.slice(0, 3) : [],
        mediaAlt: Array.isArray(data.mediaAlt) ? data.mediaAlt.slice(0, 3) : [],
        reason: "",
        ruleType: "ai"
      });

      ext.runtime
        .sendMessage({
          type: "CLASSIFY_POST",
          fingerprint: data.fingerprint,
          post: data
        })
        .then((reply) => {
          applyVerdict(el, data.fingerprint, currentGeneration, reply);
        })
        .catch(() => {
          if (
            enabled &&
            currentGeneration === scanGeneration &&
            el.dataset.fbcleanFingerprint === data.fingerprint
          ) {
            el.classList.remove("fbclean-hidden");
            el.dataset.fbcleanStatus = "error";
          }
        });
    }
  }

  function scheduleScan(delayMs = 200) {
    if (!enabled) {
      return;
    }
    if (scanTimer !== null) {
      clearTimeout(scanTimer);
    }
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanFeed();
    }, delayMs);
  }

  function triggerRescan(newEnabled) {
    enabled = Boolean(newEnabled);
    scanGeneration += 1;
    if (scanTimer !== null) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    unhideAll();
    if (enabled) {
      scheduleScan(50);
    }
  }

  function collectHiddenItemsFromDom() {
    const items = [];
    const seen = new Set();
    const nodes = document.querySelectorAll(
      '[data-fbclean-status="hide"], [data-fbclean-status="revealed"]'
    );

    for (const el of nodes) {
      const fingerprint = el.dataset.fbcleanFingerprint || "";
      if (!fingerprint || seen.has(fingerprint)) {
        continue;
      }
      seen.add(fingerprint);
      const meta = postMetaByEl.get(el);
      items.push({
        fingerprint,
        author: meta?.author || (el.dataset.fbcleanRule === "pymk" ? "People you may know" : "Hidden post"),
        context: meta?.context || "",
        snippet: meta?.snippet || "",
        text: meta?.text || "",
        links: Array.isArray(meta?.links) ? meta.links : [],
        mediaAlt: Array.isArray(meta?.mediaAlt) ? meta.mediaAlt : [],
        reason: el.dataset.fbcleanReason || meta?.reason || "",
        ruleType: el.dataset.fbcleanRule || meta?.ruleType || "ai",
        revealed: el.dataset.fbcleanStatus === "revealed"
      });
    }
    return items;
  }

  function setFingerprintVisibility(fingerprint, reveal, shouldScroll = true) {
    const target = String(fingerprint || "");
    if (!target) {
      return false;
    }
    const nodes = document.querySelectorAll("[data-fbclean-fingerprint]");
    let firstMatch = null;
    for (const el of nodes) {
      if (!el.isConnected || el.dataset.fbcleanFingerprint !== target) {
        continue;
      }
      if (!firstMatch) {
        firstMatch = el;
      }
      if (reveal) {
        el.classList.remove("fbclean-hidden");
        el.dataset.fbcleanStatus = "revealed";
        el.classList.add("fbclean-revealed-flash");
        setTimeout(() => {
          el.classList.remove("fbclean-revealed-flash");
        }, 2500);
      } else {
        el.classList.remove("fbclean-revealed-flash");
        el.classList.add("fbclean-hidden");
        el.dataset.fbcleanStatus = "hide";
      }
    }
    if (reveal && shouldScroll && firstMatch && typeof firstMatch.scrollIntoView === "function") {
      firstMatch.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    return Boolean(firstMatch);
  }

  ext.runtime.onMessage.addListener((message) => {
    if (!message || typeof message !== "object") {
      return undefined;
    }
    if (message.type === "SETTINGS_UPDATED") {
      hidePeopleYouMayKnow = message.settings?.hidePeopleYouMayKnow !== false;
      const nextEnabled = message.settings?.enabled !== false;
      if (!nextEnabled) {
        applyPeekMode(false);
      }
      triggerRescan(nextEnabled);
      return undefined;
    }
    if (message.type === "RESCAN") {
      triggerRescan(enabled);
      return undefined;
    }
    if (message.type === "SET_PEEK_MODE") {
      applyPeekMode(Boolean(message.peek));
      return Promise.resolve({ ok: true, peekMode });
    }
    if (message.type === "GET_HIDDEN_POSTS") {
      return Promise.resolve({
        ok: true,
        peekMode,
        items: collectHiddenItemsFromDom()
      });
    }
    if (message.type === "REVEAL_POST") {
      const found = setFingerprintVisibility(message.fingerprint, true, message.scroll !== false);
      return Promise.resolve({ ok: true, found });
    }
    if (message.type === "REHIDE_POST") {
      const found = setFingerprintVisibility(message.fingerprint, false);
      return Promise.resolve({ ok: true, found });
    }
    return undefined;
  });

  if (document.body) {
    const observer = new MutationObserver((mutations) => {
      if (!enabled) return;
      for (const mutation of mutations) {
        if (mutation.addedNodes && mutation.addedNodes.length > 0) {
          scheduleScan(200);
          break;
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  setInterval(() => {
    if (enabled && document.visibilityState === "visible") {
      scanFeed();
    }
  }, 2500);

  ext.runtime
    .sendMessage({ type: "GET_STATE" })
    .then((state) => {
      enabled = state?.settings?.enabled !== false;
      hidePeopleYouMayKnow = state?.settings?.hidePeopleYouMayKnow !== false;
      applyPeekMode(Boolean(state?.peekMode));
      if (enabled) {
        scanFeed();
      } else {
        unhideAll();
      }
    })
    .catch(() => {
      // Background might still be waking up; periodic sweep will pick up posts.
      scheduleScan(500);
    });
})();
