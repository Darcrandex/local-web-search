/**
 * local-web-search - 本地浏览器搜索引擎结果抓取
 *
 * 用法:
 *   node search.js "查询词" [--visible] [--timeout 30000] [--max 10]
 *
 * 环境变量:
 *   SEARCH_TIMEOUT  单引擎超时毫秒数 (默认 30000)
 *   SEARCH_MAX      每引擎最大结果数 (默认 10)
 */

"use strict";

// Resolve playwright (local or global)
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
    timeout: parseInt(process.env.SEARCH_TIMEOUT || "30000", 10),
    max: parseInt(process.env.SEARCH_MAX || "10", 10),
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--visible") args.visible = true;
    else if (a === "--timeout") args.timeout = parseInt(argv[++i], 10);
    else if (a === "--max") args.max = parseInt(argv[++i], 10);
    else if (!args.query && !a.startsWith("-")) args.query = a;
  }
  if (!args.query) {
    console.error("用法: node search.js <查询词> [--visible] [--timeout ms] [--max N]");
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
// 搜索引擎定义 (按优先级排序)
// ---------------------------------------------------------------------------
const ENGINES = [
  {
    name: "ddg",
    label: "DuckDuckGo",
    searchUrl: (q) => "https://duckduckgo.com/?q=" + encodeURIComponent(q),
    decodeUrl: (url) => url, // DDG 不包装 URL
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
    decodeUrl: (url) => {
      // 解码 Bing 跟踪链接
      if (!url || !url.includes("bing.com/ck/a")) return url;
      const m = url.match(/u=a1([A-Za-z0-9+/=]+)/);
      if (m) {
        try {
          const decoded = Buffer.from(m[1], "base64").toString("utf-8");
          if (decoded.startsWith("http")) return decoded;
        } catch (_) {}
      }
      return url;
    },
    extract: (page) => page.evaluate((maxN) => {
      const results = [];
      // Bing: 标题在 a.tilk 中, snippet 在 .b_caption 或相邻 p 中
      const groups = Array.from(document.querySelectorAll("li.b_algo"));
      for (const g of groups) {
        if (results.length >= maxN) break;
        const a = g.querySelector("a.tilk");
        if (!a) continue;
        const href = a.href;
        const title = a.innerText.trim() || a.getAttribute("aria-label") || "";
        if (!href || !title) continue;

        // 提取 snippet: 尝试多种选择器
        let snippet = "";
        const snipCandidates = [
          ".b_caption",
          ".b_caption p",
          ".b_lineclamp2",
          ".b_lineclamp4",
          ".b_lineclamp6",
          ".b_paractl",
          "p",
        ];
        for (const sel of snipCandidates) {
          const s = g.querySelector(sel);
          if (s) {
            const t = s.innerText.trim();
            // 过滤掉域名和 URL 行
            if (t.length > 20 && !t.includes("›") && !/^https?:\/\//.test(t)) {
              snippet = t.slice(0, 500);
              break;
            }
          }
        }
        // 如果还没找到, 用整个 li 的 textContent 去掉域名/URL 行
        if (!snippet) {
          const fullText = g.textContent || "";
          const lines = fullText.split("\n").map(l => l.trim()).filter(l => l.length > 15);
          // 跳过第一行(域名)和第二行(URL)
          for (const line of lines.slice(2)) {
            if (line.length > 20 && !/^https?:\/\//.test(line) && !/^\w+\.\w+/.test(line)) {
              snippet = line.slice(0, 500);
              break;
            }
          }
        }

        results.push({ rank: results.length + 1, title, url: href, snippet });
      }
      // 通用回退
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
  const ctx = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 800 },
    locale: "zh-CN",
  });
  const page = await ctx.newPage();
  const entry = { label: engine.label, status: "ok", results: [], error: null, blockedBy: null, searchUrl: null };

  try {
    entry.searchUrl = engine.searchUrl(query);
    await page.goto(entry.searchUrl, {
      waitUntil: "domcontentloaded",
      timeout: args.timeout,
    });
    await page.waitForTimeout(4000);

    const blockedBy = await detectBlock(page);
    if (blockedBy) {
      entry.status = "blocked";
      entry.blockedBy = blockedBy;
      return entry;
    }

    entry.results = await engine.extract(page, args.max);
    // 解码 URL (Bing 跟踪链接等)
    entry.results = entry.results.map(r => ({
      ...r,
      url: engine.decodeUrl(r.url),
    }));
    if (entry.results.length === 0) entry.status = "empty";
  } catch (err) {
    entry.status = "error";
    entry.error = err.message.slice(0, 200);
  } finally {
    await ctx.close().catch(() => {});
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

  let browser;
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

  for (const engine of ENGINES) {
    const entry = await searchOneEngine(browser, engine, args.query, args);
    output.engines[engine.name] = entry;
  }

  await browser.close();
  console.log(JSON.stringify(output, null, 2));
}

main().catch((err) => {
  console.error(JSON.stringify({ error: "fatal", message: err.message }));
  process.exit(1);
});

