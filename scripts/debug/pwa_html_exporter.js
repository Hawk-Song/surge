/**
 * Surge 6 On-Demand In-PWA HTML Snapshot Exporter
 *
 * Purpose:
 * - Injects a lightweight, Shadow DOM isolated floating pill directly inside
 *   iOS Home-Screen PWAs so pages (DOM + runtime CSS-in-JS + stylesheets +
 *   viewport/safe-area diagnostics) can be exported as self-contained HTML
 *   via the native iOS Share Sheet without ever switching back to Safari.
 *
 * Security & privacy invariants:
 * - Zero external network calls (no $httpClient, no fetch, no XHR).
 * - Zero persistent storage reads/writes.
 * - Strictly HTML responses only; non-HTML responses pass through untouched.
 * - Reuses existing CSP script/style nonces when present, avoiding unsafe-inline.
 * - Runs as a pure browser-local DOM serializer; no remote upload or telemetry.
 */

function parseArgs(rawArg) {
  const cfg = {
    pwaOnly: true,
    includeImages: false,
    position: "right",
  };
  if (typeof rawArg !== "string" || !rawArg.trim()) return cfg;
  for (const part of rawArg.split("&")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim().replace(/^"|"$/g, "").toLowerCase();
    if (key === "pwaOnly") {
      cfg.pwaOnly = val !== "false" && val !== "0";
    } else if (key === "includeImages") {
      cfg.includeImages = val === "true" || val === "1";
    } else if (key === "position" && (val === "left" || val === "right")) {
      cfg.position = val;
    }
  }
  return cfg;
}

function findHeaderKey(headers, lowerName) {
  if (!headers || typeof headers !== "object") return null;
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lowerName) return k;
  }
  return null;
}

function extractDirectiveNonce(cspValue, directiveName) {
  const directives = cspValue.split(";");
  for (const raw of directives) {
    const dir = raw.trim();
    if (!dir) continue;
    const lower = dir.toLowerCase();
    if (lower === directiveName || lower.startsWith(directiveName + " ")) {
      const m = dir.match(/'nonce-([A-Za-z0-9+/=_-]+)'/);
      return { found: true, directive: dir, nonce: m ? m[1] : null, hasUnsafeInline: lower.includes("'unsafe-inline'") };
    }
  }
  return { found: false, directive: "", nonce: null, hasUnsafeInline: false };
}

function appendNonceToDirective(cspValue, targetDirective, nonceToken) {
  const parts = cspValue.split(";");
  let updated = false;
  const nextParts = parts.map((raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return raw;
    const lower = trimmed.toLowerCase();
    if (!updated && (lower === targetDirective || lower.startsWith(targetDirective + " "))) {
      updated = true;
      return `${trimmed} 'nonce-${nonceToken}'`;
    }
    return trimmed;
  });
  return updated ? nextParts.filter(Boolean).join("; ") : cspValue;
}

function resolveCspForInjection(headers) {
  const cspKey = findHeaderKey(headers, "content-security-policy");
  if (!cspKey || typeof headers[cspKey] !== "string" || !headers[cspKey].trim()) {
    return { scriptNonce: "", styleNonce: "", updatedHeaders: null };
  }

  let csp = headers[cspKey];
  let modified = false;

  const scriptDir = extractDirectiveNonce(csp, "script-src");
  const defaultDir = extractDirectiveNonce(csp, "default-src");
  const effectiveScript = scriptDir.found ? scriptDir : defaultDir;
  let scriptNonce = "";

  if (effectiveScript.found) {
    if (effectiveScript.nonce) {
      scriptNonce = effectiveScript.nonce;
    } else if (!effectiveScript.hasUnsafeInline) {
      scriptNonce = `surgepwa${Date.now().toString(36)}`;
      const targetName = scriptDir.found ? "script-src" : "default-src";
      csp = appendNonceToDirective(csp, targetName, scriptNonce);
      modified = true;
    }
  }

  const styleDir = extractDirectiveNonce(csp, "style-src");
  const effectiveStyle = styleDir.found ? styleDir : defaultDir;
  let styleNonce = "";
  if (effectiveStyle.found && effectiveStyle.nonce) {
    styleNonce = effectiveStyle.nonce;
  } else if (effectiveStyle.found && !effectiveStyle.hasUnsafeInline && scriptNonce) {
    const targetName = styleDir.found ? "style-src" : "default-src";
    csp = appendNonceToDirective(csp, targetName, scriptNonce);
    styleNonce = scriptNonce;
    modified = true;
  }

  if (!modified) {
    return { scriptNonce, styleNonce, updatedHeaders: null };
  }

  const nextHeaders = Object.assign({}, headers);
  nextHeaders[cspKey] = csp;
  const clKey = findHeaderKey(nextHeaders, "content-length");
  if (clKey) delete nextHeaders[clKey];
  return { scriptNonce, styleNonce, updatedHeaders: nextHeaders };
}

/**
 * Browser-side PWA HTML Snapshot Exporter.
 * Serialized into target HTML via Function.prototype.toString() so every token
 * remains real, syntax-checked, and statically audited JavaScript.
 */
function pwaExporterClient(config) {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.self !== window.top) return;
  if (window.__surgePwaExporterLoaded) return;
  window.__surgePwaExporterLoaded = true;

  const isStandalone = Boolean(
    window.navigator.standalone === true ||
      (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches)
  );
  if (config.pwaOnly && !isStandalone) return;

  const HOST_ATTR = "data-surge-pwa-exporter";
  const IDX_ATTR = "data-spe-idx";
  const MAX_IMG_DIM = 1600;
  const MAX_IMG_TOTAL_BYTES = 8 * 1024 * 1024;
  let lastAnnouncement = "";
  let toastTimer = null;

  function toAbsUrl(rawUrl, baseHref) {
    if (!rawUrl || typeof rawUrl !== "string") return rawUrl;
    const trimmed = rawUrl.trim();
    if (
      !trimmed ||
      trimmed.startsWith("#") ||
      trimmed.startsWith("data:") ||
      trimmed.startsWith("blob:") ||
      trimmed.startsWith("mailto:") ||
      trimmed.startsWith("tel:") ||
      trimmed.startsWith("javascript:")
    ) {
      return rawUrl;
    }
    try {
      return new URL(trimmed, baseHref).href;
    } catch (_) {
      return rawUrl;
    }
  }

  function rewriteCssUrls(cssText, sheetHref) {
    if (!sheetHref || !cssText || !cssText.includes("url(")) return cssText;
    return cssText.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, quote, target) => {
      const abs = toAbsUrl(target, sheetHref);
      if (!abs || abs === target) return full;
      const safe = abs.replace(/"/g, "%22");
      return `url("${safe}")`;
    });
  }

  function rewriteSrcset(srcset, baseHref) {
    if (!srcset || typeof srcset !== "string") return srcset;
    return srcset
      .split(",")
      .map((entry) => {
        const parts = entry.trim().split(/\s+/);
        if (!parts[0]) return entry;
        parts[0] = toAbsUrl(parts[0], baseHref);
        return parts.join(" ");
      })
      .join(", ");
  }

  function buildFilename(withImages) {
    const rawTitle = (document.title || location.hostname || "page").trim();
    const safeTitle = rawTitle
      .replace(/[\\/:*?"<>|\r\n\t]+/g, "_")
      .replace(/\s+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 56);
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp =
      String(d.getFullYear()) +
      pad(d.getMonth() + 1) +
      pad(d.getDate()) +
      "-" +
      pad(d.getHours()) +
      pad(d.getMinutes()) +
      pad(d.getSeconds());
    const suffix = withImages ? "_img" : "";
    return `${safeTitle || "pwa-page"}_${stamp}${suffix}.html`;
  }

  function measureSafeAreaInsets(probeEl) {
    if (!probeEl || typeof getComputedStyle !== "function") {
      return { top: "0px", right: "0px", bottom: "0px", left: "0px" };
    }
    const cs = getComputedStyle(probeEl);
    return {
      top: cs.paddingTop || "0px",
      right: cs.paddingRight || "0px",
      bottom: cs.paddingBottom || "0px",
      left: cs.paddingLeft || "0px",
    };
  }

  function collectDiagnostics(probeEl) {
    const vpMeta = document.querySelector('meta[name="viewport"]');
    const vv = window.visualViewport;
    const vw = window.innerWidth;
    const overflowEls = [];
    const allEls = document.querySelectorAll("body *");
    const limit = Math.min(allEls.length, 1500);
    for (let i = 0; i < limit; i++) {
      const el = allEls[i];
      if (el.hasAttribute(HOST_ATTR)) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.right > vw + 2) {
        overflowEls.push({
          tag: el.tagName,
          cls: typeof el.className === "string" ? el.className.trim().slice(0, 60) : "",
          left: Math.round(r.left),
          right: Math.round(r.right),
          width: Math.round(r.width),
        });
        if (overflowEls.length >= 12) break;
      }
    }
    return {
      url: location.href,
      title: document.title,
      savedAt: new Date().toISOString(),
      displayMode: isStandalone ? "standalone" : "browser",
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body ? document.body.scrollWidth : 0,
      screenWidth: window.screen ? window.screen.width : 0,
      screenHeight: window.screen ? window.screen.height : 0,
      devicePixelRatio: window.devicePixelRatio || 1,
      visualViewport: vv
        ? {
            width: Math.round(vv.width),
            height: Math.round(vv.height),
            scale: Number(vv.scale.toFixed(2)),
            offsetLeft: Math.round(vv.offsetLeft),
            offsetTop: Math.round(vv.offsetTop),
          }
        : null,
      safeAreaInsets: measureSafeAreaInsets(probeEl),
      viewportMeta: vpMeta ? vpMeta.getAttribute("content") : null,
      styleSheetCount: document.styleSheets ? document.styleSheets.length : 0,
      adoptedStyleSheetCount: document.adoptedStyleSheets ? document.adoptedStyleSheets.length : 0,
      overflowSample: overflowEls,
      userAgent: navigator.userAgent,
    };
  }

  function inlineImageToDataUrl(liveImg, remainingBytes) {
    if (!liveImg || !liveImg.complete || !liveImg.naturalWidth || !liveImg.naturalHeight) {
      return null;
    }
    const curSrc = liveImg.currentSrc || liveImg.getAttribute("src") || "";
    if (!curSrc || curSrc.startsWith("data:")) return null;
    try {
      const scale = Math.min(1, MAX_IMG_DIM / Math.max(liveImg.naturalWidth, liveImg.naturalHeight));
      const w = Math.max(1, Math.round(liveImg.naturalWidth * scale));
      const h = Math.max(1, Math.round(liveImg.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(liveImg, 0, 0, w, h);
      const dataUrl = canvas.toDataURL("image/webp", 0.82);
      const result = dataUrl.startsWith("data:image/webp") ? dataUrl : canvas.toDataURL("image/jpeg", 0.82);
      if (result.length > remainingBytes) return null;
      return result;
    } catch (_) {
      return null;
    }
  }

  function buildSnapshotHtml(withImages, probeEl) {
    const baseHref = location.href;
    const diag = collectDiagnostics(probeEl);
    const taggedNodes = [];
    const sheetInfoByIdx = new Map();
    const imgByIdx = new Map();
    const formByIdx = new Map();
    let seq = 0;

    function tagLive(el) {
      if (!el || el.nodeType !== 1) return null;
      let id = el.getAttribute(IDX_ATTR);
      if (!id) {
        id = String(++seq);
        el.setAttribute(IDX_ATTR, id);
        taggedNodes.push(el);
      }
      return id;
    }

    let inlinedSheets = 0;
    let externalSheets = 0;
    let adoptedCount = 0;
    let inlinedImages = 0;
    let remainingImgBudget = MAX_IMG_TOTAL_BYTES;

    let cloneRoot;
    try {
      // 1. Index all live stylesheets (captures CSS-in-JS insertRule & readable <link> sheets)
      const sheets = document.styleSheets ? Array.from(document.styleSheets) : [];
      for (const sheet of sheets) {
        const owner = sheet.ownerNode;
        if (!owner || owner.nodeType !== 1) continue;
        if (owner.closest && owner.closest(`[${HOST_ATTR}]`)) continue;
        const idx = tagLive(owner);
        let cssText = null;
        try {
          const rules = sheet.cssRules;
          if (rules && rules.length > 0) {
            const chunks = [];
            for (let i = 0; i < rules.length; i++) {
              chunks.push(rules[i].cssText);
            }
            cssText = rewriteCssUrls(chunks.join("\n"), sheet.href || baseHref);
          }
        } catch (_) {
          cssText = null;
        }
        sheetInfoByIdx.set(idx, {
          tagName: owner.tagName,
          href: sheet.href || "",
          media: sheet.media && sheet.media.mediaText ? sheet.media.mediaText : "",
          cssText,
        });
      }

      // 2. Index live form controls so typed/selected values survive cloning
      const formNodes = document.querySelectorAll("input, textarea, select");
      for (const node of formNodes) {
        if (node.closest && node.closest(`[${HOST_ATTR}]`)) continue;
        const idx = tagLive(node);
        formByIdx.set(idx, node);
      }

      // 3. Optionally index loaded images for canvas-based data URL inlining
      if (withImages) {
        const imgs = document.querySelectorAll("img");
        for (const img of imgs) {
          if (img.closest && img.closest(`[${HOST_ATTR}]`)) continue;
          const idx = tagLive(img);
          imgByIdx.set(idx, img);
        }
      }

      cloneRoot = document.documentElement.cloneNode(true);
    } finally {
      for (const el of taggedNodes) {
        el.removeAttribute(IDX_ATTR);
      }
    }

    // Remove our own widget & injected script, plus page scripts and CSP meta tags
    const removable = cloneRoot.querySelectorAll(
      `[${HOST_ATTR}], script, meta[http-equiv="Content-Security-Policy" i], link[rel="modulepreload" i], link[rel="preload" i][as="script" i]`
    );
    for (const el of removable) {
      el.remove();
    }

    // Apply live stylesheet contents into cloned <style> / <link> elements
    for (const [idx, info] of sheetInfoByIdx.entries()) {
      const clonedEl = cloneRoot.querySelector(`[${IDX_ATTR}="${idx}"]`);
      if (!clonedEl) continue;
      clonedEl.removeAttribute(IDX_ATTR);
      if (info.tagName === "STYLE") {
        if (info.cssText !== null) {
          clonedEl.textContent = info.cssText;
          inlinedSheets++;
        }
      } else if (info.tagName === "LINK") {
        if (info.cssText !== null) {
          const styleEl = document.createElement("style");
          styleEl.setAttribute("data-inlined-from", info.href || "stylesheet");
          if (info.media) styleEl.setAttribute("media", info.media);
          styleEl.textContent = info.cssText;
          clonedEl.replaceWith(styleEl);
          inlinedSheets++;
        } else {
          if (info.href) clonedEl.setAttribute("href", info.href);
          externalSheets++;
        }
      }
    }

    // Append document.adoptedStyleSheets if present
    let headEl = cloneRoot.querySelector("head");
    if (!headEl) {
      headEl = document.createElement("head");
      cloneRoot.insertBefore(headEl, cloneRoot.firstChild);
    }
    if (document.adoptedStyleSheets && document.adoptedStyleSheets.length > 0) {
      for (const sheet of document.adoptedStyleSheets) {
        try {
          const rules = sheet.cssRules;
          if (!rules || rules.length === 0) continue;
          const chunks = [];
          for (let i = 0; i < rules.length; i++) chunks.push(rules[i].cssText);
          const styleEl = document.createElement("style");
          styleEl.setAttribute("data-adopted-sheet", "1");
          styleEl.textContent = rewriteCssUrls(chunks.join("\n"), baseHref);
          headEl.appendChild(styleEl);
          adoptedCount++;
        } catch (_) {
          // Skip unreadable adopted sheet
        }
      }
    }

    // Apply live form values to clone
    for (const [idx, liveEl] of formByIdx.entries()) {
      const clonedEl = cloneRoot.querySelector(`[${IDX_ATTR}="${idx}"]`);
      if (!clonedEl) continue;
      clonedEl.removeAttribute(IDX_ATTR);
      if (liveEl.tagName === "TEXTAREA") {
        clonedEl.textContent = liveEl.value;
      } else if (liveEl.tagName === "SELECT") {
        const liveOpts = liveEl.options;
        const cloneOpts = clonedEl.options;
        for (let i = 0; i < Math.min(liveOpts.length, cloneOpts.length); i++) {
          if (liveOpts[i].selected) cloneOpts[i].setAttribute("selected", "");
          else cloneOpts[i].removeAttribute("selected");
        }
      } else if (liveEl.tagName === "INPUT") {
        const inputType = (liveEl.type || "").toLowerCase();
        if (inputType === "checkbox" || inputType === "radio") {
          if (liveEl.checked) clonedEl.setAttribute("checked", "");
          else clonedEl.removeAttribute("checked");
        } else if (inputType !== "file") {
          clonedEl.setAttribute("value", liveEl.value);
        }
      }
    }

    // Optional canvas-based image inlining (same-origin / CORS images only)
    for (const [idx, liveImg] of imgByIdx.entries()) {
      const clonedImg = cloneRoot.querySelector(`[${IDX_ATTR}="${idx}"]`);
      if (!clonedImg) continue;
      clonedImg.removeAttribute(IDX_ATTR);
      const dataUrl = inlineImageToDataUrl(liveImg, remainingImgBudget);
      if (dataUrl) {
        remainingImgBudget -= dataUrl.length;
        clonedImg.setAttribute("src", dataUrl);
        clonedImg.removeAttribute("srcset");
        inlinedImages++;
      }
    }

    // Clean any lingering index attributes and absolutize resource URLs
    const remainingTagged = cloneRoot.querySelectorAll(`[${IDX_ATTR}]`);
    for (const el of remainingTagged) el.removeAttribute(IDX_ATTR);

    const urlElements = cloneRoot.querySelectorAll("[src], [href], [poster], [srcset]");
    for (const el of urlElements) {
      if (el.hasAttribute("src")) el.setAttribute("src", toAbsUrl(el.getAttribute("src"), baseHref));
      if (el.hasAttribute("href")) el.setAttribute("href", toAbsUrl(el.getAttribute("href"), baseHref));
      if (el.hasAttribute("poster")) el.setAttribute("poster", toAbsUrl(el.getAttribute("poster"), baseHref));
      if (el.hasAttribute("srcset")) el.setAttribute("srcset", rewriteSrcset(el.getAttribute("srcset"), baseHref));
    }

    if (!headEl.querySelector("meta[charset]")) {
      const mc = document.createElement("meta");
      mc.setAttribute("charset", "utf-8");
      headEl.insertBefore(mc, headEl.firstChild);
    }
    if (!headEl.querySelector("base[href]")) {
      const baseEl = document.createElement("base");
      baseEl.setAttribute("href", baseHref);
      headEl.insertBefore(baseEl, headEl.firstChild);
    }

    const safeComment = (v) => String(v ?? "").replace(/--/g, "- -");
    const sa = diag.safeAreaInsets;
    const vvStr = diag.visualViewport
      ? `${diag.visualViewport.width}x${diag.visualViewport.height}@${diag.visualViewport.scale}`
      : "n/a";
    const metaHeader = [
      "<!--",
      "  Saved by Surge PWA HTML Exporter",
      `  URL: ${safeComment(diag.url)}`,
      `  SavedAt: ${safeComment(diag.savedAt)}`,
      `  DisplayMode: ${safeComment(diag.displayMode)}`,
      `  Viewport: inner=${diag.innerWidth}x${diag.innerHeight} docScrollW=${diag.docScrollWidth} visual=${vvStr} screen=${diag.screenWidth}x${diag.screenHeight} dpr=${diag.devicePixelRatio}`,
      `  SafeAreaInsets: top=${sa.top} right=${sa.right} bottom=${sa.bottom} left=${sa.left}`,
      `  ViewportMeta: ${safeComment(diag.viewportMeta)}`,
      `  Stylesheets: inlined=${inlinedSheets} external=${externalSheets} adopted=${adoptedCount} inlinedImages=${inlinedImages}`,
      "-->",
    ].join("\n");

    const html = `<!DOCTYPE html>\n${metaHeader}\n${cloneRoot.outerHTML}`;
    return {
      html,
      stats: {
        bytes: html.length,
        inlinedSheets,
        externalSheets,
        adoptedCount,
        inlinedImages,
      },
    };
  }

  function legacyCopy(text) {
    const previousFocus = document.activeElement;
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.insetBlockStart = "0";
    field.style.opacity = "0";
    document.body.appendChild(field);
    field.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (_) {
      ok = false;
    } finally {
      field.remove();
      if (previousFocus && typeof previousFocus.focus === "function") {
        previousFocus.focus({ preventScroll: true });
      }
    }
    return ok;
  }

  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {
        // Fall through to execCommand fallback
      }
    }
    return legacyCopy(text);
  }

  function formatKb(bytes) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function triggerBlobDownload(html, filename) {
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.rel = "noopener";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  }

  async function shareOrDownloadHtml(html, filename, showToast) {
    const sizeLabel = formatKb(html.length);
    if (typeof File === "function" && typeof navigator.share === "function") {
      try {
        const file = new File([html], filename, { type: "text/html;charset=utf-8" });
        const canShareFiles =
          typeof navigator.canShare !== "function" || navigator.canShare({ files: [file] });
        if (canShareFiles) {
          await navigator.share({ files: [file], title: document.title || filename });
          showToast(`已导出 ${sizeLabel}`);
          return;
        }
      } catch (err) {
        if (err && err.name === "AbortError") {
          showToast("已取消分享");
          return;
        }
      }
    }

    try {
      triggerBlobDownload(html, filename);
      showToast(`已触发下载 (${sizeLabel})`);
      return;
    } catch (_) {
      // Fall back to clipboard copy
    }

    const copied = await copyText(html);
    showToast(copied ? `已复制 HTML (${sizeLabel})` : "导出失败，请重试");
  }

  function mountUi() {
    if (!document.documentElement || document.documentElement.querySelector(`[${HOST_ATTR}="ui"]`)) {
      return;
    }

    const host = document.createElement("div");
    host.setAttribute(HOST_ATTR, "ui");
    const shadow = host.attachShadow({ mode: "open" });

    const sideProp = config.position === "left" ? "inset-inline-start" : "inset-inline-end";
    const sideInset = config.position === "left" ? "env(safe-area-inset-left, 0px)" : "env(safe-area-inset-right, 0px)";
    const alignItems = config.position === "left" ? "flex-start" : "flex-end";

    const css = `
      :host {
        all: initial;
        position: fixed;
        inset-block-end: calc(18px + env(safe-area-inset-bottom, 0px));
        ${sideProp}: calc(14px + ${sideInset});
        z-index: 2147483647;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
        color-scheme: light dark;
      }
      .sa-probe {
        position: fixed;
        inline-size: 0;
        block-size: 0;
        visibility: hidden;
        pointer-events: none;
        padding-block-start: env(safe-area-inset-top, 0px);
        padding-inline-end: env(safe-area-inset-right, 0px);
        padding-block-end: env(safe-area-inset-bottom, 0px);
        padding-inline-start: env(safe-area-inset-left, 0px);
      }
      .wrap {
        display: flex;
        flex-direction: column;
        align-items: ${alignItems};
        gap: 8px;
      }
      .toast {
        max-inline-size: 240px;
        padding: 7px 12px;
        border-radius: 999px;
        font-size: 12px;
        line-height: 1.3;
        font-weight: 500;
        color: #ffffff;
        background: rgba(20, 20, 24, 0.9);
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.22);
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.18s ease;
      }
      .toast[data-visible="1"] {
        opacity: 1;
      }
      .menu {
        display: flex;
        flex-direction: column;
        min-inline-size: 184px;
        padding: 6px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.94);
        border: 1px solid rgba(0, 0, 0, 0.08);
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.18);
        backdrop-filter: blur(18px);
        -webkit-backdrop-filter: blur(18px);
        gap: 4px;
      }
      .menu[hidden] {
        display: none;
      }
      .menu button {
        all: unset;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        justify-content: space-between;
        min-block-size: 38px;
        padding: 0 12px;
        border-radius: 10px;
        font-size: 13px;
        font-weight: 500;
        color: #1c1c1e;
        cursor: pointer;
        -webkit-tap-highlight-color: transparent;
      }
      .menu button:active,
      .menu button:focus-visible {
        background: rgba(0, 122, 255, 0.12);
        outline: none;
      }
      .menu button.dim {
        color: #6e6e73;
        font-size: 12px;
      }
      .pill {
        all: unset;
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-inline-size: 44px;
        min-block-size: 44px;
        padding: 0 13px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0.02em;
        color: #ffffff;
        background: rgba(28, 28, 30, 0.78);
        border: 1px solid rgba(255, 255, 255, 0.22);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.22);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        cursor: pointer;
        user-select: none;
        -webkit-user-select: none;
        -webkit-tap-highlight-color: transparent;
      }
      .pill:active {
        transform: scale(0.95);
      }
      @media (prefers-color-scheme: dark) {
        .menu {
          background: rgba(34, 34, 38, 0.94);
          border-color: rgba(255, 255, 255, 0.14);
        }
        .menu button {
          color: #f2f2f7;
        }
        .menu button.dim {
          color: #aeaeb2;
        }
        .pill {
          background: rgba(44, 44, 46, 0.84);
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .toast { transition: none; }
        .pill:active { transform: none; }
      }
    `;

    let appliedSheet = false;
    if (typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in shadow) {
      try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        shadow.adoptedStyleSheets = [sheet];
        appliedSheet = true;
      } catch (_) {
        appliedSheet = false;
      }
    }
    if (!appliedSheet) {
      const styleEl = document.createElement("style");
      if (config.styleNonce) styleEl.setAttribute("nonce", config.styleNonce);
      styleEl.textContent = css;
      shadow.appendChild(styleEl);
    }

    const probe = document.createElement("div");
    probe.className = "sa-probe";
    shadow.appendChild(probe);

    const wrap = document.createElement("div");
    wrap.className = "wrap";

    const toast = document.createElement("div");
    toast.className = "toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");

    const menu = document.createElement("div");
    menu.className = "menu";
    menu.setAttribute("role", "menu");
    menu.hidden = true;

    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "pill";
    pill.textContent = "HTML";
    pill.setAttribute("aria-label", "PWA 导出网页工具");
    pill.setAttribute("aria-expanded", "false");

    function showToast(msg) {
      if (toastTimer) clearTimeout(toastTimer);
      let nextMsg = msg;
      if (nextMsg === lastAnnouncement) nextMsg += "\u00A0";
      lastAnnouncement = nextMsg;
      toast.textContent = nextMsg;
      toast.setAttribute("data-visible", "1");
      toastTimer = setTimeout(() => {
        toast.removeAttribute("data-visible");
        toast.textContent = "";
      }, 2600);
    }

    function setMenuOpen(open) {
      menu.hidden = !open;
      pill.setAttribute("aria-expanded", open ? "true" : "false");
    }

    function addMenuItem(label, handler, isDim) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("role", "menuitem");
      if (isDim) btn.className = "dim";
      btn.textContent = label;
      btn.addEventListener("click", () => {
        setMenuOpen(false);
        handler();
      });
      menu.appendChild(btn);
    }

    addMenuItem("导出 HTML（样式+文本）", async () => {
      showToast("正在打包 HTML...");
      const snap = buildSnapshotHtml(Boolean(config.includeImages), probe);
      await shareOrDownloadHtml(snap.html, buildFilename(Boolean(config.includeImages)), showToast);
    });

    addMenuItem("导出含图 HTML（本地内联）", async () => {
      showToast("正在打包含图 HTML...");
      const snap = buildSnapshotHtml(true, probe);
      await shareOrDownloadHtml(snap.html, buildFilename(true), showToast);
    });

    addMenuItem("复制 HTML 源码", async () => {
      const snap = buildSnapshotHtml(false, probe);
      const ok = await copyText(snap.html);
      showToast(ok ? `已复制 HTML (${formatKb(snap.stats.bytes)})` : "复制失败");
    });

    addMenuItem("复制视口 / DOM 诊断", async () => {
      const diagJson = JSON.stringify(collectDiagnostics(probe), null, 2);
      const ok = await copyText(diagJson);
      showToast(ok ? "已复制视口诊断 JSON" : "复制失败");
    });

    addMenuItem(
      "隐藏按钮（本次浏览）",
      () => {
        host.remove();
      },
      true
    );

    pill.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMenuOpen(menu.hidden);
    });

    document.addEventListener(
      "click",
      (ev) => {
        if (menu.hidden) return;
        const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
        if (!path.includes(host)) setMenuOpen(false);
      },
      true
    );

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !menu.hidden) setMenuOpen(false);
    });

    wrap.appendChild(toast);
    wrap.appendChild(menu);
    wrap.appendChild(pill);
    shadow.appendChild(wrap);
    document.documentElement.appendChild(host);

    // Expose programmatic helper for local automated verification & debugging
    window.__surgePwaExporter = {
      buildSnapshotHtml: (withImages) => buildSnapshotHtml(Boolean(withImages), probe),
      collectDiagnostics: () => collectDiagnostics(probe),
    };
  }

  function scheduleMount() {
    setTimeout(mountUi, 450);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scheduleMount, { once: true });
  } else {
    scheduleMount();
  }
}

function injectIntoHtmlResponse(body, headers, rawArg) {
  if (typeof body !== "string" || !body) return null;
  if (body.includes("data-surge-pwa-exporter")) return null;

  const ctKey = findHeaderKey(headers, "content-type");
  const ctVal = ctKey && typeof headers[ctKey] === "string" ? headers[ctKey].toLowerCase() : "";
  if (ctVal && !ctVal.includes("text/html") && !ctVal.includes("application/xhtml+xml")) {
    return null;
  }

  const closeBodyIdx = body.search(/<\/body\s*>/i);
  const closeHtmlIdx = closeBodyIdx === -1 ? body.search(/<\/html\s*>/i) : -1;
  const insertIdx = closeBodyIdx !== -1 ? closeBodyIdx : closeHtmlIdx;
  if (insertIdx === -1) return null;

  const cfg = parseArgs(rawArg);
  const cspInfo = resolveCspForInjection(headers || {});
  const clientCfg = {
    pwaOnly: cfg.pwaOnly,
    includeImages: cfg.includeImages,
    position: cfg.position,
    styleNonce: cspInfo.styleNonce,
  };

  const nonceAttr = cspInfo.scriptNonce ? ` nonce="${cspInfo.scriptNonce}"` : "";
  const cfgJson = JSON.stringify(clientCfg).replace(/</g, "\\u003c");
  const snippet = `<script${nonceAttr} data-surge-pwa-exporter="1">(${pwaExporterClient.toString()})(${cfgJson});</script>`;
  const nextBody = body.slice(0, insertIdx) + snippet + body.slice(insertIdx);

  return cspInfo.updatedHeaders ? { body: nextBody, headers: cspInfo.updatedHeaders } : { body: nextBody };
}

(() => {
  try {
    if (typeof $response === "undefined" || !$response) {
      $done({});
      return;
    }
    const status = Number($response.status ?? $response.statusCode ?? 200);
    if (status < 200 || status >= 300) {
      $done({});
      return;
    }
    const out = injectIntoHtmlResponse(
      $response.body,
      $response.headers || {},
      typeof $argument === "string" ? $argument : ""
    );
    $done(out || {});
  } catch (err) {
    console.log(`[PWAHtmlExporter] skip on error: ${err && err.message ? err.message : err}`);
    $done({});
  }
})();
