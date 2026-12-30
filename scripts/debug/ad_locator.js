/**
 * Surge 6 On-Demand Read-Only JSON Ad / UI Module Locator
 *
 * Purpose:
 * - Helps pinpoint which API endpoint and exact JSONPath carries an unblocked ad card,
 *   banner, splash item, or unwanted UI tab directly on iPhone (via Surge Script Logs
 *   and Request Notes when `debug=1` is set).
 *
 * Security & privacy invariants:
 * - Strictly read-only: ALWAYS returns $done({}) without modifying request/response bodies.
 * - Zero external network calls, zero persistent storage reads/writes, zero header inspection.
 * - Strips query parameters from logged URLs and redacts common PII/identifier values
 *   before printing to console logs.
 * - Bounded traversal (max depth, max nodes, max hits) to keep iOS Network Extension memory safe.
 */

const DEFAULT_KEYWORDS = [
  "广告",
  "推广",
  "赞助",
  "商业",
  "特惠",
  "购物",
  "商城",
  "短剧",
  "直播",
  "ad_info",
  "is_ad",
  "ad_type",
  "sponsored",
  "promoted",
  "commercial",
  "splash",
];

// Sibling fields on the matched object that are most helpful for writing surgical jq / JS filters
const DISCRIMINATOR_KEYS = [
  "id",
  "type",
  "card_type",
  "biz_type",
  "module_type",
  "item_type",
  "tab_id",
  "style",
  "goto",
  "is_ad",
  "is_ad_loc",
  "ad_type",
  "__typename",
  "source",
  "name",
  "title",
  "label",
  "badge",
  "tag",
  "uri",
];

// Never echo values of personal/credential-like keys into debug logs
const REDACT_KEY_RE =
  /(?:phone|mobile|tel|email|mail|addr|address|realname|idcard|uid|user_id|mid|openid|unionid|device|imei|idfa|idfv|mac|ip|lat|lng|longitude|latitude|location|sign|secret|key|sess|sid|auth|jwt|ticket|csrf)/i;

const MAX_DEPTH = 12;
const MAX_NODES = 8000;
const MAX_PREVIEW_LEN = 48;

function parseArgs(rawArg) {
  const cfg = {
    keywords: DEFAULT_KEYWORDS.slice(),
    maxHits: 12,
    logUnmatched: false,
  };
  if (typeof rawArg !== "string" || !rawArg.trim()) return cfg;
  for (const part of rawArg.split("&")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim().replace(/^"|"$/g, "");
    if (key === "keywords" && val) {
      const list = val
        .split(/[,，|]/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (list.length > 0) cfg.keywords = list;
    } else if (key === "maxHits") {
      const n = Number.parseInt(val, 10);
      if (Number.isFinite(n) && n >= 1 && n <= 50) cfg.maxHits = n;
    } else if (key === "logUnmatched") {
      cfg.logUnmatched = val.toLowerCase() === "true" || val === "1";
    }
  }
  return cfg;
}

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const ESCAPE_RE_CHARS = /[.*+?^${}()|[\]\\]/g;

function buildKeywordRegex(keywords) {
  const parts = [];
  for (let i = 0; i < keywords.length; i++) {
    const k = keywords[i];
    if (k) parts.push(k.replace(ESCAPE_RE_CHARS, "\\$&"));
  }
  return parts.length > 0 ? new RegExp(parts.join("|"), "i") : null;
}

const DEFAULT_KEYWORD_RE = buildKeywordRegex(DEFAULT_KEYWORDS);

function sanitizeUrlForLog(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return "<unknown-url>";
  try {
    const u = new URL(rawUrl);
    const seen = new Set();
    const paramNames = [];
    for (const k of u.searchParams.keys()) {
      if (!seen.has(k)) {
        seen.add(k);
        paramNames.push(k);
        if (paramNames.length >= 8) break;
      }
    }
    const queryHint = paramNames.length > 0 ? `?[keys:${paramNames.join(",")}]` : "";
    return `${u.origin}${u.pathname}${queryHint}`;
  } catch {
    return rawUrl.split("?")[0];
  }
}

function safePreview(value, keyName) {
  if (keyName && REDACT_KEY_RE.test(keyName)) return "<redacted>";
  if (value === null) return "null";
  const t = typeof value;
  if (t === "boolean" || t === "number") return String(value);
  if (t === "string") {
    const oneLine = value.replace(/\s+/g, " ").trim();
    if (oneLine.length > MAX_PREVIEW_LEN) {
      return `${oneLine.slice(0, MAX_PREVIEW_LEN)}...`;
    }
    return oneLine;
  }
  if (Array.isArray(value)) return `Array(${value.length})`;
  return "Object";
}

function extractContext(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return "";
  const pairs = [];
  for (let i = 0; i < DISCRIMINATOR_KEYS.length; i++) {
    const k = DISCRIMINATOR_KEYS[i];
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    const v = obj[k];
    if (v === null || v === undefined || typeof v === "object") continue;
    pairs.push(`${k}=${safePreview(v, k)}`);
    if (pairs.length >= 6) break;
  }
  return pairs.length > 0 ? ` {${pairs.join(", ")}}` : "";
}

function formatChildPath(path, k) {
  return IDENT_RE.test(k) ? `${path}.${k}` : `${path}[${JSON.stringify(k)}]`;
}

function inspectJsonBody(url, bodyText, rawArg) {
  const cfg = parseArgs(rawArg);
  const safeUrl = sanitizeUrlForLog(url);

  if (typeof bodyText !== "string" || bodyText.length === 0) {
    return { url: safeUrl, isJson: false, hits: [], scannedNodes: 0, truncated: false, logUnmatched: cfg.logUnmatched };
  }

  let firstCh = -1;
  for (let i = 0; i < bodyText.length; i++) {
    const c = bodyText.charCodeAt(i);
    if (c !== 32 && c !== 9 && c !== 10 && c !== 13 && c !== 0xfeff) {
      firstCh = c;
      break;
    }
  }
  if (firstCh !== 123 && firstCh !== 91) {
    return { url: safeUrl, isJson: false, hits: [], scannedNodes: 0, truncated: false, logUnmatched: cfg.logUnmatched };
  }

  const kwRe =
    cfg.keywords.length === DEFAULT_KEYWORDS.length &&
    cfg.keywords.every((k, idx) => k === DEFAULT_KEYWORDS[idx])
      ? DEFAULT_KEYWORD_RE
      : buildKeywordRegex(cfg.keywords);

  // Fast pre-check before JSON.parse: if no keyword appears in raw JSON (and no \uXXXX escape), skip parsing
  if (kwRe && !kwRe.test(bodyText) && bodyText.indexOf("\\u") === -1) {
    // Still verify valid JSON only if logUnmatched requires distinguishing NON-JSON vs MISS
    if (!cfg.logUnmatched) {
      return { url: safeUrl, isJson: true, hits: [], scannedNodes: 0, truncated: false, logUnmatched: false };
    }
  }

  let parsed;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { url: safeUrl, isJson: false, hits: [], scannedNodes: 0, truncated: false, logUnmatched: cfg.logUnmatched };
  }

  if (!kwRe) {
    return { url: safeUrl, isJson: true, hits: [], scannedNodes: 0, truncated: false, logUnmatched: cfg.logUnmatched };
  }

  const hits = [];
  let scannedNodes = 0;
  let truncated = false;

  // Iterative DFS stack to avoid deep call stacks on iOS JSC
  const stack = [{ node: parsed, path: "$", parentObj: null, depth: 0 }];

  while (stack.length > 0) {
    if (hits.length >= cfg.maxHits || scannedNodes >= MAX_NODES) {
      truncated = true;
      break;
    }

    const { node, path, parentObj, depth } = stack.pop();
    scannedNodes++;

    if (node === null || node === undefined || typeof node !== "object") continue;
    if (depth >= MAX_DEPTH) continue;

    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        if (scannedNodes >= MAX_NODES) {
          truncated = true;
          break;
        }
        const item = node[i];
        if (typeof item === "string") {
          scannedNodes++;
          const m = kwRe.exec(item);
          if (m) {
            hits.push({
              path: `${path}[${i}]`,
              keyword: m[0].toLowerCase(),
              matchType: "value",
              preview: safePreview(item, ""),
              context: extractContext(parentObj),
            });
            if (hits.length >= cfg.maxHits) break;
          }
        } else if (item && typeof item === "object") {
          stack.push({ node: item, path: `${path}[${i}]`, parentObj: item, depth: depth + 1 });
        }
      }
      continue;
    }

    const keys = Object.keys(node);
    for (let i = keys.length - 1; i >= 0; i--) {
      if (scannedNodes >= MAX_NODES) {
        truncated = true;
        break;
      }
      const k = keys[i];
      const v = node[k];

      // 1. Check key name itself (e.g. ad_info, is_ad, sponsored)
      const keyMatch = kwRe.exec(k);
      if (keyMatch) {
        hits.push({
          path: formatChildPath(path, k),
          keyword: keyMatch[0].toLowerCase(),
          matchType: "key",
          preview: safePreview(v, k),
          context: extractContext(node),
        });
        if (hits.length >= cfg.maxHits) break;
      }

      // 2. Check scalar string value
      if (typeof v === "string") {
        scannedNodes++;
        if (!keyMatch) {
          const valMatch = kwRe.exec(v);
          if (valMatch) {
            hits.push({
              path: formatChildPath(path, k),
              keyword: valMatch[0].toLowerCase(),
              matchType: "value",
              preview: safePreview(v, k),
              context: extractContext(node),
            });
            if (hits.length >= cfg.maxHits) break;
          }
        }
      } else if (v && typeof v === "object") {
        stack.push({ node: v, path: formatChildPath(path, k), parentObj: node, depth: depth + 1 });
      }
    }
  }

  return {
    url: safeUrl,
    isJson: true,
    hits,
    scannedNodes,
    truncated,
    logUnmatched: cfg.logUnmatched,
  };
}

function formatReport(report) {
  if (!report.isJson) {
    return report.logUnmatched ? `[AdLocator] NON-JSON ${report.url}` : "";
  }
  if (report.hits.length === 0) {
    return report.logUnmatched
      ? `[AdLocator] MISS ${report.url} (scanned ${report.scannedNodes} nodes)`
      : "";
  }
  const lines = [
    `[AdLocator] HIT ${report.url} (${report.hits.length} hit(s)${report.truncated ? ", truncated" : ""})`,
  ];
  for (let i = 0; i < report.hits.length; i++) {
    const h = report.hits[i];
    lines.push(`  ${i + 1}. [${h.matchType}:${h.keyword}] ${h.path} = ${h.preview}${h.context}`);
  }
  return lines.join("\n");
}

if (typeof $response !== "undefined" && typeof $done === "function") {
  try {
    const url = typeof $request !== "undefined" && $request ? $request.url : "";
    const body = $response && typeof $response.body === "string" ? $response.body : "";
    const arg = typeof $argument === "string" ? $argument : "";
    const report = inspectJsonBody(url, body, arg);
    const out = formatReport(report);
    if (out) console.log(out);
  } catch (err) {
    console.log(`[AdLocator] Error: ${err && err.message ? err.message : String(err)}`);
  }
  // Strictly read-only: never alter response body or headers
  $done({});
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { inspectJsonBody, formatReport, sanitizeUrlForLog, parseArgs };
}
