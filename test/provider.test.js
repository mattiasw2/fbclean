import test from "node:test";
import assert from "node:assert/strict";
import { buildEndpointUrl, classifyWithProvider, isLocalUrl } from "../src/lib/provider.js";

function makeJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    }
  };
}

test("buildEndpointUrl handles OpenAI and Anthropic suffixes", () => {
  assert.equal(
    buildEndpointUrl("http://localhost:11434/v1/", "openai"),
    "http://localhost:11434/v1/chat/completions"
  );
  assert.equal(
    buildEndpointUrl("http://localhost:11434/v1/chat/completions", "openai"),
    "http://localhost:11434/v1/chat/completions"
  );
  assert.equal(
    buildEndpointUrl("https://api.anthropic.com/v1", "anthropic"),
    "https://api.anthropic.com/v1/messages"
  );
  assert.equal(
    buildEndpointUrl("https://api.anthropic.com/v1/messages", "anthropic"),
    "https://api.anthropic.com/v1/messages"
  );
});

test("isLocalUrl identifies loopback hosts", () => {
  assert.equal(isLocalUrl("http://localhost:11434/v1"), true);
  assert.equal(isLocalUrl("http://127.0.0.1:8080/v1"), true);
  assert.equal(isLocalUrl("https://api.openai.com/v1"), false);
});

test("classifyWithProvider sends reasoning_effort=none and retries without it on 400", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    const parsed = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body: parsed });
    if (calls.length === 1) {
      return makeJsonResponse(400, {
        error: { message: "Unknown field: reasoning_effort" }
      });
    }
    return makeJsonResponse(200, {
      choices: [{ message: { content: '{"hide": true, "reason": "Clickbait ad"}' } }]
    });
  };

  const result = await classifyWithProvider(
    { author: "AdPage", text: "Buy now!" },
    {
      apiFormat: "openai",
      baseUrl: "http://localhost:11434/v1",
      model: "openbmb/minicpm5-2b",
      filterPrompt: "Hide ads",
      disableThinking: true
    },
    mockFetch
  );

  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.reasoning_effort, "none");
  assert.equal("reasoning_effort" in calls[1].body, false);
  assert.equal(result.hide, true);
  assert.equal(result.reason, "Clickbait ad");
});

test("classifyWithProvider formats Anthropic native Messages request", async () => {
  let captured = null;
  const mockFetch = async (url, init) => {
    captured = { url, headers: init.headers, body: JSON.parse(init.body) };
    return makeJsonResponse(200, {
      content: [{ type: "text", text: '{"hide": false, "reason": "Friend update"}' }]
    });
  };

  const result = await classifyWithProvider(
    { author: "Alice", text: "Baked sourdough bread today!" },
    {
      apiFormat: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-haiku-4-5",
      apiKey: "sk-ant-test",
      filterPrompt: "Hide ads"
    },
    mockFetch
  );

  assert.equal(captured.url, "https://api.anthropic.com/v1/messages");
  assert.equal(captured.headers["x-api-key"], "sk-ant-test");
  assert.equal(captured.headers["anthropic-version"], "2023-06-01");
  assert.equal(captured.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.match(captured.body.system, /Hide ads/);
  assert.equal(result.hide, false);
  assert.equal(result.reason, "Friend update");
});

test("classifyWithProvider forwards keepFeedback corrections in system prompt", async () => {
  let captured = null;
  const mockFetch = async (url, init) => {
    captured = JSON.parse(init.body);
    return makeJsonResponse(200, {
      choices: [{ message: { content: '{"hide": false, "reason": "Heritage railway update"}' } }]
    });
  };

  const result = await classifyWithProvider(
    { author: "Upsala-Lenna Jernväg", text: "Saturday steam train departure" },
    {
      apiFormat: "openai",
      baseUrl: "http://localhost:11434/v1",
      model: "openbmb/minicpm5-2b",
      filterPrompt: "Hide ads",
      keepFeedback: [
        {
          author: "Upsala-Lenna Jernväg",
          excerpt: "Timetable",
          aiReason: "Promo",
          userNote: "Local heritage railway"
        }
      ]
    },
    mockFetch
  );

  assert.match(captured.messages[0].content, /<user_corrections>/);
  assert.match(captured.messages[0].content, /Local heritage railway/);
  assert.equal(result.hide, false);
});

test("classifyWithProvider gives actionable OLLAMA_ORIGINS error on localhost 403", async () => {
  const mockFetch = async () => makeJsonResponse(403, "Forbidden");

  await assert.rejects(
    () =>
      classifyWithProvider(
        { author: "Bob", text: "Hello world!" },
        {
          apiFormat: "openai",
          baseUrl: "http://localhost:11434/v1",
          model: "openbmb/minicpm5-2b",
          filterPrompt: "Hide ads"
        },
        mockFetch
      ),
    /OLLAMA_ORIGINS/
  );
});
