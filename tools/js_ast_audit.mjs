#!/usr/bin/env node
/**
 * Deep static & lexical JavaScript backdoor auditor for mirrored Surge scripts.
 * Never executes audited code (parse-only via vm.Script + JS tokenizer).
 *
 * Usage: node tools/js_ast_audit.mjs <js_file_path> <policy_json_string>
 * Output: JSON report on stdout. Exit code 0 if clean, 1 if findings exist, 2 on error.
 */

import crypto from "node:crypto";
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

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const SENSITIVE_TERMS_RE = new RegExp(SENSITIVE_TERMS.map(escapeRegExp).join("|"));
const EXFIL_HOST_HINTS_RE = new RegExp(
  EXFIL_HOST_HINTS.map((h) => (h === "oast." ? "(?:^|[\\s\"'`/:.@])oast\\." : escapeRegExp(h))).join("|")
);
const OAST_HINT_RE = /(?:^|[\s"'`/:.@])oast\./i;

const COMMON_TLDS =
  "(?:com|net|org|dev|io|cn|moe|me|xyz|top|cc|ru|uk|de|jp|kr|tw|hk|sg|us|app|ai|gg|sh|pw|tk|ml|ga|cf|gq|info|biz|co|site|online|store|tech|cloud|pro|live|vip|fun|icu|work|link|click|shop|workers\\.dev|pages\\.dev|github\\.io|vercel\\.app|netlify\\.app|herokuapp\\.com|onrender\\.com|fly\\.dev|supabase\\.co|firebaseapp\\.com)";

const DOMAIN_REGEX = new RegExp(
  `\\b(?:[a-zA-Z0-9-]+\\.)+${COMMON_TLDS}\\b`,
  "gi"
);
const URL_REGEX = /(?:https?|wss?|ftp):\/\/[^\s"'`<>\\)\]}]+/gi;
const IPV4_REGEX = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const ESCAPE_RE = /\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]+)\}|([nrtbfv\\'\"`0]))/g;
const SIMPLE_ESCAPE_MAP = {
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
const B64_VALID_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const B64_UPPER_RE = /[A-Z]/;
const B64_LOWER_RE = /[a-z]/;
const B64_SUSPICIOUS_RE =
  /https?:\/\/|wss?:\/\/|\$httpclient|\beval\s*\(|cookie|authorization|password|workers\.dev|webhook/i;
const UA_VERSION_PREFIX_RE = /(?:Chrome|Edg|Edge|Firefox|Safari|Version|Opera|OPR|CriOS|FxiOS)\/$/;
const APP_SCHEME_RE = /^([a-z][a-z0-9+.-]*):\/\/\S+$/i;

const OBFUSCATOR_CHECKS = [
  { re: /\b_0x[0-9a-f]{4,}\b/i, name: "obfuscator-io-hex-identifiers" },
  { re: /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,/i, name: "dean-edwards-packer" },
  { re: /\[\s*\]\s*\[\s*\(\s*!\s*\[\s*\]\s*\+\s*\[\s*\]\s*\)/, name: "jsfuck-obfuscation" },
];

const FORBIDDEN_GLOBALS = new Set([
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

// Keywords/punctuators after which `/` begins a regex literal rather than division.
const REGEX_PREV_KEYWORDS = new Set([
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
const REGEX_PREV_PUNCT = new Set([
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

function isWhitespaceCode(c) {
  return (
    c === 32 || // ' '
    c === 9 || // '\t'
    c === 10 || // '\n'
    c === 13 || // '\r'
    c === 11 || // '\v'
    c === 12 || // '\f'
    c === 0xa0 ||
    c === 0xfeff ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000
  );
}

function isIdentStartCode(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPartCode(c) {
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 36
  );
}

function isDigitCode(c) {
  return c >= 48 && c <= 57;
}

function isAsciiLetterCode(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function isNumberPartCode(c) {
  return (
    (c >= 48 && c <= 57) ||
    (c >= 65 && c <= 70) ||
    (c >= 97 && c <= 102) ||
    c === 120 || // x
    c === 88 || // X
    c === 111 || // o
    c === 79 || // O
    c === 110 || // n
    c === 46 || // .
    c === 95 || // _
    c === 43 || // +
    c === 45 // -
  );
}

function decodeJsEscapes(raw) {
  if (raw.indexOf("\\") === -1) {
    return { decoded: raw, suspiciousAsciiEscapes: 0 };
  }
  let suspiciousAsciiEscapes = 0;
  ESCAPE_RE.lastIndex = 0;
  const decoded = raw.replace(
    ESCAPE_RE,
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
      return SIMPLE_ESCAPE_MAP[simple] ?? match;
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

  function canStartRegex() {
    if (tokens.length === 0) return true;
    const prev = tokens[tokens.length - 1];
    if (prev.type === "ident") return REGEX_PREV_KEYWORDS.has(prev.value);
    if (prev.type === "punct") return REGEX_PREV_PUNCT.has(prev.value);
    return false;
  }

  // Stack tracking brace depth inside template literal `${ ... }` expressions
  const templateBraceStack = [];

  while (i < n) {
    const c = code.charCodeAt(i);

    // Whitespace
    if (isWhitespaceCode(c)) {
      i++;
      continue;
    }

    // Comments or regex literal or `/` punctuator
    if (c === 47) {
      const nextC = code.charCodeAt(i + 1);
      // Single-line comment `//`
      if (nextC === 47) {
        const start = i;
        i += 2;
        while (i < n) {
          const cc = code.charCodeAt(i);
          if (cc === 10 || cc === 13) break;
          i++;
        }
        comments.push({ raw: code.slice(start, i), offset: start });
        continue;
      }
      // Multi-line comment `/*`
      if (nextC === 42) {
        const start = i;
        i += 2;
        while (i < n && !(code.charCodeAt(i) === 42 && code.charCodeAt(i + 1) === 47)) i++;
        i = Math.min(n, i + 2);
        comments.push({ raw: code.slice(start, i), offset: start });
        continue;
      }
      // Regex literal
      if (canStartRegex()) {
        const start = i;
        i++;
        let inClass = false;
        while (i < n) {
          const cc = code.charCodeAt(i);
          if (cc === 92 && i + 1 < n) {
            i += 2;
            continue;
          }
          if (cc === 91) inClass = true;
          else if (cc === 93) inClass = false;
          else if (cc === 47 && !inClass) {
            i++;
            while (i < n && isAsciiLetterCode(code.charCodeAt(i))) i++;
            break;
          } else if (cc === 10 || cc === 13) {
            break;
          }
          i++;
        }
        tokens.push({ type: "regex", value: code.slice(start, i), offset: start });
        continue;
      }
    }

    // String literal ('...' or "...")
    if (c === 39 || c === 34) {
      const quoteCode = c;
      const start = i;
      i++;
      const contentStart = i;
      while (i < n) {
        const cc = code.charCodeAt(i);
        if (cc === quoteCode) break;
        if (cc === 92 && i + 1 < n) {
          i += 2;
        } else {
          i++;
        }
      }
      const rawContent = code.slice(contentStart, i);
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
      c === 96 ||
      (c === 125 &&
        templateBraceStack.length > 0 &&
        templateBraceStack[templateBraceStack.length - 1] === 0)
    ) {
      const start = i;
      if (c === 125) {
        templateBraceStack.pop();
        tokens.push({ type: "punct", value: "}", offset: start });
      }
      i++;
      const contentStart = i;
      let contentEnd = i;
      let endedWithExpr = false;
      while (i < n) {
        const cc = code.charCodeAt(i);
        if (cc === 92 && i + 1 < n) {
          i += 2;
        } else if (cc === 96) {
          contentEnd = i;
          i++;
          break;
        } else if (cc === 36 && code.charCodeAt(i + 1) === 123) {
          contentEnd = i;
          i += 2;
          endedWithExpr = true;
          templateBraceStack.push(0);
          break;
        } else {
          i++;
        }
        contentEnd = i;
      }
      const rawContent = code.slice(contentStart, contentEnd);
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
    if (c === 123) {
      if (templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1]++;
      }
      tokens.push({ type: "punct", value: "{", offset: i });
      i++;
      continue;
    }
    if (c === 125) {
      if (templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1]--;
      }
      tokens.push({ type: "punct", value: "}", offset: i });
      i++;
      continue;
    }

    // Identifier
    if (isIdentStartCode(c)) {
      const start = i;
      i++;
      while (i < n && isIdentPartCode(code.charCodeAt(i))) i++;
      tokens.push({ type: "ident", value: code.slice(start, i), offset: start });
      continue;
    }

    // Number
    if (isDigitCode(c) || (c === 46 && i + 1 < n && isDigitCode(code.charCodeAt(i + 1)))) {
      const start = i;
      i++;
      while (i < n) {
        const cc = code.charCodeAt(i);
        if (!isNumberPartCode(cc)) break;
        if (cc === 43 || cc === 45) {
          const prevC = code.charCodeAt(i - 1);
          if (prevC !== 101 && prevC !== 69) break;
        }
        i++;
      }
      tokens.push({ type: "number", value: code.slice(start, i), offset: start });
      continue;
    }

    // Multi-char punctuators
    if (c === 61 && code.charCodeAt(i + 1) === 62) {
      tokens.push({ type: "punct", value: "=>", offset: i });
      i += 2;
      continue;
    }

    tokens.push({ type: "punct", value: code[i], offset: i });
    i++;
  }

  return { tokens, strings, comments };
}

const LARGE_B64_THRESHOLD = 8192;
const MAX_B64_DECODE_CHARS = 2 * 1024 * 1024;

function isLikelyBase64(trimmed) {
  if (trimmed.length < 24 || trimmed.length % 4 !== 0) return false;
  if (!B64_VALID_RE.test(trimmed)) return false;
  // Require at least some mix of characters to reduce random-word false positives
  if (!B64_UPPER_RE.test(trimmed) || !B64_LOWER_RE.test(trimmed)) return false;
  return true;
}

function maybeDecodeBase64(str) {
  const trimmed = str.trim();
  if (trimmed.length > LARGE_B64_THRESHOLD || !isLikelyBase64(trimmed)) return null;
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

function inspectLargeBase64(str) {
  const trimmed = str.trim();
  if (trimmed.length <= LARGE_B64_THRESHOLD || !isLikelyBase64(trimmed)) return null;
  const sha256 = crypto.createHash("sha256").update(trimmed).digest("hex");
  let suspiciousMatch = null;
  if (trimmed.length <= MAX_B64_DECODE_CHARS) {
    try {
      const latin1 = Buffer.from(trimmed, "base64").toString("latin1");
      const m = B64_SUSPICIOUS_RE.exec(latin1);
      if (m) {
        const s = Math.max(0, m.index - 20);
        const e = Math.min(latin1.length, m.index + m[0].length + 60);
        suspiciousMatch = latin1.slice(s, e).replace(/[^\x20-\x7e]/g, ".");
      }
    } catch {
      // ignore decode error; SHA-256 check still applies
    }
  }
  return { length: trimmed.length, sha256, suspiciousMatch };
}

function extractHostFromUrl(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isAllowedDomain(domainLower, allowedDomainsLower) {
  for (let i = 0; i < allowedDomainsLower.length; i++) {
    const al = allowedDomainsLower[i];
    if (domainLower === al || domainLower.endsWith("." + al)) return true;
  }
  return false;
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
  for (const chk of OBFUSCATOR_CHECKS) {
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
    if (!isPropAccess && !(tok.value === "unescape" && isStaticMethodDef) && FORBIDDEN_GLOBALS.has(tok.value)) {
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
  const allowedDomainsLower = (policy.allowed_domains || []).map((d) => d.toLowerCase());
  const allowedSchemes = new Set((policy.allowed_schemes || []).map((s) => s.toLowerCase()));
  const allowedLargeB64Sha256 = new Set((policy.allowed_large_base64_sha256 || []).map((h) => String(h).toLowerCase()));
  const foundUrls = new Set();
  const foundDomains = new Set();
  const foundIps = new Set();

  const inspectItem = (item) => {
    const val = item.value;
    if (!val) return;
    const lower = val.toLowerCase();

    // Flag obfuscated ASCII escapes hiding plain text (e.g. "\x68\x74\x74\x70")
    if (item.suspiciousAsciiEscapes >= 4) {
      findings.push({
        severity: "CRITICAL",
        rule: "js-encoded-string-obfuscation",
        message: `String contains ${item.suspiciousAsciiEscapes} ASCII hex/unicode escapes (decoded: ${JSON.stringify(val.slice(0, 80))})`,
      });
    }

    const hasColonSlash = lower.indexOf("://") !== -1;

    // Check URLs
    if (hasColonSlash) {
      URL_REGEX.lastIndex = 0;
      let um;
      while ((um = URL_REGEX.exec(val)) !== null) {
        const url = um[0];
        foundUrls.add(url);
        const urlLower = url.toLowerCase();
        const host = extractHostFromUrl(url);
        if (!allowedUrls.has(urlLower) && !(host && isAllowedDomain(host, allowedDomainsLower))) {
          findings.push({
            severity: "CRITICAL",
            rule: "js-unallowed-url",
            message: `Unallowlisted URL '${url}' found in ${item.kind}: ${snippetAt(code, item.offset)}`,
          });
        }
      }
    }

    // Check domain-like strings & IPv4 only when string contains a dot
    if (val.indexOf(".") !== -1) {
      DOMAIN_REGEX.lastIndex = 0;
      let dm;
      while ((dm = DOMAIN_REGEX.exec(val)) !== null) {
        const dom = dm[0].toLowerCase();
        // Ignore protobuf package paths or harmless identifiers containing `.google.` if not a TLD host
        if (dom.startsWith("protobuf.") || dom.endsWith(".eml")) continue;
        foundDomains.add(dom);
        if (!isAllowedDomain(dom, allowedDomainsLower)) {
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
        if (UA_VERSION_PREFIX_RE.test(before)) continue;
        foundIps.add(ip);
        findings.push({
          severity: "CRITICAL",
          rule: "js-hardcoded-ip",
          message: `Hardcoded IPv4 address '${ip}' found in ${item.kind}: ${snippetAt(code, item.offset)}`,
        });
      }
    }

    // Check fragmented protocol assembly (e.g., "https:" + "//" + "evil.com")
    if (item.kind !== "comment") {
      if (hasColonSlash || lower === "https:" || lower === "http:" || lower === "wss:") {
        URL_REGEX.lastIndex = 0;
        if (!URL_REGEX.test(val)) {
          const schemeMatch = APP_SCHEME_RE.exec(val.trim());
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
    }

    // Check known exfiltration / C2 host hints (combined regex pre-filter)
    if (EXFIL_HOST_HINTS_RE.test(lower)) {
      for (let h = 0; h < EXFIL_HOST_HINTS.length; h++) {
        const hint = EXFIL_HOST_HINTS[h];
        const matched = hint === "oast." ? OAST_HINT_RE.test(lower) : lower.includes(hint);
        if (matched) {
          findings.push({
            severity: "CRITICAL",
            rule: "js-exfil-host-hint",
            message: `Suspicious exfiltration/webhook indicator '${hint}' in ${item.kind}: ${snippetAt(code, item.offset)}`,
          });
        }
      }
    }

    // Check sensitive credential / auth header strings (combined regex pre-filter)
    if (item.kind !== "comment") {
      if (SENSITIVE_TERMS_RE.test(lower)) {
        for (let s = 0; s < SENSITIVE_TERMS.length; s++) {
          const term = SENSITIVE_TERMS[s];
          if (lower.includes(term)) {
            findings.push({
              severity: "CRITICAL",
              rule: "js-sensitive-credential-access",
              message: `Sensitive credential/auth term '${term}' found in ${item.kind}: ${snippetAt(code, item.offset)}`,
            });
          }
        }
      }

      // Check decoded Base64 payloads for hidden URLs or code (including >8KB blobs with SHA-256 pinning)
      if (val.length >= 24) {
        const trimmedB64 = val.trim();
        if (trimmedB64.length >= 24 && trimmedB64.length <= LARGE_B64_THRESHOLD) {
          const b64Decoded = maybeDecodeBase64(trimmedB64);
          if (b64Decoded && B64_SUSPICIOUS_RE.test(b64Decoded)) {
            findings.push({
              severity: "CRITICAL",
              rule: "js-hidden-base64-payload",
              message: `Suspicious Base64-encoded payload detected (decoded: ${JSON.stringify(b64Decoded.slice(0, 100))})`,
            });
          }
        } else if (trimmedB64.length > LARGE_B64_THRESHOLD) {
          const large = inspectLargeBase64(trimmedB64);
          if (large) {
            if (large.suspiciousMatch) {
              findings.push({
                severity: "CRITICAL",
                rule: "js-hidden-base64-payload",
                message: `Suspicious payload inside large (${large.length} chars) Base64 blob (sha256=${large.sha256}, match=${JSON.stringify(large.suspiciousMatch)})`,
              });
            }
            if (!allowedLargeB64Sha256.has(large.sha256)) {
              findings.push({
                severity: "HIGH",
                rule: "js-large-base64-blob",
                message: `Unallowlisted large Base64 blob (${large.length} chars, sha256=${large.sha256}) exceeds ${LARGE_B64_THRESHOLD}-char audit threshold`,
              });
            }
          }
        }
      }
    }
  };

  for (let i = 0; i < strings.length; i++) {
    inspectItem(strings[i]);
  }
  for (let i = 0; i < comments.length; i++) {
    const c = comments[i];
    inspectItem({
      kind: "comment",
      raw: c.raw,
      value: c.raw,
      suspiciousAsciiEscapes: 0,
      offset: c.offset,
    });
  }

  stats.urls = [...foundUrls].sort();
  stats.domains = [...foundDomains].sort();
  stats.ips = [...foundIps].sort();

  return { findings, stats };
}

function main() {
  const [, , arg1, policyArg] = process.argv;
  if (!arg1) {
    console.error("Usage: node js_ast_audit.mjs <js_file_path> [policy_json] | --batch");
    process.exit(2);
  }
  if (arg1 === "--batch") {
    const raw = fs.readFileSync(0, "utf8");
    const items = JSON.parse(raw);
    if (!Array.isArray(items)) {
      console.error("--batch expects a JSON array on stdin");
      process.exit(2);
    }
    const out = items.map((item) => {
      try {
        const res = auditJs(item.path, item.policy || {});
        return { id: item.id, ok: true, findings: res.findings, stats: res.stats };
      } catch (err) {
        return {
          id: item.id,
          ok: false,
          findings: [
            {
              severity: "CRITICAL",
              rule: "js-auditor-error",
              message: `Node JS auditor error: ${err?.message || String(err)}`,
            },
          ],
          stats: {},
        };
      }
    });
    process.stdout.write(JSON.stringify(out) + "\n");
    process.exitCode = 0;
    return;
  }

  let policy = {};
  if (policyArg) {
    policy = JSON.parse(policyArg);
  }
  const result = auditJs(arg1, policy);
  process.exitCode = result.findings.length > 0 ? 1 : 0;
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

main();
