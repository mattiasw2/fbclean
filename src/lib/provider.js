import { normalizeSettings } from "./defaults.js";
import { buildSystemPrompt, buildUserMessage, parseVerdict } from "./prompt.js";

/**
 * Builds the chat completions or messages endpoint URL from a base URL and format.
 */
export function buildEndpointUrl(baseUrl, apiFormat) {
  const clean = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (apiFormat === "anthropic") {
    return clean.endsWith("/messages") ? clean : `${clean}/messages`;
  }
  return clean.endsWith("/chat/completions") ? clean : `${clean}/chat/completions`;
}

/**
 * Returns true when the URL points to localhost or a loopback address.
 */
export function isLocalUrl(urlStr) {
  try {
    const host = new URL(String(urlStr || "").trim()).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function extractOpenAIText(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text || ""))
      .join("");
  }
  return "";
}

function extractAnthropicText(data) {
  if (!Array.isArray(data?.content)) {
    return "";
  }
  return data.content
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
}

function extractErrorSnippet(bodyText) {
  const trimmed = String(bodyText || "").trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed);
    const msg = parsed?.error?.message || parsed?.message || parsed?.error;
    if (typeof msg === "string" && msg.trim()) {
      return msg.trim().slice(0, 200);
    }
  } catch {
    // Plain-text error body.
  }
  return trimmed.slice(0, 200);
}

function mapHttpError(status, bodyText, settings) {
  const local = isLocalUrl(settings.baseUrl);
  const snippet = extractErrorSnippet(bodyText);

  if (status === 403 && local) {
    return (
      'Ollama blocked the extension origin (403). Add Environment=OLLAMA_ORIGINS=moz-extension://* to your ollama-gpu.service (or start with OLLAMA_ORIGINS="moz-extension://*") and restart Ollama.'
    );
  }
  if (status === 401 || (status === 403 && !local)) {
    return `Authentication failed (${status}) — check your API key.${snippet ? ` (${snippet})` : ""}`;
  }
  if (status === 404) {
    return `Endpoint or model "${settings.model}" not found (404) — check Base URL and model name.`;
  }
  if (status === 429) {
    return `Rate limited or quota exceeded (429).${snippet ? ` (${snippet})` : ""}`;
  }
  return `Provider error (${status})${snippet ? `: ${snippet}` : ""}`;
}

async function sendRequest(url, headers, payload, timeoutMs, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Classifies a single post using the configured OpenAI-compatible or Anthropic provider.
 */
export async function classifyWithProvider(post, rawSettings, fetchImpl = globalThis.fetch) {
  const settings = normalizeSettings(rawSettings);

  if (!settings.baseUrl) {
    throw new Error("Base URL is required.");
  }
  if (!settings.model) {
    throw new Error("Model name is required.");
  }
  if (!settings.filterPrompt) {
    throw new Error("Filter rules prompt is empty.");
  }
  if (settings.apiFormat === "anthropic" && !settings.apiKey) {
    throw new Error("Anthropic Claude requires an API key.");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("Fetch API is unavailable in this environment.");
  }

  const endpoint = buildEndpointUrl(settings.baseUrl, settings.apiFormat);
  const systemPrompt = buildSystemPrompt(settings.filterPrompt, settings.keepFeedback);
  const userMessage = buildUserMessage(post);
  const startedAt = Date.now();

  let headers;
  let payload;

  if (settings.apiFormat === "anthropic") {
    headers = {
      "content-type": "application/json",
      "x-api-key": settings.apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true"
    };
    payload = {
      model: settings.model,
      max_tokens: 256,
      temperature: 0,
      system: systemPrompt,
      messages: [{ role: "user", content: userMessage }]
    };
  } else {
    headers = {
      "content-type": "application/json"
    };
    if (settings.apiKey) {
      headers.authorization = `Bearer ${settings.apiKey}`;
    }
    payload = {
      model: settings.model,
      temperature: 0,
      max_tokens: 256,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage }
      ]
    };
    if (settings.disableThinking) {
      payload.reasoning_effort = "none";
    }
  }

  let response;
  let bodyText = "";

  try {
    response = await sendRequest(endpoint, headers, payload, settings.timeoutMs, fetchImpl);
    if (!response.ok) {
      bodyText = await response.text();
      if (
        response.status === 400 &&
        settings.apiFormat === "openai" &&
        Object.prototype.hasOwnProperty.call(payload, "reasoning_effort") &&
        /reasoning_effort/i.test(bodyText)
      ) {
        const retryPayload = { ...payload };
        delete retryPayload.reasoning_effort;
        response = await sendRequest(endpoint, headers, retryPayload, settings.timeoutMs, fetchImpl);
        if (!response.ok) {
          bodyText = await response.text();
        }
      }
    }
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error(`Request timed out after ${settings.timeoutMs}ms.`);
    }
    if (isLocalUrl(settings.baseUrl)) {
      throw new Error(
        `Could not connect to local server at ${settings.baseUrl}. Start it (e.g. systemctl --user start ollama-gpu) and try again.`
      );
    }
    throw new Error(`Network error calling ${endpoint}: ${err?.message || String(err)}`);
  }

  if (!response.ok) {
    throw new Error(mapHttpError(response.status, bodyText, settings));
  }

  const data = await response.json();
  const rawText =
    settings.apiFormat === "anthropic" ? extractAnthropicText(data) : extractOpenAIText(data);
  const verdict = parseVerdict(rawText);

  return {
    hide: verdict.hide,
    reason: verdict.reason,
    latencyMs: Date.now() - startedAt,
    parseError: Boolean(verdict.parseError)
  };
}
