import test from "node:test";
import assert from "node:assert/strict";
import { buildSystemPrompt, buildUserMessage, parseVerdict } from "../src/lib/prompt.js";

test("buildSystemPrompt embeds user preferences and JSON instruction", () => {
  const sys = buildSystemPrompt("Hide crypto promos and clickbait");
  assert.match(sys, /conservative Facebook feed filter/i);
  assert.match(sys, /<user_preferences>\s*Hide crypto promos and clickbait\s*<\/user_preferences>/);
  assert.match(sys, /Explicit keep\/allow preferences and exceptions take priority/i);
  assert.match(sys, /"hide"/);
});

test("buildSystemPrompt includes user_corrections block when keepFeedback is provided", () => {
  const sys = buildSystemPrompt("Hide ads", [
    {
      author: "Upsala-Lenna Jernväg",
      excerpt: "Summer steam train timetable",
      aiReason: "Promotional event",
      userNote: "Heritage railway I follow"
    }
  ]);
  assert.match(sys, /<user_corrections>/);
  assert.match(sys, /Upsala-Lenna Jernväg/);
  assert.match(sys, /Heritage railway I follow/);
});

test("buildUserMessage formats fields and truncates cleanly", () => {
  const msg = buildUserMessage(
    {
      author: "Tech Weekly",
      context: "Suggested for you",
      text: "A".repeat(400),
      links: ["example.com/article"],
      mediaAlt: ["Diagram of CPU pipeline"]
    },
    120
  );
  assert.ok(msg.startsWith("Author: Tech Weekly\nContext: Suggested for you\nText: "));
  assert.ok(msg.length <= 120);
  assert.ok(msg.endsWith("..."));
});

test("parseVerdict parses raw JSON verdict", () => {
  const res = parseVerdict('{"hide": true, "reason": "Crypto promo"}');
  assert.deepEqual(res, { hide: true, reason: "Crypto promo" });
});

test("parseVerdict strips <think> blocks and markdown fences", () => {
  const raw = `<think>Let me analyze this post carefully.</think>
\`\`\`json
{
  "hide": false,
  "reason": "Friend sharing hiking photos"
}
\`\`\``;
  const res = parseVerdict(raw);
  assert.deepEqual(res, { hide: false, reason: "Friend sharing hiking photos" });
});

test("parseVerdict handles string booleans and regex fallback", () => {
  const res = parseVerdict('Verdict: "hide": "true", "reason": "Clickbait headline"');
  assert.deepEqual(res, { hide: true, reason: "Clickbait headline" });
});

test("parseVerdict fails open on unparseable output", () => {
  const res = parseVerdict("I cannot decide whether to hide this post.");
  assert.equal(res.hide, false);
  assert.equal(res.parseError, true);
});
