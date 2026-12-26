/**
 * Reddit App GraphQL 请求处理脚本（Surge 本地维护合并版）
 *
 * 功能：
 *   - 按需注入 `x-reddit-translations` 请求头以开启 Reddit App 原生翻译（默认关闭）
 *   - 自动跳过 `SubredditFeedSdui`，避免注入翻译头导致子版块帖子列表为空或残缺
 *   - 兼容 `PostsContent` / `CommentsByIds` 的「查看原文 (Show Original)」切换请求，
 *     仅在原请求已携带 `enabled` 时替换为目标语言，未携带时保留原文请求
 *
 * 灵感与规则参考：QingRex/LoonKissSurge、isinglever/adguard、linnux-x/surge、RavelloH
 * 安全保证：纯本地请求头处理，零外部网络请求、零持久化读写、不触碰 Cookie/Authorization。
 */

(() => {
  "use strict";

  const TRANSLATION_TOGGLE_OPERATIONS = new Set([
    "PostsContent",
    "CommentsByIds",
  ]);

  const UNTRANSLATED_FEED_OPERATIONS = new Set([
    "SubredditFeedSdui",
  ]);

  const TRANSLATION_HEADER_NAME = "x-reddit-translations";
  const APOLLO_OPERATION_HEADER = "x-apollo-operation-name";
  const LANG_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
  const OP_NAME_RE = /"operationName"\s*:\s*"([A-Za-z0-9_]+)"/;

  function parseArgs(raw) {
    const result = { translateLang: "" };
    if (typeof raw !== "string" || !raw) return result;
    const trimmed = raw.trim().replace(/^["']|["']$/g, "");
    const parts = trimmed.split("&");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const key = part.slice(0, eq).trim();
      if (key !== "translateLang") continue;
      let val = part.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      if (val.indexOf("%") !== -1) {
        try {
          val = decodeURIComponent(val);
        } catch (_) {}
      }
      const low = val.toLowerCase();
      if (low && low !== "off" && low !== "false" && low !== "none" && LANG_RE.test(low)) {
        result.translateLang = low;
      }
    }
    return result;
  }

  function getHeaderCaseInsensitive(headers, targetLower) {
    if (!headers || typeof headers !== "object") return undefined;
    for (const k in headers) {
      if (k.toLowerCase() === targetLower) {
        return headers[k];
      }
    }
    return undefined;
  }

  function extractOperationNameFromBody(body, contentType) {
    if (typeof body !== "string" || !body) return "";
    // Fast regex extraction avoids full JSON.parse of large GraphQL POST bodies
    const m = OP_NAME_RE.exec(body);
    if (m) return m[1];

    const ct = (contentType || "").toLowerCase();
    if (ct.indexOf("application/x-www-form-urlencoded") !== -1) {
      const pairs = body.split("&");
      for (let i = 0; i < pairs.length; i++) {
        const eq = pairs[i].indexOf("=");
        if (eq <= 0) continue;
        if (pairs[i].slice(0, eq) === "operations") {
          try {
            const decoded = decodeURIComponent(pairs[i].slice(eq + 1).replace(/\+/g, " "));
            const ops = JSON.parse(decoded);
            if (ops && typeof ops.operationName === "string") {
              return ops.operationName;
            }
          } catch (_) {}
          break;
        }
      }
    }

    return "";
  }

  function getOperationName(req, headers) {
    const fromHeader = getHeaderCaseInsensitive(headers, APOLLO_OPERATION_HEADER);
    if (typeof fromHeader === "string" && fromHeader.trim()) {
      return fromHeader.trim();
    }
    const contentType = getHeaderCaseInsensitive(headers, "content-type") || "";
    return extractOperationNameFromBody(req.body, contentType);
  }

  try {
    if (typeof $request === "undefined" || !$request) {
      return $done({});
    }

    const args = parseArgs(typeof $argument === "undefined" ? "" : $argument);
    if (!args.translateLang) {
      return $done({});
    }

    const rawHeaders = $request.headers || {};
    let existingKey = null;
    let existingTranslations;
    for (const k in rawHeaders) {
      if (k.toLowerCase() === TRANSLATION_HEADER_NAME) {
        existingKey = k;
        existingTranslations = rawHeaders[k];
        break;
      }
    }

    const operationName = getOperationName($request, rawHeaders);
    const isUntranslatedFeed = UNTRANSLATED_FEED_OPERATIONS.has(operationName);
    const isToggleOp = TRANSLATION_TOGGLE_OPERATIONS.has(operationName);
    const explicitlyEnabled =
      typeof existingTranslations === "string" &&
      existingTranslations.toLowerCase().indexOf("enabled") !== -1;

    const targetValue = "enabled, seo, " + args.translateLang;

    if (isUntranslatedFeed) {
      // SubredditFeedSdui 不支持该翻译头，注入会导致子版块列表为空或残缺
      if (existingKey === null) {
        return $done({});
      }
      const headers = Object.assign({}, rawHeaders);
      delete headers[existingKey];
      return $done({ headers });
    }

    if (!isToggleOp || explicitlyEnabled) {
      if (existingKey === TRANSLATION_HEADER_NAME && existingTranslations === targetValue) {
        return $done({});
      }
      const headers = Object.assign({}, rawHeaders);
      if (existingKey !== null && existingKey !== TRANSLATION_HEADER_NAME) {
        delete headers[existingKey];
      }
      headers[TRANSLATION_HEADER_NAME] = targetValue;
      return $done({ headers });
    }

    // Show Original toggle with no mutation needed -> zero-copy passthrough
    return $done({});
  } catch (err) {
    console.log("[reddit.request] " + (err && err.message ? err.message : err));
    return $done({});
  }
})();
