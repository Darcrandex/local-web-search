# local-web-search

A [Codex](https://openai.com/codex) skill that searches the web by driving a **local Chromium browser** via Playwright. It scrapes the top results from DuckDuckGo, Google, and Bing in parallel — no cloud search API involved, so queries and rendered pages stay on your machine.

## Features

- **4 search engines**: DuckDuckGo Lite (default first), DuckDuckGo, Google, Bing - each independently timed and triaged.
- **CAPTCHA detection**: per-engine status (`ok` / `blocked` / `empty` / `error`) so the agent knows when to ask a human.
- **Stealth injection**: overrides `navigator.webdriver`, `plugins`, `languages` to reduce bot detection.
- **Persistent browser profile**: reuses cookies/localStorage across runs (`.browser-profile` dir) so the browser looks like a returning user.
- **HTTP fallback** (auto): when all browser engines fail, falls back to `fetch()` + HTML parse (Bing first, DDG Lite second) - no browser needed.
- **Cross-verification workflow**: SKILL.md instructs the agent to deduplicate, flag multi-engine hits as higher-confidence, and mark single-engine claims explicitly.
- **No API keys**: just Node.js + Playwright.

## Requirements

- Node.js (any modern version)
- Playwright + Chromium
npx playwright install chromium
```

If Playwright is already installed in your project, that works too — `search.js` resolves it from the local `node_modules` first, then falls back to the global install.

## Installation


Paste the one-liner below to any agent (or run it directly) to install this skill into your Codex skills directory. A full agent-facing install prompt is in [INSTALL.md](INSTALL.md).

### Option 1: Codex skill directory

```bash
git clone https://github.com/Darcrandex/local-web-search.git ~/.codex/skills/local-web-search
```

On Windows, the equivalent path is %USERPROFILE%\.codex\skills\local-web-search.

### Option 2: Link into a project

```bash
git clone https://github.com/Darcrandex/local-web-search.git
ln -s "$(pwd)/local-web-search" ~/.codex/skills/local-web-search   # or: mklink /D
```

## Usage

From the skill root directory:

```bash
node scripts/search.js "your query here"
```

Options:

| Flag | Default | Description |
|---|---|---|
| `--visible` | off | Show the browser window (useful for solving CAPTCHAs manually) |
| `--timeout` | 30000 | Per-engine timeout in ms |
| `--max` | 10 | Max results per engine |
| `--lite` / `--no-lite` | on | Enable/disable DuckDuckGo Lite as first engine |
| `--http` / `--no-http` | on | Enable/disable HTTP fallback when all browser engines fail |
| `--no-profile` | off | Disable persistent browser profile |

```json
{
  "query": "playwright web scraping",
  "timestamp": "2026-08-29T07:16:19.603Z",
  "engines": {
    "ddg":    { "label": "DuckDuckGo", "status": "blocked", "results": [], "searchUrl": "https://duckduckgo.com/?q=..." },
    "google": { "label": "Google",     "status": "blocked", "results": [], "searchUrl": "https://www.google.com/search?q=..." },
    "bing":   { "label": "Bing",       "status": "ok",      "results": [
      { "rank": 1, "title": "playwright.dev", "url": "https://playwright.dev/", "snippet": "..." }
    ], "searchUrl": "https://www.bing.com/search?q=..." }
  }
}
```

A full annotated sample is in [`references/example-output.json`](references/example-output.json).

## How the agent uses it

When the skill is active, the agent:

1. Runs `node scripts/search.js "<query>"` and reads the JSON.
2. Triages engine statuses (blocked → re-run with `--visible`; empty → try a different query; all ok → cross-reference).
3. Produces a structured summary: key findings with source URLs, consensus across engines, single-source claims flagged as lower-confidence, and a flat source list.

See [SKILL.md](SKILL.md) for the full workflow, error-handling table, and troubleshooting notes.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Cannot find playwright` | `npm install -g playwright && npx playwright install chromium` |
| All engines `error` (timeout) | Increase `--timeout` to 60000; check network |
| All engines `blocked` (CAPTCHA) | Re-run with `--visible` and solve the CAPTCHA manually |
| Engine `empty` | Try a different query phrasing or engine |
| 0 results across all engines | Search engines changed their HTML — inspect the DOM and update the `ENGINES` selectors in `scripts/search.js` |

## Project layout

```
local-web-search/
+-- SKILL.md                    # Skill definition: workflow, triage rules, error handling
+-- README.md                   # This file
+-- INSTALL.md                  # Agent-facing one-paste install prompt
+-- LICENSE
+-- .gitignore
+-- agents/
|   +-- openai.yaml             # Codex UI display metadata
+-- scripts/
|   +-- search.js               # Core script (Playwright driver)
+-- references/
|   +-- example-output.json     # Annotated sample of the JSON output
```


## License

MIT — see [LICENSE](LICENSE).
