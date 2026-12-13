import test from "node:test";
import assert from "node:assert/strict";
import "../src/lib/extractor.js";

const {
  decodeFacebookRedirectUrl,
  findPostElements,
  extractPostData,
  findPeopleYouMayKnowElements,
  extractPeopleYouMayKnowData
} = globalThis.FBCleanExtractor;

/**
 * Lightweight mock DOM element supporting the CSS selectors used by extractor.js.
 */
class MockElement {
  constructor(tagName, attrs = {}, children = [], ownText = "") {
    this.tagName = tagName.toUpperCase();
    this.attrs = { ...attrs };
    this.children = [];
    this.parentElement = null;
    this.ownText = ownText;
    for (const child of children) {
      this.appendChild(child);
    }
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name)
      ? String(this.attrs[name])
      : null;
  }

  get textContent() {
    let out = this.ownText || "";
    for (const child of this.children) {
      out += (out ? " " : "") + child.textContent;
    }
    return out;
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matches(selectorList) {
    const parts = selectorList.split(",").map((s) => s.trim()).filter(Boolean);
    return parts.some((sel) => this._matchesSingle(sel));
  }

  _matchesSingle(selector) {
    // Support descendant combinator like `[role="main"] [role="article"]`
    const tokens = selector.split(/\s+/).filter(Boolean);
    if (tokens.length > 1) {
      const last = tokens[tokens.length - 1];
      if (!this._matchesCompound(last)) return false;
      let cur = this.parentElement;
      let idx = tokens.length - 2;
      while (cur && idx >= 0) {
        if (cur._matchesCompound(tokens[idx])) {
          idx -= 1;
        }
        cur = cur.parentElement;
      }
      return idx < 0;
    }
    return this._matchesCompound(selector);
  }

  _matchesCompound(compound) {
    let rest = compound;
    const tagMatch = rest.match(/^[a-z0-9]+/i);
    if (tagMatch) {
      if (this.tagName !== tagMatch[0].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    const attrRegex = /\[([^\]=^]+)(\^?=)?"?([^"\]]*)"?\]|\[([^\]]+)\]/g;
    let m;
    while ((m = attrRegex.exec(rest)) !== null) {
      if (m[4]) {
        if (this.getAttribute(m[4]) === null) return false;
      } else {
        const key = m[1];
        const op = m[2];
        const val = m[3];
        const actual = this.getAttribute(key);
        if (actual === null) return false;
        if (op === "^=") {
          if (!actual.startsWith(val)) return false;
        } else if (op === "=") {
          if (actual !== val) return false;
        }
      }
    }
    return true;
  }

  closest(selectorList) {
    let cur = this;
    while (cur) {
      if (cur.matches(selectorList)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selectorList) {
    const results = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.matches(selectorList)) {
          results.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return results;
  }

  querySelector(selectorList) {
    return this.querySelectorAll(selectorList)[0] || null;
  }
}

function el(tag, attrs, children, text) {
  return new MockElement(tag, attrs, children, text);
}

test("decodeFacebookRedirectUrl unwraps l.facebook.com links and drops internal links", () => {
  assert.equal(
    decodeFacebookRedirectUrl(
      "https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.org%2Fnews%2Fstory&h=abc"
    ),
    "example.org/news/story"
  );
  assert.equal(decodeFacebookRedirectUrl("https://www.facebook.com/groups/123"), "");
  assert.equal(decodeFacebookRedirectUrl("#"), "");
});

test("findPostElements ignores dialogs, nested comments, and deduplicates wrappers", () => {
  const commentArticle = el("div", { role: "article" }, [
    el("div", { dir: "auto" }, [], "This is a nested comment that must not be treated as a post")
  ]);

  const postArticle = el("div", { role: "article" }, [
    el("h3", {}, [], "Jane Doe"),
    el("div", { "data-ad-preview": "message" }, [], "Just finished building a new telescope mount!"),
    commentArticle
  ]);

  const feedUnit = el("div", { "data-pagelet": "FeedUnit_0" }, [postArticle]);
  const feedRow = el("div", {}, [feedUnit]);

  const composerRow = el("div", {}, [
    el("div", { role: "textbox" }, [], "What's on your mind?")
  ]);

  const dialogArticle = el("div", { role: "dialog" }, [
    el("div", { role: "article" }, [
      el("h3", {}, [], "Modal Post"),
      el("div", { dir: "auto" }, [], "Inside dialog modal")
    ])
  ]);

  const root = el("div", {}, [
    el("div", { role: "main" }, [
      el("div", { role: "feed" }, [composerRow, feedRow]),
      dialogArticle
    ])
  ]);

  const found = findPostElements(root);
  assert.equal(found.length, 1);
  assert.equal(found[0], feedRow);
});

test("extractPostData extracts author, post text, external links, and excludes comment text", () => {
  const commentArticle = el("div", { role: "article" }, [
    el("h4", {}, [], "Commenter Bob"),
    el("div", { dir: "auto" }, [], "Buy crypto coins now in this spam comment!")
  ]);

  const postEl = el("div", { "data-pagelet": "FeedUnit_1" }, [
    el("div", { role: "article" }, [
      el("h3", {}, [], "Linux Journal"),
      el("div", {}, [el("span", {}, [], "Suggested for you")]),
      el("div", { "data-ad-preview": "message" }, [], "Kernel 6.14 brings major AMD Radeon improvements."),
      el("a", { href: "https://l.facebook.com/l.php?u=https%3A%2F%2Fkernel.org%2Frelease" }, [], "Read more"),
      el("img", { alt: "Linux penguin mascot illustration" }),
      el("div", { role: "button" }, [el("span", { dir: "auto" }, [], "Like")]),
      commentArticle
    ])
  ]);

  const data = extractPostData(postEl);
  assert.equal(data.author, "Linux Journal");
  assert.match(data.context, /Suggested for you/);
  assert.match(data.text, /Kernel 6\.14 brings major AMD Radeon improvements/);
  assert.doesNotMatch(data.text, /spam comment/);
  assert.doesNotMatch(data.text, /^Like$/m);
  assert.deepEqual(data.links, ["kernel.org/release"]);
  assert.deepEqual(data.mediaAlt, ["Linux penguin mascot illustration"]);
  assert.equal(data.hasContent, true);
  assert.equal(typeof data.fingerprint, "string");
  assert.equal(data.fingerprint.length, 8);
});

test("findPeopleYouMayKnowElements detects Swedish PYMK card and extracts names", () => {
  const pymkCard = el("div", { "data-pagelet": "FeedUnit_2" }, [
    el("div", {}, [
      el("span", {}, [], "Personer du kanske känner"),
      el("div", {}, [
        el("a", { href: "/profile.php?id=1" }, [], "Robert Friberg"),
        el("div", { role: "button" }, [el("span", {}, [], "Lägg till vän")]),
        el("a", { href: "/profile.php?id=2" }, [], "Hanna Mattsson"),
        el("div", { role: "button" }, [el("span", {}, [], "Lägg till vän")])
      ]),
      el("a", { href: "/friends/" }, [], "Visa alla")
    ])
  ]);

  const root = el("div", {}, [
    el("div", { role: "main" }, [
      el("div", { role: "feed" }, [pymkCard])
    ])
  ]);

  const found = findPeopleYouMayKnowElements(root);
  assert.equal(found.length, 1);
  assert.equal(found[0], pymkCard);

  const data = extractPeopleYouMayKnowData(found[0]);
  assert.equal(data.author, "Personer du kanske känner");
  assert.equal(data.context, "Friend suggestions");
  assert.match(data.text, /Robert Friberg/);
  assert.match(data.text, /Hanna Mattsson/);
  assert.doesNotMatch(data.text, /Lägg till vän/);
  assert.doesNotMatch(data.text, /Visa alla/);
  assert.equal(data.hasContent, true);
});

test("findPeopleYouMayKnowElements detects English PYMK direct feed child without role=article", () => {
  const pymkChild = el("div", {}, [
    el("h3", {}, [], "People you may know"),
    el("div", {}, [
      el("a", { href: "/user1" }, [], "Alice Smith"),
      el("button", {}, [], "Add friend")
    ])
  ]);

  const root = el("div", {}, [
    el("div", { role: "main" }, [
      el("div", { role: "feed" }, [pymkChild])
    ])
  ]);

  const found = findPeopleYouMayKnowElements(root);
  assert.equal(found.length, 1);
  assert.equal(found[0], pymkChild);
});

test("findPeopleYouMayKnowElements fallback isolates PYMK inside role=main outside role=feed", () => {
  const pymkShelf = el("div", {}, [
    el("span", {}, [], "People you may know"),
    el("div", {}, [
      el("a", { href: "/user2" }, [], "Bob Jones"),
      el("div", { role: "button", "aria-label": "Add friend" }, [], "Add friend")
    ])
  ]);
  const singleChildWrapper = el("div", {}, [pymkShelf]);
  const main = el("div", { role: "main" }, [
    singleChildWrapper,
    el("div", { role: "feed" }, [])
  ]);
  const root = el("div", {}, [main]);

  const found = findPeopleYouMayKnowElements(root);
  assert.equal(found.length, 1);
  assert.equal(found[0], singleChildWrapper);
  assert.notEqual(found[0], main);
});

test("findPeopleYouMayKnowElements ignores normal post mentioning PYMK and skips /friends page", () => {
  const normalPost = el("div", { "data-pagelet": "FeedUnit_3" }, [
    el("div", { role: "article" }, [
      el("h3", {}, [], "Friend Name"),
      el("div", { "data-ad-preview": "message" }, [
        el("span", {}, [], "Personer du kanske känner")
      ]),
      el("a", { href: "/friends/" }, [], "Check friends")
    ])
  ]);

  const pymkCard = el("div", {}, [
    el("span", {}, [], "Personer du kanske känner"),
    el("button", {}, [], "Lägg till vän")
  ]);

  const root = el("div", {}, [
    el("div", { role: "main" }, [
      el("div", { role: "feed" }, [normalPost, pymkCard])
    ])
  ]);

  const found = findPeopleYouMayKnowElements(root);
  assert.equal(found.length, 1);
  assert.equal(found[0], pymkCard);

  root.location = { pathname: "/friends" };
  assert.deepEqual(findPeopleYouMayKnowElements(root), []);
});

test("extractPostData ignores hidden decoy spans, style/script/svg, and obfuscated tokens", () => {
  const prevGetComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = (node) => node.attrs._style || {};

  try {
    const postEl = el("div", { "data-pagelet": "FeedUnit_4" }, [
      el("div", { role: "article" }, [
        el("h3", {}, [
          el("span", {}, [], "Old Computer Club"),
          el("span", { _style: { display: "none" } }, [], "DecoyAuthor")
        ]),
        el("div", { "data-ad-preview": "message" }, [
          el("span", {}, [], "Restoring a Commodore 64 today."),
          el("span", { "aria-hidden": "true" }, [], "FvfqaKk31.com"),
          el("span", { hidden: "" }, [], "Hidden attr text"),
          el("span", { _style: { opacity: "0" } }, [], "Facebook"),
          el("span", { _style: { fontSize: "0px" } }, [], "ZeroFontDecoy"),
          el("span", { _style: { position: "absolute", top: "-9999px" } }, [], "OffscreenDecoy"),
          el("span", { _style: { overflow: "hidden", width: "0px" } }, [], "ZeroWidthDecoy"),
          el("style", {}, [], ".css-decoy { color: red; }"),
          el("script", {}, [], "window.decoy = 1;"),
          el("svg", {}, [], "SvgDecoy")
        ]),
        el("div", { dir: "auto" }, [], "omA3QAguSdHtitdDPr6o3mjfioaoqPF47bJiqk8D2vFbEyROsP9kmg0Pl0bbLL"),
        el("div", { dir: "auto" }, [], "Facebook")
      ])
    ]);

    const data = extractPostData(postEl);
    assert.equal(data.author, "Old Computer Club");
    assert.match(data.text, /Restoring a Commodore 64 today\./);
    assert.doesNotMatch(data.text, /FvfqaKk31\.com/);
    assert.doesNotMatch(data.text, /Hidden attr text/);
    assert.doesNotMatch(data.text, /ZeroFontDecoy/);
    assert.doesNotMatch(data.text, /OffscreenDecoy/);
    assert.doesNotMatch(data.text, /ZeroWidthDecoy/);
    assert.doesNotMatch(data.text, /css-decoy/);
    assert.doesNotMatch(data.text, /window\.decoy/);
    assert.doesNotMatch(data.text, /SvgDecoy/);
    assert.doesNotMatch(data.text, /omA3QAguSdHtitdDPr6o3/);
    assert.doesNotMatch(data.text, /\bFacebook\b/);
  } finally {
    globalThis.getComputedStyle = prevGetComputedStyle;
  }
});

test("extractPostData produces identical fingerprint when postEl itself has display: none", () => {
  const prevGetComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = (node) => node.attrs._style || {};

  try {
    const postEl = el("div", { "data-pagelet": "FeedUnit_5" }, [
      el("div", { role: "article" }, [
        el("h3", {}, [], "Upsala-Lenna Jernväg"),
        el("div", { "data-ad-preview": "message" }, [], "Next weekend steam train departs at 10:00.")
      ])
    ]);

    const visibleData = extractPostData(postEl);
    postEl.attrs._style = { display: "none" };
    const hiddenData = extractPostData(postEl);

    assert.equal(hiddenData.author, visibleData.author);
    assert.equal(hiddenData.text, visibleData.text);
    assert.equal(hiddenData.fingerprint, visibleData.fingerprint);
  } finally {
    globalThis.getComputedStyle = prevGetComputedStyle;
  }
});

test("extractPeopleYouMayKnowData excludes Facebook decoy text and hidden nodes", () => {
  const pymkCard = el("div", { "data-pagelet": "FeedUnit_6" }, [
    el("span", {}, [], "Personer du kanske känner"),
    el("a", { href: "/facebook", "aria-hidden": "true" }, [], "Facebook"),
    el("a", { href: "/profile.php?id=1" }, [], "Facebook"),
    el("a", { href: "/profile.php?id=2" }, [], "Hanna Mattsson"),
    el("button", {}, [], "Lägg till vän")
  ]);

  const data = extractPeopleYouMayKnowData(pymkCard);
  assert.equal(data.text, "Hanna Mattsson");
});
