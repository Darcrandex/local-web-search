/**
 * local-web-search - 本地浏览器搜索引擎结果抓取
 *
 * 用法:
 *   node search.js "查询词" [--visible] [--timeout 30000] [--max 10]
 *                       [--lite] [--http] [--no-profile]
 *
 * 环境变量:
 *   SEARCH_TIMEOUT   单引擎超时毫秒数 (默认 30000)
 *   SEARCH_MAX       每引擎最大结果数 (默认 10)
 */

"use strict";

const path = require("path");

// ---------------------------------------------------------------------------
// Resolve playwright (local or global)
// ---------------------------------------------------------------------------
function resolvePlaywright() {
  try { return require("playwright"); } catch (_) {}
  try {
    const { execSync } = require("child_process");
    const globalRoot = execSync("npm root -g", { encoding: "utf8" }).trim();
    return require(require("path").join(globalRoot, "playwright"));
  } catch (_) {}
  throw new Error("Cannot find playwright. Run: npm install -g playwright && npx playwright install chromium");
}
const { chromium } = resolvePlaywright();

// ---------------------------------------------------------------------------
// 解析命令行参数
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const args = {
    query: null,
    visible: false,
    lite: true,
    http: true,
    useProfile: true,
    timeout: parseInt(process.env.SEARCH_TIMEOUT || "30000", 10),
    max: parseInt(process.env.SEARCH_MAX || "10", 10),
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--visible") args.visible = true;
    else if (a === "--timeout") args.timeout = parseInt(argv[++i], 10);
    else if (a === "--max") args.max = parseInt(argv[++i], 10);
    else if (a === "--lite") args.lite = true;
    else if (a === "--no-lite") args.lite = false;
    else if (a === "--http") args.http = true;
    else if (a === "--no-http") args.http = false;
    else if (a === "--no-profile") args.useProfile = false;
    else if (!args.query && !a.startsWith("-")) args.query = a;
  }
  if (!args.query) {
    console.error("用法: node search.js <查询词> [--visible] [--timeout ms] [--max N] [--lite] [--http] [--no-profile]");
    process.exit(2);
  }
  return args;
}

// ---------------------------------------------------------------------------
// 解码 Bing 跟踪链接
// ---------------------------------------------------------------------------
function decodeBingUrl(href) {
  if (!href || !href.includes("bing.com/ck/a")) return href;
  const m = href.match(/u=a1([A-Za-z0-9+/=]+)/);
  if (m) {
    try {
      const decoded = Buffer.from(m[1], "base64").toString("utf-8");
      if (decoded.startsWith("http")) return decoded;
    } catch (_) {}
  }
  return href;
}

// ---------------------------------------------------------------------------
// Stealth 注入脚本 — 在页面加载前覆盖常见检测点
// ---------------------------------------------------------------------------
const STEALTH_SCRIPT = () => {
  Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  Object.defineProperty(navigator, "languages", { get: () => ["zh-CN", "en-US", "en"] });
  Object.defineProperty(navigator, "plugins", { get: () => [1, 2, 3, 4, 5] });
  window.chrome = window.chrome || { runtime: {} };
  if (!window.navigator.permissions) {
    Object.defineProperty(navigator, "permissions", {
      get: () => ({ query: (desc) => Promise.resolve({ state: "prompt" }) }),
    });
  }
};

// ---------------------------------------------------------------------------
// 随机延迟
// ---------------------------------------------------------------------------
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function randInt(min, max) { return min + Math.floor(Math.random() * (max - min + 1)); }

// ---------------------------------------------------------------------------
// 简易 HTML 结果提取（用于 HTTP 兜底）
// ---------------------------------------------------------------------------
function extractResultsFromHtml(html, maxN) {
  const results = [];
  const seen = new Set();

  // --- Bing 结构: <li class="b_algo"> ... <h2><a href="URL">Title</a></h2> ... <div class="b_caption"><p>Snippet</p></div> ---
  const bingBlocks = html.split(/<li\s+class="b_algo"/).slice(1);
  for (const block of bingBlocks) {
    if (results.length >= maxN) break;
    const h2m = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/);
    if (!h2m) continue;
    const href = h2m[1].trim();
    if (!/^https?:\/\//.test(href)) continue;
    if (/duckduckgo\.com|google\.(com|cn)/.test(href)) continue;
    let title = h2m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (!title || title.length < 3) continue;
    if (seen.has(href)) continue;
    let snippet = "";
    const capm = block.match(/<div\s+class="b_caption">[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/);
    if (capm) {
      snippet = capm[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#0183;/g, " · ").replace(/&ensp;/g, " ").replace(/\s+/g, " ").trim().slice(0, 500);
    }
    seen.add(href);
    results.push({ rank: results.length + 1, title: title.slice(0, 200), url: href, snippet });
  }

  // --- DDG Lite 结构: 简单的 <a href="URL">Title</a> 列表 ---
  if (results.length === 0) {
    const aRe = /<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = aRe.exec(html)) !== null && results.length < maxN) {
      const href = m[1].trim();
      if (!/^https?:\/\//.test(href)) continue;
      if (/duckduckgo\.com|google\.(com|cn)|bing\.com/.test(href)) continue;
      let text = m[2].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      if (!text || text.length < 5) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      results.push({ rank: results.length + 1, title: text.slice(0, 200), url: href, snippet: "" });
    }
  }

  return results;
}

// ---------------------------------------------------------------------------
// HTTP 兜底搜索 — 用 fetch 直接请求（Bing 优先，DDG Lite 备选）
// ---------------------------------------------------------------------------
async function httpFallbackSearch(query, args) {
  const sources = [
    {
      name: "bing_http",
      label: "Bing (HTTP fallback)",
      url: "https://www.bing.com/search?q=" + encodeURIComponent(query) + "&count=" + args.max,
    },
    {
      name: "ddg_lite_http",
      label: "DuckDuckGo Lite (HTTP fallback)",
      url: "https://duckduckgo.com/lite/?q=" + encodeURIComponent(query),
    },
  ];
  for (const src of sources) {
    const entry = {
      label: src.label,
      status: "ok",
      results: [],
      error: null,
      blockedBy: null,
      searchUrl: src.url,
    };
    try {
      const res = await fetch(src.url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml",
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        },
      });
      if (!res.ok) {
        entry.status = "error";
        entry.error = "HTTP " + res.status;
      } else {
        const html = await res.text();
        const bodyLower = html.slice(0, 3000).toLowerCase();
        const blockIndicators = ["captcha", "unusual traffic", "verify you are human", "access denied"];
        const blockedBy = blockIndicators.find((ind) => bodyLower.includes(ind));
        if (blockedBy) {
          entry.status = "blocked";
          entry.blockedBy = blockedBy;
        } else {
          entry.results = extractResultsFromHtml(html, args.max);
          if (entry.results.length === 0) entry.status = "empty";
        }
      }
    } catch (err) {
      entry.status = "error";
      entry.error = err.message.slice(0, 200);
    }
    if (entry.status === "ok" && entry.results.length > 0) {
      entry.name = src.name;
      return entry;
    }
  }
  return { label: "HTTP fallback (all failed)", status: "error", results: [], error: "All HTTP sources failed", blockedBy: null, searchUrl: null };
}

// ---------------------------------------------------------------------------
// 搜索引擎定义 (按优先级排序)
// ---------------------------------------------------------------------------
const ENGINES = [
  {
    name: "ddg_lite",
    label: "DuckDuckGo Lite",
    searchUrl: (q) => "https://duckduckgo.com/lite/?q=" + encodeURIComponent(q),
    decodeUrl: (url) => url,
    extract: (page) => page.evaluate((maxN) => {
      const results = [];
      const seen = new Set();
      const links = Array.from(document.querySelectorAll("a[href^='http']"));
      for (const a of links) {
        if (results.length >= maxN) break;
        const href = a.href;
        if (/duckduckgo\.com/.test(href)) continue;
        const text = a.innerText.trim();
        if (!text || text.length < 5) continue;
        if (seen.has(href)) continue;
        seen.add(href);
        results.push({ rank: results.length + 1, title: text.slice(0, 200), url: href, snippet: "" });
      }
      return results;
    }),
  },
  {
    name: "ddg",
    label: "DuckDuckGo",
    searchUrl: (q) => "https://duckduckgo.com/?q=" + encodeURIComponent(q),
    decodeUrl: (url) => url,
    extract: (page) => page.evaluate((maxN) => {
      const results = [];
      for (const sel of [".result", "article[data-result]", "div[data-testid='result']"]) {
        const items = Array.from(document.querySelectorAll(sel));
        for (const item of items) {
          if (results.length >= maxN) break;
          const a = item.querySelector("a[href^='http']");
          if (!a) continue;
          const href = a.href;
          if (href.includes("duckduckgo.com")) continue;
          const title = a.innerText.trim();
          if (!title || title.length < 3) continue;
          let snippet = "";
          const snipEl = item.querySelector(".result__snippet, .result__body, [data-testid='result-description']");
          if (snipEl) snippet = snipEl.innerText.trim().slice(0, 500);
          results.push({ rank: results.length + 1, title: title.slice(0, 200), url: href, snippet });
        }
        if (results.length > 0) break;
      }
      if (results.length === 0) {
        const links = Array.from(document.querySelectorAll("a[href^='http']"));
        const seen = new Set();
        for (const a of links) {
          if (results.length >= maxN) break;
          const href = a.href;
          const text = a.innerText.trim();
          if (!href || !text || seen.has(href)) continue;
          if (/duckduckgo\.com/.test(href)) continue;
          if (href.includes("#") || text.length < 5) continue;
          seen.add(href);
          results.push({ rank: results.length + 1, title: text.slice(0, 200), url: href, snippet: "" });
        }
      }
      return results;
    }),
  },
  {
    name: "google",
    label: "Google",
    searchUrl: (q) => "https://www.google.com/search?q=" + encodeURIComponent(q) + "&num=20",
    decodeUrl: (url) => url,
    extract: (page) => page.evaluate((maxN) => {
      const results = [];
      const groups = Array.from(document.querySelectorAll("div.g, div[data-hveid]"));
      for (const g of groups) {
        if (results.length >= maxN) break;
        const h3 = g.querySelector("h3");
        if (!h3) continue;
        const a = g.querySelector("a[href^='http']");
        if (!a) continue;
        const href = a.href;
        const title = h3.innerText.trim();
        if (!href || !title) continue;
        if (/google\.(com|cn)\/(preferences|setprefs)/.test(href)) continue;
        let snippet = "";
        for (const sel of ["div.VwiC3b", "span.aCOpNe", "div.IsZvec", "div[data-sncf]"]) {
          const s = g.querySelector(sel);
          if (s && s.innerText.trim().length > 10) { snippet = s.innerText.trim().slice(0, 500); break; }
        }
        results.push({ rank: results.length + 1, title, url: href, snippet });
      }
      if (results.length === 0) {
        const links = Array.from(document.querySelectorAll("a[href^='http']"));
        const seen = new Set();
        for (const a of links) {
          if (results.length >= maxN) break;
          const href = a.href;
          const text = a.innerText.trim();
          if (!href || !text || seen.has(href)) continue;
          if (/google\.(com|cn)\/(preferences|setprefs|maps)/.test(href)) continue;
          if (href.includes("#") || text.length < 5) continue;
          seen.add(href);
          results.push({ rank: results.length + 1, title: text.slice(0, 200), url: href, snippet: "" });
        }
      }
      return results;
    }),
  },
  {
    name: "bing",
    label: "Bing",
    searchUrl: (q) => "https://www.bing.com/search?q=" + encodeURIComponent(q) + "&count=20",
    decodeUrl: (url) => decodeBingUrl(url),
    extract: (page) => page.evaluate((maxN) => {
      const results = [];
      const groups = Array.from(document.querySelectorAll("li.b_algo, div.b_ans"));
      for (const g of groups) {
        if (results.length >= maxN) break;
        const h2 = g.querySelector("h2");
        if (!h2) continue;
        const a = g.querySelector("a[href^='http']");
        if (!a) continue;
        const href = a.href;
        const title = h2.innerText.trim();
        if (!href || !title) continue;
        if (/bing\.com\/(ck\/a|os)/.test(href)) continue;
        let snippet = "";
        for (const sel of [".b_caption p", ".b_lineclamp2", ".b_lineclamp3", ".b_lineclamp4", "p"]) {
          const s = g.querySelector(sel);
          if (s && s.innerText.trim().length > 10) { snippet = s.innerText.trim().slice(0, 500); break; }
        }
        if (!snippet) {
          const fullText = g.textContent || "";
          const lines = fullText.split("\n").map(l => l.trim()).filter(l => l.length > 15);
          for (const line of lines.slice(2)) {
            if (line.length > 20 && !/^https?:\/\//.test(line) && !/^\w+\.\w+/.test(line)) {
              snippet = line.slice(0, 500);
              break;
            }
          }
        }
        results.push({ rank: results.length + 1, title, url: href, snippet });
      }
      if (results.length === 0) {
        const links = Array.from(document.querySelectorAll("a[href^='http']"));
        const seen = new Set();
        for (const a of links) {
          if (results.length >= maxN) break;
          const href = a.href;
          const text = a.innerText.trim();
          if (!href || !text || seen.has(href)) continue;
          if (/bing\.com\/(ck\/a|os)/.test(href)) continue;
          if (href.includes("#") || text.length < 5) continue;
          seen.add(href);
          results.push({ rank: results.length + 1, title: text.slice(0, 200), url: href, snippet: "" });
        }
      }
      return results;
    }),
  },
];

// ---------------------------------------------------------------------------
// 检测页面是否出现反爬/验证码/错误
// ---------------------------------------------------------------------------
async function detectBlock(page) {
  try {
    const bodyText = (await page.textContent("body", { timeout: 3000 })).toLowerCase().slice(0, 3000);
    const indicators = [
      "unusual traffic",
      "enable javascript and cookies",
      "captcha",
      "recaptcha",
      "verify you are human",
      "press and hold",
      "请选择验证",
      "人机验证",
      "访问验证",
      "not a robot",
      "security check",
      "please verify",
      "error getting results",
      "if this persists",
      "unexpected error",
    ];
    for (const ind of indicators) {
      if (bodyText.includes(ind)) return ind;
    }
  } catch (_) {}
  return null;
}

// ---------------------------------------------------------------------------
// 在单个引擎中执行搜索
// ---------------------------------------------------------------------------
async function searchOneEngine(browser, engine, query, args) {
  const entry = { label: engine.label, status: "ok", results: [], error: null, blockedBy: null, searchUrl: null };
  let ctx;

  try {
    if (args.useProfile) {
      const profileDir = path.join(__dirname, "..", ".browser-profile");
      ctx = await chromium.launchPersistentContext(profileDir, {
        headless: !args.visible,
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        viewport: { width: 1280, height: 800 },
        locale: "zh-CN",
      });
    } else {
      ctx = await browser.newContext({
        headless: !args.visible,
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        viewport: { width: 1280, height: 800 },
        locale: "zh-CN",
      });
    }

    await ctx.addInitScript(STEALTH_SCRIPT);

    const page = await ctx.newPage();
    entry.searchUrl = engine.searchUrl(query);
    await page.goto(entry.searchUrl, { waitUntil: "domcontentloaded", timeout: args.timeout });
    await sleep(randInt(2000, 5000));

    const blockedBy = await detectBlock(page);
    if (blockedBy) {
      entry.status = "blocked";
      entry.blockedBy = blockedBy;
      return entry;
    }

    entry.results = await engine.extract(page, args.max);
    entry.results = entry.results.map(r => ({ ...r, url: engine.decodeUrl(r.url) }));
    if (entry.results.length === 0) entry.status = "empty";
  } catch (err) {
    entry.status = "error";
    entry.error = err.message.slice(0, 200);
  } finally {
    if (ctx) await ctx.close().catch(() => {});
  }
  return entry;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  const args = parseArgs(process.argv);
  const output = {
    query: args.query,
    timestamp: new Date().toISOString(),
    engines: {},
  };

  const enginesToUse = args.lite ? ENGINES : ENGINES.filter((e) => e.name !== "ddg_lite");

  let browser;
  if (args.useProfile) {
    browser = null;
  } else {
    try {
      browser = await chromium.launch({
        headless: !args.visible,
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
      });
    } catch (err) {
      console.error(JSON.stringify({
        error: "browser_launch_failed",
        message: err.message,
        hint: "请运行: npx playwright install chromium",
      }));
      process.exit(1);
    }
  }

  for (let i = 0; i < enginesToUse.length; i++) {
    const engine = enginesToUse[i];
    const entry = await searchOneEngine(browser, engine, args.query, args);
    output.engines[engine.name] = entry;
    if (i < enginesToUse.length - 1) {
      await sleep(randInt(2000, 6000));
    }
  }

  if (browser) await browser.close();

  const allFailed = enginesToUse.every((e) => {
    const st = output.engines[e.name].status;
    return st === "blocked" || st === "error" || st === "empty";
  });
  if (allFailed && args.http) {
    const fb = await httpFallbackSearch(args.query, args);
    const key = fb.name || "ddg_http";
    output.engines[key] = fb;
  }

  console.log(JSON.stringify(output, null, 2));
}

main().catch((err) => {
  console.error(JSON.stringify({ error: "fatal", message: err.message }));
  process.exit(1);
});
