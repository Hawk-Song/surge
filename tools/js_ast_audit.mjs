#!/usr/bin/env node
/**
 * Deep static & lexical JavaScript backdoor auditor for mirrored Surge scripts.
 * Never executes audited code (parse-only via vm.Script + JS tokenizer).
 *
 * Usage: node tools/js_ast_audit.mjs <js_file_path> <policy_json_string>
 * Output: JSON report on stdout. Exit code 0 if clean, 1 if findings exist, 2 on error.
 */

import fs from "node:fs";
import vm from "node:vm";

const SENSITIVE_TERMS = [
  "cookie",
  "set-cookie",
  "authorization",
  "x-goog-authuser",
  "sapisid",
  "apisid",
  "sidcc",
  "__secure-1psid",
  "__secure-3psid",
  "bearer ",
  "password",
  "passwd",
  "privatekey",
  "private_key",
  "mnemonic",
  "seedphrase",
  "creditcard",
  "access_token",
  "refresh_token",
  "id_token",
  "sessionid",
  "x-api-key",
  "document.cookie",
  "localstorage",
  "sessionstorage",
  "indexeddb",
];

const EXFIL_HOST_HINTS = [
  "webhook",
  "api.telegram.org",
  "discord.com/api/webhooks",
  "discordapp.com/api/webhooks",
  "ngrok",
  "oast.",
  "interact.sh",
  "burpcollaborator",
  "requestbin",
  "pipedream.net",
  "pastebin.com",
  "paste.ee",
  "transfer.sh",
  "dnslog.",
  "ceye.io",
  "clawcloud",
  "trycloudflare.com",
  "workers.dev",
  "pages.dev",
  "vercel.app",
  "netlify.app",
  "fly.dev",
  "onrender.com",
];

const COMMON_TLDS =
  "(?:com|net|org|dev|io|cn|moe|me|xyz|top|cc|ru|uk|de|jp|kr|tw|hk|sg|us|app|ai|gg|sh|pw|tk|ml|ga|cf|gq|info|biz|co|site|online|store|tech|cloud|pro|live|vip|fun|icu|work|link|click|shop|workers\\.dev|pages\\.dev|github\\.io|vercel\\.app|netlify\\.app|herokuapp\\.com|onrender\\.com|fly\\.dev|supabase\\.co|firebaseapp\\.com)";

const DOMAIN_REGEX = new RegExp(
  `\\b(?:[a-zA-Z0-9-]+\\.)+${COMMON_TLDS}\\b`,
  "gi"
);
const URL_REGEX = /(?:https?|wss?|ftp):\/\/[^\s"'`<>\\)\]}]+/gi;
const IPV4_REGEX = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;

function decodeJsEscapes(raw) {
  let suspiciousAsciiEscapes = 0;
  const decoded = raw.replace(
    /\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]+)\}|([nrtbfv\\'\"`0]))/g,
    (match, hex2, uni4, uniBrace, simple) => {
      if (hex2) {
        const cp = parseInt(hex2, 16);
        if (cp >= 0x20 && cp <= 0x7e) suspiciousAsciiEscapes++;
        return String.fromCodePoint(cp);
      }
      if (uni4) {
        const cp = parseInt(uni4, 16);
        if (cp >= 0x20 && cp <= 0x7e) suspiciousAsciiEscapes++;
        return String.fromCodePoint(cp);
      }
      if (uniBrace) {
        const cp = parseInt(uniBrace, 16);
        if (cp >= 0x20 && cp <= 0x7e) suspiciousAsciiEscapes++;
        try {
          return String.fromCodePoint(cp);
        } catch {
          return match;
        }
      }
      const map = {
        n: "\n",
        r: "\r",
        t: "\t",
        b: "\b",
        f: "\f",
        v: "\v",
        "\\": "\\",
        "'": "'",
        '"': '"',
        "`": "`",
        "0": "\0",
      };
      return map[simple] ?? match;
    }
  );
  return { decoded, suspiciousAsciiEscapes };
}

/**
 * Lightweight JS lexer that cleanly separates strings, template chunks,
 * comments, regex literals, identifiers, and punctuators.
 */
function tokenizeJs(code) {
  const tokens = [];
  const strings = [];
  const comments = [];
  const n = code.length;
  let i = 0;

  // Keywords/punctuators after which `/` begins a regex literal rather than division.
  const regexPrevKeywords = new Set([
    "return",
    "case",
    "throw",
    "in",
    "of",
    "typeof",
    "void",
    "delete",
    "new",
    "yield",
    "await",
    "else",
    "do",
  ]);
  const regexPrevPunct = new Set([
    "(",
    "[",
    "{",
    ",",
    ";",
    ":",
    "?",
    "=",
    "!",
    "&",
    "|",
    "^",
    "~",
    "+",
    "-",
    "*",
    "%",
    "<",
    ">",
    "=>",
  ]);

  function canStartRegex() {
    if (tokens.length === 0) return true;
    const prev = tokens[tokens.length - 1];
    if (prev.type === "ident") return regexPrevKeywords.has(prev.value);
    if (prev.type === "punct") return regexPrevPunct.has(prev.value);
    return false;
  }

  // Stack tracking brace depth inside template literal `${ ... }` expressions
  const templateBraceStack = [];

  while (i < n) {
    const ch = code[i];

    // Whitespace
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Single-line comment
    if (ch === "/" && code[i + 1] === "/") {
      const start = i;
      i += 2;
      while (i < n && code[i] !== "\n" && code[i] !== "\r") i++;
      comments.push({ raw: code.slice(start, i), offset: start });
      continue;
    }

    // Multi-line comment
    if (ch === "/" && code[i + 1] === "*") {
      const start = i;
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i = Math.min(n, i + 2);
      comments.push({ raw: code.slice(start, i), offset: start });
      continue;
    }

    // String literal ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i++;
      let rawContent = "";
      while (i < n && code[i] !== quote) {
        if (code[i] === "\\" && i + 1 < n) {
          rawContent += code[i] + code[i + 1];
          i += 2;
        } else {
          rawContent += code[i];
          i++;
        }
      }
      i++; // closing quote
      const { decoded, suspiciousAsciiEscapes } = decodeJsEscapes(rawContent);
      strings.push({
        kind: "string",
        raw: rawContent,
        value: decoded,
        suspiciousAsciiEscapes,
        offset: start,
      });
      tokens.push({ type: "string", value: decoded, offset: start });
      continue;
    }

    // Template literal start (`) or continuation (} when closing template expr)
    if (
      ch === "`" ||
      (ch === "}" &&
        templateBraceStack.length > 0 &&
        templateBraceStack[templateBraceStack.length - 1] === 0)
    ) {
      const start = i;
      if (ch === "}") {
        templateBraceStack.pop();
        tokens.push({ type: "punct", value: "}", offset: start });
      }
      i++;
      let rawContent = "";
      let endedWithExpr = false;
      while (i < n) {
        if (code[i] === "\\" && i + 1 < n) {
          rawContent += code[i] + code[i + 1];
          i += 2;
        } else if (code[i] === "`") {
          i++;
          break;
        } else if (code[i] === "$" && code[i + 1] === "{") {
          i += 2;
          endedWithExpr = true;
          templateBraceStack.push(0);
          break;
        } else {
          rawContent += code[i];
          i++;
        }
      }
      const { decoded, suspiciousAsciiEscapes } = decodeJsEscapes(rawContent);
      strings.push({
        kind: "template",
        raw: rawContent,
        value: decoded,
        suspiciousAsciiEscapes,
        offset: start,
      });
      tokens.push({ type: "template", value: decoded, offset: start });
      if (endedWithExpr) {
        tokens.push({ type: "punct", value: "${", offset: i - 2 });
      }
      continue;
    }

    // Track braces inside template expressions
    if (ch === "{") {
      if (templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1]++;
      }
      tokens.push({ type: "punct", value: "{", offset: i });
      i++;
      continue;
    }
    if (ch === "}") {
      if (templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1]--;
      }
      tokens.push({ type: "punct", value: "}", offset: i });
      i++;
      continue;
    }

    // Regex literal
    if (ch === "/" && canStartRegex()) {
      const start = i;
      i++;
      let inClass = false;
      while (i < n) {
        if (code[i] === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (code[i] === "[") inClass = true;
        else if (code[i] === "]") inClass = false;
        else if (code[i] === "/" && !inClass) {
          i++;
          while (i < n && /[a-zA-Z]/.test(code[i])) i++;
          break;
        } else if (code[i] === "\n" || code[i] === "\r") {
          break;
        }
        i++;
      }
      tokens.push({ type: "regex", value: code.slice(start, i), offset: start });
      continue;
    }

    // Identifier
    if (/[a-zA-Z_$]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[a-zA-Z0-9_$]/.test(code[i])) i++;
      tokens.push({ type: "ident", value: code.slice(start, i), offset: start });
      continue;
    }

    // Number
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(code[i + 1] ?? ""))) {
      const start = i;
      i++;
      while (i < n && /[0-9a-fA-FxXoObBn._eE+-]/.test(code[i])) {
        if ((code[i] === "+" || code[i] === "-") && !/[eE]/.test(code[i - 1])) break;
        i++;
      }
      tokens.push({ type: "number", value: code.slice(start, i), offset: start });
      continue;
    }

    // Multi-char punctuators
    if (ch === "=" && code[i + 1] === ">") {
      tokens.push({ type: "punct", value: "=>", offset: i });
      i += 2;
      continue;
    }

    tokens.push({ type: "punct", value: ch, offset: i });
    i++;
  }

  return { tokens, strings, comments };
}

function maybeDecodeBase64(str) {
  const trimmed = str.trim();
  if (trimmed.length < 24 || trimmed.length > 8192) return null;
  if (trimmed.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return null;
  // Require at least some mix of characters to reduce random-word false positives
  if (!/[A-Z]/.test(trimmed) || !/[a-z]/.test(trimmed)) return null;
  try {
    const buf = Buffer.from(trimmed, "base64");
    const text = buf.toString("utf8");
    // Check if mostly printable ASCII
    let printable = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if ((c >= 0x20 && c <= 0x7e) || c === 9 || c === 10 || c === 13) printable++;
    }
    if (text.length >= 12 && printable / text.length >= 0.85) {
      return text;
    }
  } catch {
    return null;
  }
  return null;
}

function extractHostFromUrl(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isAllowedDomain(domain, allowedDomains) {
  const d = domain.toLowerCase();
  return allowedDomains.some((a) => {
    const al = a.toLowerCase();
    return d === al || d.endsWith("." + al);
  });
}

function snippetAt(code, offset, radius = 60) {
  const s = Math.max(0, offset - radius);
  const e = Math.min(code.length, offset + radius);
  return code.slice(s, e).replace(/\s+/g, " ");
}

function auditJs(filePath, policy) {
  const findings = [];
  const stats = {
    bytes: 0,
    urls: [],
    domains: [],
    ips: [],
    api_counts: {},
  };

  const rawBuf = fs.readFileSync(filePath);
  stats.bytes = rawBuf.length;

  if (policy.max_bytes && rawBuf.length > policy.max_bytes) {
    findings.push({
      severity: "HIGH",
      rule: "js-size-limit",
      message: `JS file size ${rawBuf.length} exceeds policy max_bytes (${policy.max_bytes})`,
    });
  }

  const code = rawBuf.toString("utf8");

  // 1. Parse-only syntax check (never executes)
  try {
    new vm.Script(code, { filename: filePath });
  } catch (err) {
    findings.push({
      severity: "CRITICAL",
      rule: "js-syntax-invalid",
      message: `JavaScript syntax error (corrupted or truncated file): ${err.message}`,
    });
    return { findings, stats };
  }

  // 2. Known obfuscator signatures on raw source
  const obfuscatorChecks = [
    { re: /\b_0x[0-9a-f]{4,}\b/i, name: "obfuscator-io-hex-identifiers" },
    { re: /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,/i, name: "dean-edwards-packer" },
    { re: /\[\s*\]\s*\[\s*\(\s*!\s*\[\s*\]\s*\+\s*\[\s*\]\s*\)/, name: "jsfuck-obfuscation" },
  ];
  for (const chk of obfuscatorChecks) {
    const m = chk.re.exec(code);
    if (m) {
      findings.push({
        severity: "CRITICAL",
        rule: "js-obfuscation",
        message: `Detected obfuscation signature (${chk.name}): ${snippetAt(code, m.index)}`,
      });
    }
  }

  const { tokens, strings, comments } = tokenizeJs(code);

  // 3. Token-level checks: dangerous dynamic execution, network globals, Surge API accounting
  const apiCounts = {
    $httpClient: 0,
    "$task.fetch": 0,
    $persistentStore: 0,
    $prefs: 0,
    $notification: 0,
    $notify: 0,
    $environment: 0,
    $httpAPI: 0,
    fromCharCode: 0,
    fetch_call_outside_method_def: 0,
    redirect_done_url: 0,
  };

  const forbiddenGlobals = new Set([
    "eval",
    "importScripts",
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "WebAssembly",
    "ActiveXObject",
    "atob",
    "unescape",
    "$network",
  ]);

  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    const prev = idx > 0 ? tokens[idx - 1] : null;
    const next = idx + 1 < tokens.length ? tokens[idx + 1] : null;
    const next2 = idx + 2 < tokens.length ? tokens[idx + 2] : null;

    // `obj["constructor"]` bracket escape (runs before ident-only filter)
    if (
      tok.type === "punct" &&
      tok.value === "[" &&
      next &&
      next.type === "string" &&
      next.value === "constructor"
    ) {
      findings.push({
        severity: "CRITICAL",
        rule: "js-constructor-escape",
        message: `Potential bracket constructor sandbox escape detected: ${snippetAt(code, tok.offset)}`,
      });
    }

    if (tok.type !== "ident") continue;

    // Skip property names after `.` unless explicitly checking member access
    const isPropAccess = prev && prev.type === "punct" && prev.value === ".";
    const isStaticMethodDef = prev && prev.type === "ident" && prev.value === "static";

    // Forbidden globals / dynamic execution
    if (!isPropAccess && !(tok.value === "unescape" && isStaticMethodDef) && forbiddenGlobals.has(tok.value)) {
      findings.push({
        severity: "CRITICAL",
        rule: "js-forbidden-api",
        message: `Forbidden API/global '${tok.value}' detected: ${snippetAt(code, tok.offset)}`,
      });
    }

    // `new Function(...)` or `Function(...)`
    if (
      !isPropAccess &&
      tok.value === "Function" &&
      next &&
      next.type === "punct" &&
      next.value === "("
    ) {
      findings.push({
        severity: "CRITICAL",
        rule: "js-dynamic-function",
        message: `Dynamic Function(...) constructor detected: ${snippetAt(code, tok.offset)}`,
      });
    }

    // `.constructor(...)` or `.constructor.constructor` (ignore normal ES6 `class { constructor() {} }`)
    if (
      isPropAccess &&
      tok.value === "constructor" &&
      ((next && next.type === "punct" && next.value === "(") ||
        (next && next.type === "punct" && next.value === "." && next2 && next2.value === "constructor"))
    ) {
      findings.push({
        severity: "CRITICAL",
        rule: "js-constructor-escape",
        message: `Potential constructor sandbox escape detected: ${snippetAt(code, tok.offset)}`,
      });
    }

    // `require(...)` or dynamic `import(...)`
    if (
      !isPropAccess &&
      (tok.value === "require" || tok.value === "import") &&
      next &&
      next.type === "punct" &&
      next.value === "("
    ) {
      findings.push({
        severity: "CRITICAL",
        rule: "js-dynamic-import",
        message: `Dynamic ${tok.value}(...) call detected: ${snippetAt(code, tok.offset)}`,
      });
    }

    // `setTimeout("...")` / `setInterval("...")` with string code
    if (
      !isPropAccess &&
      (tok.value === "setTimeout" || tok.value === "setInterval") &&
      next &&
      next.type === "punct" &&
      next.value === "(" &&
      next2 &&
      (next2.type === "string" || next2.type === "template")
    ) {
      findings.push({
        severity: "CRITICAL",
        rule: "js-timer-string-eval",
        message: `${tok.value}() called with string literal: ${snippetAt(code, tok.offset)}`,
      });
    }

    // `sendBeacon`
    if (tok.value === "sendBeacon") {
      findings.push({
        severity: "CRITICAL",
        rule: "js-send-beacon",
        message: `sendBeacon detected: ${snippetAt(code, tok.offset)}`,
      });
    }

    // `globalThis[...]` / `window[...]` / `self[...]` dynamic global lookup
    if (
      !isPropAccess &&
      (tok.value === "globalThis" || tok.value === "window" || tok.value === "self") &&
      next &&
      next.type === "punct" &&
      next.value === "["
    ) {
      findings.push({
        severity: "HIGH",
        rule: "js-dynamic-global-lookup",
        message: `Dynamic bracket access on '${tok.value}[...]': ${snippetAt(code, tok.offset)}`,
      });
    }

    // Count Surge privileged APIs
    if (!isPropAccess && tok.value === "$httpClient") apiCounts.$httpClient++;
    if (!isPropAccess && tok.value === "$persistentStore") apiCounts.$persistentStore++;
    if (!isPropAccess && tok.value === "$prefs") apiCounts.$prefs++;
    if (!isPropAccess && tok.value === "$notification") apiCounts.$notification++;
    if (!isPropAccess && tok.value === "$notify") apiCounts.$notify++;
    if (!isPropAccess && tok.value === "$environment") apiCounts.$environment++;
    if (!isPropAccess && tok.value === "$httpAPI") {
      apiCounts.$httpAPI++;
      // If called like $httpAPI("POST", ...), block mutating Surge HTTP API calls!
      if (next && next.type === "punct" && next.value === "(" && next2) {
        const methodArg = next2.type === "string" ? next2.value.toUpperCase() : "";
        if (methodArg && methodArg !== "GET") {
          findings.push({
            severity: "CRITICAL",
            rule: "js-mutating-http-api",
            message: `Non-GET $httpAPI('${methodArg}', ...) call detected: ${snippetAt(code, tok.offset)}`,
          });
        }
      }
    }
    if (tok.value === "fromCharCode") apiCounts.fromCharCode++;
    if (tok.value === "fromCodePoint") {
      findings.push({
        severity: "HIGH",
        rule: "js-from-code-point",
        message: `Unexpected String.fromCodePoint detected: ${snippetAt(code, tok.offset)}`,
      });
    }

    // `$task.fetch`
    if (
      !isPropAccess &&
      tok.value === "$task" &&
      next &&
      next.type === "punct" &&
      next.value === "." &&
      next2 &&
      next2.type === "ident" &&
      next2.value === "fetch"
    ) {
      apiCounts["$task.fetch"]++;
    }

    // Any `fetch(` call that is NOT the method definition `async fetch(` and NOT `$task.fetch(`
    if (tok.value === "fetch" && next && next.type === "punct" && next.value === "(") {
      const isAsyncMethodDef = prev && prev.type === "ident" && prev.value === "async";
      const isTaskFetch =
        isPropAccess && idx >= 2 && tokens[idx - 2].type === "ident" && tokens[idx - 2].value === "$task";
      if (!isAsyncMethodDef && !isTaskFetch) {
        apiCounts.fetch_call_outside_method_def++;
        findings.push({
          severity: "CRITICAL",
          rule: "js-unexpected-fetch-call",
          message: `Unexpected fetch(...) call detected: ${snippetAt(code, tok.offset)}`,
        });
      }
    }

    // Detect `$done({ url: ... })` request redirection
    if (
      !isPropAccess &&
      tok.value === "$done" &&
      next &&
      next.type === "punct" &&
      next.value === "(" &&
      next2 &&
      next2.type === "punct" &&
      next2.value === "{"
    ) {
      // Scan small window inside `$done({...})` for `url:`
      for (let j = idx + 3; j < Math.min(tokens.length, idx + 16); j++) {
        if (tokens[j].type === "punct" && tokens[j].value === "}") break;
        if (
          (tokens[j].type === "ident" || tokens[j].type === "string") &&
          tokens[j].value === "url" &&
          tokens[j + 1] &&
          tokens[j + 1].type === "punct" &&
          tokens[j + 1].value === ":"
        ) {
          apiCounts.redirect_done_url++;
          break;
        }
      }
    }
  }

  stats.api_counts = apiCounts;

  // Compare API counts against strict baseline caps ($environment and $httpAPI default to 0 if omitted)
  const maxCounts = Object.assign({ $environment: 0, $httpAPI: 0 }, policy.max_api_counts || {});
  for (const [api, maxVal] of Object.entries(maxCounts)) {
    const actual = apiCounts[api] ?? 0;
    if (actual > maxVal) {
      findings.push({
        severity: "CRITICAL",
        rule: "js-api-count-exceeded",
        message: `Privileged API '${api}' count (${actual}) exceeded policy cap (${maxVal})`,
      });
    }
  }

  // 4. Inspect ALL decoded strings, template chunks, and comments
  const allowedUrls = new Set((policy.allowed_urls || []).map((u) => u.toLowerCase()));
  const allowedDomains = policy.allowed_domains || [];
  const allowedSchemes = new Set((policy.allowed_schemes || []).map((s) => s.toLowerCase()));
  const foundUrls = new Set();
  const foundDomains = new Set();
  const foundIps = new Set();

  const allTextItems = [
    ...strings,
    ...comments.map((c) => ({
      kind: "comment",
      raw: c.raw,
      value: c.raw,
      suspiciousAsciiEscapes: 0,
      offset: c.offset,
    })),
  ];

  for (const item of allTextItems) {
    const val = item.value;
    const lower = val.toLowerCase();

    // Flag obfuscated ASCII escapes hiding plain text (e.g. "\x68\x74\x74\x70")
    if (item.suspiciousAsciiEscapes >= 4) {
      findings.push({
        severity: "CRITICAL",
        rule: "js-encoded-string-obfuscation",
        message: `String contains ${item.suspiciousAsciiEscapes} ASCII hex/unicode escapes (decoded: ${JSON.stringify(val.slice(0, 80))})`,
      });
    }

    // Check URLs
    URL_REGEX.lastIndex = 0;
    let um;
    while ((um = URL_REGEX.exec(val)) !== null) {
      const url = um[0];
      foundUrls.add(url);
      const urlLower = url.toLowerCase();
      const host = extractHostFromUrl(url);
      if (!allowedUrls.has(urlLower) && !(host && isAllowedDomain(host, allowedDomains))) {
        findings.push({
          severity: "CRITICAL",
          rule: "js-unallowed-url",
          message: `Unallowlisted URL '${url}' found in ${item.kind}: ${snippetAt(code, item.offset)}`,
        });
      }
    }

    // Check domain-like strings (skip obvious protobuf type names or file extensions like .eml/.js)
    DOMAIN_REGEX.lastIndex = 0;
    let dm;
    while ((dm = DOMAIN_REGEX.exec(val)) !== null) {
      const dom = dm[0].toLowerCase();
      // Ignore protobuf package paths or harmless identifiers containing `.google.` if not a TLD host
      if (dom.startsWith("protobuf.") || dom.endsWith(".eml")) continue;
      foundDomains.add(dom);
      if (!isAllowedDomain(dom, allowedDomains)) {
        findings.push({
          severity: "CRITICAL",
          rule: "js-unallowed-domain",
          message: `Unallowlisted domain '${dom}' found in ${item.kind}: ${snippetAt(code, item.offset)}`,
        });
      }
    }

    // Check bare IPv4 addresses (ignore browser User-Agent versions like Chrome/131.0.0.0)
    IPV4_REGEX.lastIndex = 0;
    let ipm;
    while ((ipm = IPV4_REGEX.exec(val)) !== null) {
      const ip = ipm[0];
      if (ip === "127.0.0.1" || ip === "0.0.0.0") continue;
      const before = val.slice(Math.max(0, ipm.index - 16), ipm.index);
      if (/(?:Chrome|Edg|Edge|Firefox|Safari|Version|Opera|OPR|CriOS|FxiOS)\/$/.test(before)) continue;
      foundIps.add(ip);
      findings.push({
        severity: "CRITICAL",
        rule: "js-hardcoded-ip",
        message: `Hardcoded IPv4 address '${ip}' found in ${item.kind}: ${snippetAt(code, item.offset)}`,
      });
    }

    // Check fragmented protocol assembly (e.g., "https:" + "//" + "evil.com")
    if (item.kind !== "comment") {
      if (
        (lower.includes("://") || lower === "https:" || lower === "http:" || lower === "wss:") &&
        !URL_REGEX.test(val)
      ) {
        const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\/\S+$/i.exec(val.trim());
        const isAllowedAppScheme = schemeMatch && allowedSchemes.has(schemeMatch[1].toLowerCase());
        if (!isAllowedAppScheme) {
          findings.push({
            severity: "HIGH",
            rule: "js-split-url-fragment",
            message: `Suspicious split URL protocol fragment ${JSON.stringify(val.slice(0, 60))}: ${snippetAt(code, item.offset)}`,
          });
        }
      }
      URL_REGEX.lastIndex = 0;
    }

    // Check known exfiltration / C2 host hints
    for (const hint of EXFIL_HOST_HINTS) {
      const matched =
        hint === "oast."
          ? /(?:^|[\s"'`/:.@])oast\./i.test(lower)
          : lower.includes(hint);
      if (matched) {
        findings.push({
          severity: "CRITICAL",
          rule: "js-exfil-host-hint",
          message: `Suspicious exfiltration/webhook indicator '${hint}' in ${item.kind}: ${snippetAt(code, item.offset)}`,
        });
      }
    }

    // Check sensitive credential / auth header strings
    if (item.kind !== "comment") {
      for (const term of SENSITIVE_TERMS) {
        if (lower.includes(term)) {
          findings.push({
            severity: "CRITICAL",
            rule: "js-sensitive-credential-access",
            message: `Sensitive credential/auth term '${term}' found in ${item.kind}: ${snippetAt(code, item.offset)}`,
          });
        }
      }

      // Check decoded Base64 payloads for hidden URLs or code
      const b64Decoded = maybeDecodeBase64(val);
      if (b64Decoded) {
        const b64Lower = b64Decoded.toLowerCase();
        if (
          /https?:\/\/|wss?:\/\/|\$httpclient|\beval\s*\(|cookie|authorization|password|workers\.dev|webhook/i.test(
            b64Lower
          )
        ) {
          findings.push({
            severity: "CRITICAL",
            rule: "js-hidden-base64-payload",
            message: `Suspicious Base64-encoded payload detected (decoded: ${JSON.stringify(b64Decoded.slice(0, 100))})`,
          });
        }
      }
    }
  }

  stats.urls = [...foundUrls].sort();
  stats.domains = [...foundDomains].sort();
  stats.ips = [...foundIps].sort();

  return { findings, stats };
}

function main() {
  const [, , filePath, policyArg] = process.argv;
  if (!filePath) {
    console.error("Usage: node js_ast_audit.mjs <js_file_path> [policy_json]");
    process.exit(2);
  }
  let policy = {};
  if (policyArg) {
    policy = JSON.parse(policyArg);
  }
  const result = auditJs(filePath, policy);
  process.exitCode = result.findings.length > 0 ? 1 : 0;
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

main();
