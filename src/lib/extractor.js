(function initFBCleanExtractor(rootScope) {
  "use strict";

  const UI_NOISE_EXACT = new Set([
    "like",
    "comment",
    "share",
    "send",
    "follow",
    "following",
    "subscribe",
    "see more",
    "see less",
    "write a comment...",
    "write a comment…",
    "all reactions:",
    "most relevant",
    "top comments",
    "newest",
    "learn more",
    "shop now",
    "sign up",
    "watch more",
    "reply",
    "hide",
    "hide post",
    "facebook"
  ]);

  const IMAGE_NOISE_EXACT = new Set([
    "image",
    "photo",
    "profile photo",
    "cover photo",
    "video"
  ]);

  const PYMK_HEADING_EXACT = new Set([
    "people you may know",
    "personer du kanske känner",
    "personer du kanskje kjenner",
    "personer, du måske kender",
    "personer du måske kender",
    "personen, die du vielleicht kennst",
    "vous connaissez peut-être",
    "personas que quizá conozcas",
    "persone che potresti conoscere",
    "pessoas que talvez conheças",
    "pessoas que você talvez conheça",
    "mensen die je misschien kent",
    "osoby, które możesz znać",
    "henkilöitä, jotka saatat tuntea"
  ]);

  const ADD_FRIEND_EXACT = new Set([
    "add friend",
    "lägg till vän",
    "legg til venn",
    "tilføj ven",
    "freund hinzufügen",
    "freundin hinzufügen",
    "ajouter comme ami",
    "ajouter comme ami(e)",
    "agregar a amigos",
    "añadir a amigos",
    "aggiungi agli amici",
    "adicionar aos amigos",
    "vriend toevoegen",
    "dodaj znajomego",
    "lisää kaveriksi"
  ]);

  const PYMK_UI_NOISE_EXACT = new Set([
    "see all",
    "visa alla",
    "se alle",
    "se alla",
    "alle ansehen",
    "voir tout",
    "ver todo",
    "vedi tutti",
    "ver tudo",
    "alles bekijken",
    "zobacz wszystkich",
    "näytä kaikki",
    "remove",
    "ta bort",
    "fjern",
    "entfernen",
    "supprimer",
    "eliminar",
    "rimuovi",
    "remover",
    "verwijderen",
    "usuń",
    "poista",
    "close",
    "stäng",
    "facebook"
  ]);

  function hashText(str) {
    const input = String(str || "");
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i += 1) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }

  function cleanText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function isInsideDialog(el) {
    return Boolean(el && typeof el.closest === "function" && el.closest('[role="dialog"]'));
  }

  function isNestedArticle(el) {
    if (!el || !el.parentElement || typeof el.parentElement.closest !== "function") {
      return false;
    }
    return Boolean(el.parentElement.closest('[role="article"]'));
  }

  function containsElement(ancestor, descendant) {
    if (!ancestor || !descendant || ancestor === descendant) {
      return false;
    }
    if (typeof ancestor.contains === "function") {
      return ancestor.contains(descendant);
    }
    let cur = descendant.parentElement;
    while (cur) {
      if (cur === ancestor) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isHiddenElement(el) {
    return Boolean(
      el &&
        typeof el.getAttribute === "function" &&
        el.getAttribute("aria-hidden") === "true"
    );
  }

  function isPureComposer(el) {
    if (!el || typeof el.querySelector !== "function") {
      return false;
    }
    const hasTextbox = Boolean(el.querySelector('[role="textbox"]'));
    if (!hasTextbox) {
      return false;
    }
    const hasArticle =
      (typeof el.matches === "function" && el.matches('[role="article"]')) ||
      Boolean(el.querySelector('[role="article"]'));
    return !hasArticle;
  }

  function isEligibleFeedCandidate(el) {
    if (!el || isHiddenElement(el) || isInsideDialog(el) || isPureComposer(el)) {
      return false;
    }
    if (
      typeof el.matches === "function" &&
      el.matches('[role="article"]') &&
      isNestedArticle(el)
    ) {
      return false;
    }
    return true;
  }

  function decodeFacebookRedirectUrl(href) {
    const raw = cleanText(href);
    if (!raw || raw.startsWith("#") || raw.startsWith("javascript:")) {
      return "";
    }
    try {
      let parsed = new URL(raw, "https://www.facebook.com");
      const host = parsed.hostname.toLowerCase();

      if ((host === "l.facebook.com" || host === "lm.facebook.com") && parsed.pathname === "/l.php") {
        const target = parsed.searchParams.get("u");
        if (!target) return "";
        parsed = new URL(target);
      }

      const finalHost = parsed.hostname.toLowerCase();
      if (
        finalHost === "facebook.com" ||
        finalHost.endsWith(".facebook.com") ||
        finalHost === "fb.com" ||
        finalHost.endsWith(".fb.com") ||
        finalHost === "fb.me"
      ) {
        return "";
      }

      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return "";
      }

      const path = parsed.pathname === "/" ? "" : parsed.pathname;
      const summary = `${parsed.hostname}${path}`;
      return summary.length > 120 ? `${summary.slice(0, 117)}...` : summary;
    } catch {
      return "";
    }
  }

  function deduplicateContainers(candidates) {
    // Deduplicate while keeping the outermost wrapper when candidates overlap.
    const unique = [];
    for (const candidate of candidates) {
      if (unique.includes(candidate)) continue;
      const coveredByExisting = unique.some((existing) => containsElement(existing, candidate));
      if (coveredByExisting) continue;

      for (let i = unique.length - 1; i >= 0; i -= 1) {
        if (containsElement(candidate, unique[i])) {
          unique.splice(i, 1);
        }
      }
      unique.push(candidate);
    }
    return unique;
  }

  /**
   * Finds top-level Facebook feed post containers in DOM order, avoiding dialogs and nested comments.
   */
  function findPostElements(root = rootScope.document) {
    if (!root || typeof root.querySelectorAll !== "function") {
      return [];
    }

    const rawCandidates = [];

    const feeds = root.querySelectorAll('[role="feed"]');
    for (const feed of feeds) {
      if (isInsideDialog(feed)) continue;
      const children = feed.children || [];
      for (const child of children) {
        if (!child || typeof child.querySelector !== "function") continue;
        const looksLikePost =
          (typeof child.matches === "function" &&
            child.matches('[data-pagelet^="FeedUnit"], [aria-posinset], [role="article"]')) ||
          Boolean(
            child.querySelector('[data-pagelet^="FeedUnit"], [aria-posinset], [role="article"]')
          );
        if (looksLikePost && isEligibleFeedCandidate(child)) {
          rawCandidates.push(child);
        }
      }
    }

    const directUnits = root.querySelectorAll(
      '[data-pagelet^="FeedUnit"], [role="main"] [aria-posinset]'
    );
    for (const unit of directUnits) {
      if (isEligibleFeedCandidate(unit)) {
        rawCandidates.push(unit);
      }
    }

    const articles = root.querySelectorAll('[role="main"] [role="article"]');
    for (const article of articles) {
      if (isEligibleFeedCandidate(article)) {
        rawCandidates.push(article);
      }
    }

    return deduplicateContainers(rawCandidates);
  }

  function isFriendsPage(root) {
    const pathname = root?.location?.pathname ?? rootScope.location?.pathname ?? "";
    if (!pathname) {
      return false;
    }
    return /^\/friends(?:\/|$)/i.test(String(pathname));
  }

  function findPymkHeadingText(el) {
    if (!el) {
      return "";
    }
    const ariaLabel = cleanText(
      typeof el.getAttribute === "function" ? el.getAttribute("aria-label") : ""
    );
    if (ariaLabel && PYMK_HEADING_EXACT.has(ariaLabel.toLowerCase())) {
      return ariaLabel;
    }
    if (typeof el.querySelectorAll !== "function") {
      return "";
    }
    const nodes = el.querySelectorAll('h2, h3, h4, span, [role="heading"]');
    for (const node of nodes) {
      if (isInsideDialog(node)) continue;
      const text = cleanText(node.textContent);
      if (text && PYMK_HEADING_EXACT.has(text.toLowerCase())) {
        return text;
      }
    }
    return "";
  }

  function hasFriendSuggestionSignals(el) {
    if (!el || typeof el.querySelectorAll !== "function") {
      return false;
    }
    const buttons = el.querySelectorAll('[role="button"], button');
    for (const btn of buttons) {
      const text = cleanText(btn.textContent).toLowerCase();
      if (text && ADD_FRIEND_EXACT.has(text)) {
        return true;
      }
      const aria = cleanText(
        typeof btn.getAttribute === "function" ? btn.getAttribute("aria-label") : ""
      ).toLowerCase();
      if (aria && ADD_FRIEND_EXACT.has(aria)) {
        return true;
      }
    }
    const anchors = el.querySelectorAll("a[href]");
    for (const anchor of anchors) {
      const href = cleanText(
        typeof anchor.getAttribute === "function" ? anchor.getAttribute("href") : anchor.href
      );
      if (href && /\/friends(?:\/|\?|$)/i.test(href)) {
        return true;
      }
    }
    return false;
  }

  function isPeopleYouMayKnowElement(el) {
    if (!el || typeof el.querySelector !== "function") {
      return false;
    }
    if (typeof el.matches === "function" && el.matches('[role="feed"], [role="main"]')) {
      return false;
    }
    if (el.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"]')) {
      return false;
    }
    if (
      typeof el.querySelectorAll === "function" &&
      el.querySelectorAll('[role="article"]').length > 1
    ) {
      return false;
    }
    return Boolean(findPymkHeadingText(el) && hasFriendSuggestionSignals(el));
  }

  function isStopBoundaryForPymkWalk(node) {
    if (!node) return true;
    const tag = String(node.tagName || "").toUpperCase();
    if (tag === "BODY" || tag === "HTML") return true;
    if (typeof node.matches === "function" && node.matches('[role="main"], [role="feed"]')) {
      return true;
    }
    if (typeof node.querySelector === "function" && node.querySelector('[role="feed"]')) {
      return true;
    }
    if (
      typeof node.querySelectorAll === "function" &&
      node.querySelectorAll('[role="article"]').length > 1
    ) {
      return true;
    }
    return false;
  }

  function findPeopleYouMayKnowElements(root = rootScope.document) {
    if (!root || typeof root.querySelectorAll !== "function" || isFriendsPage(root)) {
      return [];
    }

    const candidates = [];

    // Pass 1: standard feed containers and units.
    const feeds = root.querySelectorAll('[role="feed"]');
    for (const feed of feeds) {
      if (isInsideDialog(feed)) continue;
      const children = feed.children || [];
      for (const child of children) {
        if (isEligibleFeedCandidate(child) && isPeopleYouMayKnowElement(child)) {
          candidates.push(child);
        }
      }
    }

    const directUnits = root.querySelectorAll(
      '[data-pagelet^="FeedUnit"], [role="main"] [aria-posinset], [role="main"] [role="article"]'
    );
    for (const unit of directUnits) {
      if (isEligibleFeedCandidate(unit) && isPeopleYouMayKnowElement(unit)) {
        candidates.push(unit);
      }
    }

    // Pass 2: fallback for PYMK units inside [role="main"] not wrapped in standard FeedUnit/article containers.
    const mainScope =
      (typeof root.querySelector === "function" && root.querySelector('[role="main"]')) || root;
    const headingNodes = mainScope.querySelectorAll('h2, h3, h4, span, [role="heading"]');
    for (const headingNode of headingNodes) {
      if (isInsideDialog(headingNode)) continue;
      const text = cleanText(headingNode.textContent);
      if (!text || !PYMK_HEADING_EXACT.has(text.toLowerCase())) continue;

      const alreadyCovered = candidates.some(
        (existing) => existing === headingNode || containsElement(existing, headingNode)
      );
      if (alreadyCovered) continue;

      let match = null;
      let cur = headingNode.parentElement;
      while (cur && !isStopBoundaryForPymkWalk(cur)) {
        if (isPeopleYouMayKnowElement(cur)) {
          match = cur;
          break;
        }
        cur = cur.parentElement;
      }

      if (!match) continue;

      // Walk up through single-child wrappers so the full shelf wrapper collapses cleanly.
      while (
        match.parentElement &&
        match.parentElement.children &&
        match.parentElement.children.length === 1 &&
        !isStopBoundaryForPymkWalk(match.parentElement)
      ) {
        match = match.parentElement;
      }

      if (isEligibleFeedCandidate(match)) {
        candidates.push(match);
      }
    }

    return deduplicateContainers(candidates);
  }

  function extractPeopleYouMayKnowData(el) {
    const heading = findPymkHeadingText(el) || "People you may know";
    const headingLower = heading.toLowerCase();
    const names = [];
    const seen = new Set();

    if (el && typeof el.querySelectorAll === "function") {
      const nodes = el.querySelectorAll('a[href], [dir="auto"], h3, h4, strong');
      for (const node of nodes) {
        if (isInsideActionButton(node, el)) continue;
        const val = extractVisibleText(node, el);
        const lower = val.toLowerCase();
        if (!val || val.length < 2 || val.length > 60) continue;
        if (lower === headingLower) continue;
        if (PYMK_HEADING_EXACT.has(lower) || ADD_FRIEND_EXACT.has(lower) || PYMK_UI_NOISE_EXACT.has(lower)) {
          continue;
        }
        if (isNoiseLine(val) || /^\d+\s+/.test(val)) continue;
        if (seen.has(val)) continue;
        seen.add(val);
        names.push(val);
        if (names.length >= 4) break;
      }
    }

    const fingerprintInput = `pymk::${headingLower}::${names.slice(0, 3).join("|").toLowerCase()}`;
    return {
      author: heading,
      context: "Friend suggestions",
      text: names.join(", "),
      links: [],
      mediaAlt: [],
      fingerprint: hashText(fingerprintInput),
      hasContent: true
    };
  }

  function isInNestedComment(node, postEl, primaryArticle) {
    let cur = node;
    while (cur && cur !== postEl) {
      if (
        cur !== primaryArticle &&
        typeof cur.matches === "function" &&
        cur.matches('[role="article"]')
      ) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isInsideActionButton(node, postEl) {
    if (!node || typeof node.closest !== "function") {
      return false;
    }
    const btn = node.closest('[role="button"], button');
    return Boolean(btn && btn !== postEl && containsElement(postEl, btn));
  }

  function isObfuscatedDecoyLine(text) {
    if (!/^[A-Za-z0-9_-]{24,}$/.test(text)) {
      return false;
    }
    return /[A-Z]/.test(text) && /[a-z]/.test(text) && /[0-9]/.test(text);
  }

  function isElementCssHidden(el) {
    if (!el) return true;
    const tag = String(el.tagName || "").toUpperCase();
    if (
      tag === "SCRIPT" ||
      tag === "STYLE" ||
      tag === "NOSCRIPT" ||
      tag === "SVG" ||
      tag === "TEMPLATE"
    ) {
      return true;
    }
    if (typeof el.getAttribute === "function") {
      if (el.getAttribute("aria-hidden") === "true" || el.getAttribute("hidden") !== null) {
        return true;
      }
    }
    if (typeof rootScope.getComputedStyle === "function" && (!el.nodeType || el.nodeType === 1)) {
      let style = null;
      try {
        style = rootScope.getComputedStyle(el);
      } catch {
        style = null;
      }
      if (style) {
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse"
        ) {
          return true;
        }
        const opacity = Number.parseFloat(style.opacity);
        if (Number.isFinite(opacity) && opacity === 0) {
          return true;
        }
        const fontSize = Number.parseFloat(style.fontSize);
        if (Number.isFinite(fontSize) && fontSize === 0) {
          return true;
        }
        if (style.color === "transparent" || style.color === "rgba(0, 0, 0, 0)") {
          return true;
        }
        const clip = String(style.clip || "").replace(/\s+/g, " ").trim();
        if (clip === "rect(0px, 0px, 0px, 0px)" || clip === "rect(0, 0, 0, 0)") {
          return true;
        }
        if (style.clipPath && /inset\(\s*(?:50%|100%)/i.test(String(style.clipPath))) {
          return true;
        }
        const textIndent = Number.parseFloat(style.textIndent);
        if (Number.isFinite(textIndent) && Math.abs(textIndent) >= 999) {
          return true;
        }
        if (style.position === "absolute" || style.position === "fixed") {
          const top = Number.parseFloat(style.top);
          const left = Number.parseFloat(style.left);
          if (
            (Number.isFinite(top) && Math.abs(top) >= 1000) ||
            (Number.isFinite(left) && Math.abs(left) >= 1000)
          ) {
            return true;
          }
        }
        if (
          style.overflow === "hidden" ||
          style.overflowX === "hidden" ||
          style.overflowY === "hidden"
        ) {
          for (const dim of [style.width, style.height, style.maxWidth, style.maxHeight]) {
            const val = Number.parseFloat(dim);
            if (Number.isFinite(val) && val <= 1) {
              return true;
            }
          }
        }
      }
    }
    return false;
  }

  function hasHiddenAncestorWithin(node, stopEl) {
    let cur = node;
    while (cur && cur !== stopEl) {
      if (isElementCssHidden(cur)) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function extractVisibleText(node, stopEl) {
    if (!node || hasHiddenAncestorWithin(node, stopEl)) {
      return "";
    }
    const parts = [];
    const visit = (cur) => {
      if (cur.childNodes && typeof cur.childNodes.length === "number" && cur.childNodes.length > 0) {
        for (const child of cur.childNodes) {
          if (child.nodeType === 3) {
            if (child.nodeValue) {
              parts.push(child.nodeValue);
            }
          } else if (child.nodeType === 1 && !isElementCssHidden(child)) {
            visit(child);
          }
        }
      } else {
        if (cur.ownText) {
          parts.push(cur.ownText);
        }
        if (cur.children && cur.children.length > 0) {
          for (const child of cur.children) {
            if (!isElementCssHidden(child)) {
              visit(child);
            }
          }
        }
      }
    };
    visit(node);
    return cleanText(parts.join(" "));
  }

  function isNoiseLine(text) {
    const lower = text.toLowerCase();
    if (!lower) return true;
    if (UI_NOISE_EXACT.has(lower)) return true;
    if (isObfuscatedDecoyLine(text)) return true;
    if (/^\d+\s*(comments?|shares?|reactions?|likes?|views?)$/i.test(lower)) return true;
    if (/^[\d.,kmb]+$/i.test(lower)) return true;
    return false;
  }

  function appendUnique(list, seen, value, maxItems) {
    const cleaned = cleanText(value);
    if (!cleaned || seen.has(cleaned) || list.length >= maxItems) {
      return;
    }
    seen.add(cleaned);
    list.push(cleaned);
  }

  /**
   * Extracts structured text and metadata from a top-level Facebook post container.
   */
  function extractPostData(postEl) {
    if (!postEl || typeof postEl.querySelectorAll !== "function") {
      return {
        author: "",
        context: "",
        text: "",
        links: [],
        mediaAlt: [],
        fingerprint: hashText(""),
        hasContent: false
      };
    }

    const primaryArticle =
      typeof postEl.matches === "function" && postEl.matches('[role="article"]')
        ? postEl
        : postEl.querySelector('[role="article"]') || postEl;

    let author = "";
    const headingNodes = postEl.querySelectorAll("h2, h3, h4, strong");
    for (const node of headingNodes) {
      if (isInNestedComment(node, postEl, primaryArticle)) continue;
      const candidate = extractVisibleText(node, postEl);
      if (candidate && candidate.length >= 2 && !isNoiseLine(candidate)) {
        author = candidate.slice(0, 120);
        break;
      }
    }

    const contextParts = [];
    const contextSeen = new Set();
    if (author) contextSeen.add(author);

    const headerCandidates = postEl.querySelectorAll(
      '[data-ad-rendering-role="meta"], span, a[aria-label]'
    );
    for (const node of headerCandidates) {
      if (isInNestedComment(node, postEl, primaryArticle)) continue;
      if (isInsideActionButton(node, postEl)) continue;
      const val = extractVisibleText(node, postEl);
      if (!val || val.length > 90 || isNoiseLine(val)) continue;
      if (/sponsored|suggested for you|follow|join|shared a|updated|reposted/i.test(val)) {
        appendUnique(contextParts, contextSeen, val, 3);
      }
    }

    const textParts = [];
    const textSeen = new Set();
    if (author) textSeen.add(author);
    for (const ctx of contextParts) textSeen.add(ctx);

    const messageNodes = postEl.querySelectorAll(
      '[data-ad-preview="message"], [data-ad-comet-preview="message"]'
    );
    for (const node of messageNodes) {
      if (isInNestedComment(node, postEl, primaryArticle)) continue;
      const val = extractVisibleText(node, postEl);
      if (val && !isNoiseLine(val)) {
        appendUnique(textParts, textSeen, val, 20);
      }
    }

    const dirAutoNodes = postEl.querySelectorAll('[dir="auto"]');
    for (const node of dirAutoNodes) {
      if (isInNestedComment(node, postEl, primaryArticle)) continue;
      if (isInsideActionButton(node, postEl)) continue;
      const val = extractVisibleText(node, postEl);
      if (!val || val.length < 4 || isNoiseLine(val)) continue;
      // Avoid duplicating text already captured by a message parent.
      const alreadyCovered = textParts.some((existing) => existing.includes(val));
      if (!alreadyCovered) {
        appendUnique(textParts, textSeen, val, 20);
      }
    }

    const links = [];
    const linkSeen = new Set();
    const anchorNodes = postEl.querySelectorAll("a[href]");
    for (const anchor of anchorNodes) {
      if (isInNestedComment(anchor, postEl, primaryArticle)) continue;
      const href = typeof anchor.getAttribute === "function" ? anchor.getAttribute("href") : anchor.href;
      const decoded = decodeFacebookRedirectUrl(href);
      if (decoded) {
        appendUnique(links, linkSeen, decoded, 3);
      }
    }

    const mediaAlt = [];
    const altSeen = new Set();
    const imgNodes = postEl.querySelectorAll("img[alt]");
    for (const img of imgNodes) {
      if (isInNestedComment(img, postEl, primaryArticle)) continue;
      const alt = cleanText(typeof img.getAttribute === "function" ? img.getAttribute("alt") : img.alt);
      if (!alt || alt.length < 6) continue;
      if (IMAGE_NOISE_EXACT.has(alt.toLowerCase())) continue;
      if (author && alt === author) continue;
      appendUnique(mediaAlt, altSeen, alt, 3);
    }

    const context = contextParts.join(" · ");
    const text = textParts.join("\n").trim();
    const combinedLength =
      author.length + context.length + text.length + links.join("").length + mediaAlt.join("").length;

    const fingerprintInput = [
      author,
      context,
      text.slice(0, 600),
      links.join("|"),
      mediaAlt.join("|")
    ]
      .join("::")
      .toLowerCase();

    return {
      author,
      context,
      text,
      links,
      mediaAlt,
      fingerprint: hashText(fingerprintInput),
      hasContent: combinedLength >= 12
    };
  }

  rootScope.FBCleanExtractor = {
    hashText,
    decodeFacebookRedirectUrl,
    findPostElements,
    extractPostData,
    isPeopleYouMayKnowElement,
    findPeopleYouMayKnowElements,
    extractPeopleYouMayKnowData
  };
})(globalThis);
