# FBClean

A zero-build Firefox Manifest V3 WebExtension that hides Facebook feed posts you do not want to see using local or cloud AI models.

| Settings & filter rules | Review & unhide hidden posts |
| :---: | :---: |
| ![FBClean settings and filter rules](docs/screenshot-settings.png) | ![FBClean hidden posts inspector](docs/screenshot-hidden.png) |

## How to Use

1. **Set your filter rules and AI provider:** Open the FBClean toolbar icon, describe in plain language what posts to hide or keep, pick a **Provider Preset** (local Ollama, Gemini, Claude, or OpenAI), and click **Save & Apply**.
2. **Keep favorite pages or brands:** Add comma-separated authors, brands, or keywords to **Always allow** so they always stay visible without calling the AI.
3. **Hide friend suggestions:** Leave **Hide "People you may know" cards** checked to hide "People you may know" / "Personer du kanske känner" carousels automatically.
4. **Inspect what was hidden:** Click the **Hidden ▾** card to browse everything hidden during your session, click **Show full text ▾** to read the complete post, toggle **Peek on page** to view hidden items dimmed inline on Facebook, or click **↗** to open a larger full-tab view.
5. **Correct mistakes (Unhide vs Allow):**
   - **Unhide** restores a post and lets you add an optional note (e.g., *"Local heritage railway"*) to teach the AI to keep similar posts in the future.
   - **Allow** immediately adds that specific author/brand to **Always allow** and restores its posts.
6. **Pause anytime:** Flip the switch in the top-right corner off to temporarily show everything again. FBClean only runs on `facebook.com` and does not affect any other websites.

## Features

- **Natural-language filtering rules**: Describe in plain English what to hide and what to keep.
- **"People you may know" hiding**: Automatically hides friend-suggestion carousels (e.g. "People you may know" / "Personer du kanske känner") locally with no AI call needed (toggleable in settings).
- **Hidden posts inspector & Peek mode**: Click the **Hidden** counter card in the popup to review hidden items and reasons, reveal individual posts, or toggle **Peek on page** to view hidden items dimmed inline on Facebook.
- **Show immediately, hide once classified**: Posts appear instantly while scrolling and collapse cleanly via CSS (`display: none`) when classified as `hide: true`—never mutating Facebook's React DOM tree.
- **Multiple AI backends**:
  - **Local Ollama** (AMD Radeon GPU / CPU, zero API cost)
  - **Google Gemini** (`gemini-2.5-flash-lite` via OpenAI-compatible endpoint)
  - **Anthropic Claude** (`claude-haiku-4-5` via native Messages API)
  - **OpenAI / any OpenAI-compatible endpoint**
- **Fail-open & cached**: Unparseable responses or transient errors never hide posts, and verdicts are cached in an LRU cache keyed by settings + post fingerprint.

## Load in Firefox

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on...**.
3. Select `/home/mattias/data11/fbclean/manifest.json`.
4. Click the **FBClean** toolbar icon (or **↗** to open settings in a full tab) to configure your rules and model.

To build an `.xpi` archive:

```bash
npm run package
```

## Model Setup

### Option 1: Local Ollama (Radeon 860M GPU)

Because Firefox WebExtensions send a `moz-extension://` `Origin` header, Ollama needs `OLLAMA_ORIGINS` configured so it does not return HTTP `403`.

1. Edit `/home/mattias/.config/systemd/user/ollama-gpu.service` and add under `[Service]`:

   ```ini
   Environment=OLLAMA_ORIGINS=moz-extension://*
   ```

2. Reload and start/restart the GPU service:

   ```bash
   systemctl --user daemon-reload
   systemctl --user restart ollama-gpu
   ```

   *(If starting manually instead of via systemd: `OLLAMA_ORIGINS="moz-extension://*" OLLAMA_IGPU_ENABLE=1 OLLAMA_VULKAN=1 ollama serve`)*

3. Recommended models already present on your machine (or fast alternatives):
   - `openbmb/minicpm5-2b` — very fast 2B local model (default preset)
   - `qwen3:14b` — higher accuracy (keep **Disable thinking tokens** checked so it responds quickly without `<think>` latency)

### Option 2: Google Gemini (Cheap Cloud API)

1. Select the **Gemini** preset (`https://generativelanguage.googleapis.com/v1beta/openai`, model `gemini-2.5-flash-lite`).
2. Paste your Google AI Studio API key.
3. Keep **Disable thinking tokens** checked for sub-second responses and minimal token usage.

### Option 3: Anthropic Claude (Cheap Cloud API)

1. Select the **Claude** preset (`Anthropic Messages`, `https://api.anthropic.com/v1`, model `claude-haiku-4-5`).
2. Paste your Anthropic API key (`sk-ant-...`).

## Development & Tests

Run the unit tests and syntax/manifest checks:

```bash
npm test
npm run check
```
