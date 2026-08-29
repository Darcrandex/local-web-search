---
name: local-web-search
description: Search the web using Playwright to drive a local browser (DuckDuckGo, Google, Bing), scrape the top results from multiple engines, and pass the collected content to the agent for summarization. No cloud search API needed, keeping queries and rendered pages local. Use when the user wants a web search, research, or fact-checking done through a real browser rather than the default cloud search API.
---

# Local Web Search

Search the web by driving a local browser via Playwright, scrape the top results from multiple search engines, and let the agent synthesize a cross-verified summary. No third-party search API is involved, so queries and rendered pages stay on this machine.

## When to Use

- The user asks to "search the web", "look up", "research", or "find information about …" and prefers (or requires) a privacy-friendly, locally-rendered approach.
- The default `web_search` tool (cloud API) is unavailable, rate-limited, or the user wants cross-engine comparison for credibility.

When this skill is active for the current task, **do not call the `web_search` tool**. This skill is the sole search mechanism for the request — route all web lookups through `scripts/search.js` and synthesize from its JSON output.

Do **not** use this skill for:
- Reading a single known URL (just fetch it directly).
- Tasks that do not require live web results.

## Environment Setup (run once per session)

Before the first search, verify the Playwright environment:

```bash
node --version
npm ls -g playwright 2>/dev/null || npm ls playwright 2>/dev/null
npx playwright install chromium
```

If `playwright` is not found:

```bash
npm install -g playwright
npx playwright install chromium
```

> **Note:** If Chromium is already installed, skip the install step.

## Workflow

### Step 1 — Run the search script

Run from the skill root directory (the folder containing SKILL.md):

```bash
node scripts/search.js "你的查询词" --timeout 30000 --max 10
```

Options:

| Flag | Default | Description |
|---|---|---|
| `--timeout` | 30000 | Per-engine timeout in ms |
| `--max` | 10 | Max results per engine |
| `--visible` | off | Show the browser window (useful for CAPTCHA solving or debugging) |

The script outputs a single JSON object to stdout:

```json
{
  "query": "playwright web scraping",
  "timestamp": "2026-08-29T07:16:19.603Z",
  "engines": {
    "ddg": {
      "label": "DuckDuckGo",
      "status": "blocked",
      "results": [],
      "error": null,
      "blockedBy": "unexpected error",
      "searchUrl": "https://duckduckgo.com/?q=playwright%20web%20scraping"
    },
    "google": {
      "label": "Google",
      "status": "blocked",
      "results": [],
      "error": null,
      "blockedBy": "captcha",
      "searchUrl": "https://www.google.com/search?q=playwright%20web%20scraping&num=20"
    },
    "bing": {
      "label": "Bing",
      "status": "ok",
      "searchUrl": "https://www.bing.com/search?q=playwright%20web%20scraping",
      "results": [
        { "rank": 1, "title": "playwright.dev", "url": "https://playwright.dev/", "snippet": "..." },
        { "rank": 2, "title": "Qiita", "url": "https://qiita.com/...", "snippet": "..." }
      ],
      "error": null,
      "blockedBy": null
    }
  }
}
```

**Engine statuses:**

| Status | Meaning |
|---|---|
| `ok` | Results successfully extracted |
| `blocked` | CAPTCHA / anti-bot / error page detected |
| `empty` | Page loaded but no results could be extracted |
| `error` | Network / timeout / browser launch failure |

> **`searchUrl`** — the exact search URL the browser navigated to for that engine. Useful for re-running in a manual browser or debugging selector drift.

### Step 2 — Triage the results

Read the JSON and decide:

1. **All engines blocked or errored?** Re-run with `--visible` so the user can solve a CAPTCHA, or try a different query phrasing.
2. **Some engines ok, some failed?** Proceed with the available engines and note which ones were excluded in the summary.
3. **At least 2 engines returned results?** Cross-reference:
   - Deduplicate by URL.
   - Flag sources that appear in 2+ engines (higher credibility).
   - Flag single-engine-only sources (lower confidence, verify before citing).
4. **Only 1 engine returned results?** Use it but explicitly warn the user that cross-verification was not possible.

### Step 3 — Summarize

Produce a structured summary in the user's language:

- **Key findings** — the 3–5 most important facts, each tagged with its source URL.
- **Consensus** — what multiple engines agree on (high confidence).
- **Disagreements / single-source claims** — what only one engine reported (lower confidence, mark explicitly).
- **Sources** — a flat list of all unique URLs with the engine(s) they came from.

Keep the summary concise. Cite URLs inline. Do not fabricate details that are not present in the scraped snippets or titles.

## Error Handling

| Symptom | Action |
|---|---|
| `browser_launch_failed` | Run `npx playwright install chromium` and retry. |
| All engines `error` (timeout) | Increase `--timeout` to 60000; check network connectivity. |
| All engines `blocked` | Re-run with `--visible`; ask the user to complete the CAPTCHA. |
| Engine `empty` | The page loaded but extraction found nothing. Try a different query or engine. |
| Script exits with code 2 | Missing query argument. |
| Script exits with code 1 (JSON on stderr) | Check the `hint` field for setup instructions. |

## Privacy Notes

- The browser runs locally; no search query or rendered page is sent to a cloud API.
- The target websites (DuckDuckGo, Google, Bing) do see the request, as with any normal browser visit.
- DuckDuckGo is the privacy-first engine and is tried first.

## Troubleshooting

- **Chromium not found:** `npx playwright install chromium`
- **Slow on first run:** The browser binary may still be downloading.
- **CAPTCHA loops:** Use `--visible`, let the user solve it manually.
- **Selector drift:** Search engines change their HTML. If extraction returns 0 results across all engines, open the search URL in a browser, inspect the DOM, and update the `ENGINES` array selectors in `scripts/search.js`.
- **Bing tracking URLs:** The script automatically decodes Bing's `bing.com/ck/a?...` redirect URLs to the real destination.

Run from the skill root directory (the folder containing SKILL.md):
