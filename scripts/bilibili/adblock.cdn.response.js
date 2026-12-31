// BiliBili ADBlock — Lightweight Pure-JSC gRPC CDN Optimizer (Hawk-Song/surge)
// Handles bilibili.app.show.v1.Popular/Index and bilibili.app.interface.v1.History/CursorV2
// wire-format player_preload CDN rewriting in pure JSC (~15 KB, zero protobuf-ts schemas,
// zero WKWebView) instead of loading the 1.13 MB Protobuf bundle (adblock.response.js).
"use strict";

(() => {
  if (typeof $response === "undefined" || !$response || typeof $request === "undefined" || !$request || typeof $request.url !== "string") {
    if (typeof $done === "function") $done({});
    return;
  }

  // US-region default: CDN.Host=3 (upos-sz-mirroraliov.bilivideo.com)
  const PCDN_HOSTS = [
    "upos-sz-mirrorali.bilivideo.com",
    "upos-sz-mirroralib.bilivideo.com",
    "upos-sz-mirroralio1.bilivideo.com",
    "upos-sz-mirroraliov.bilivideo.com",
    "upos-sz-mirrorcos.bilivideo.com",
    "upos-sz-mirrorcosb.bilivideo.com",
    "upos-sz-mirrorcoso1.bilivideo.com",
    "upos-sz-mirrorcosov.bilivideo.com",
    "upos-sz-mirrorhw.bilivideo.com",
    "upos-sz-mirrorhwo1.bilivideo.com",
    "upos-sz-mirror08c.bilivideo.com",
    "upos-sz-mirrorhwov.bilivideo.com",
  ];
  // .pop() picks from the end first: overseas mirrors preferred for US default
  const FALLBACK_MIRRORS = [
    "upos-sz-mirrorcos.bilivideo.com",
    "upos-sz-mirrorali.bilivideo.com",
    "upos-sz-mirrorhwov.bilivideo.com",
    "upos-sz-mirrorcosov.bilivideo.com",
    "upos-sz-mirroraliov.bilivideo.com",
  ];
  const GRPC_HOSTS = new Set([
    "grpc.bilibili.com",
    "grpc.biliapi.net",
    "app.biliapi.net",
    "app.bilibili.com",
    "app.biliapi.com",
  ]);
  const RE_VRES = /^\/v\d\/resource\//;
  const RE_IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
  const RE_UPOS_GOOD = /^(?:upos-\w+-(?!302)[^.]+|(?:upos|proxy)-tf-[^.]+)\.(?:bilivideo|akamaized)\.(?:com|net)$/;
  const RE_UPOS_NON_ALI_COS = /^upos-\w+-mirror(?!cos|ali)/;
  const UTF8_DECODER = typeof TextDecoder === "function" ? new TextDecoder("utf-8", { fatal: false }) : null;
  const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;

  function decodeUtf8(buf) {
    if (UTF8_DECODER) return UTF8_DECODER.decode(buf);
    let hex = "";
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      hex += "%" + (b < 16 ? "0" : "") + b.toString(16);
    }
    return decodeURIComponent(hex);
  }

  function encodeUtf8(str) {
    if (UTF8_ENCODER) return UTF8_ENCODER.encode(str);
    const enc = encodeURIComponent(str);
    const out = [];
    for (let i = 0; i < enc.length; i++) {
      if (enc.charCodeAt(i) === 37 && i + 2 < enc.length) {
        out.push(parseInt(enc.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        out.push(enc.charCodeAt(i));
      }
    }
    return new Uint8Array(out);
  }

  function lookup(obj, key) {
    if (!obj || typeof obj !== "object") return undefined;
    if (key in obj) return obj[key];
    let cur = obj;
    for (const seg of key.split(".")) {
      if (!cur || typeof cur !== "object" || !(seg in cur)) return undefined;
      cur = cur[seg];
    }
    return cur;
  }

  function parseArgs() {
    const cfg = { CDNOptimize: true, CDNHost: 3 };
    const rawMap = {};
    try {
      if (typeof $argument === "string" && $argument) {
        const trimmed = $argument.trim();
        if (trimmed.startsWith("{")) {
          Object.assign(rawMap, JSON.parse(trimmed));
        } else {
          for (const part of trimmed.split("&")) {
            const eq = part.indexOf("=");
            if (eq < 0) continue;
            rawMap[part.slice(0, eq).trim()] = part.slice(eq + 1).trim().replace(/^"(.*)"$/, "$1");
          }
        }
      } else if ($argument && typeof $argument === "object") {
        Object.assign(rawMap, $argument);
      }
    } catch {}
    if (lookup(rawMap, "Storage") === "database") return cfg;
    const opt = lookup(rawMap, "CDN.Optimize");
    if (opt === false || opt === 0 || opt === "false" || opt === "0") cfg.CDNOptimize = false;
    else if (opt === true || opt === 1 || opt === "true" || opt === "1") cfg.CDNOptimize = true;
    const rawHost = lookup(rawMap, "CDN.Host");
    if (rawHost !== undefined) {
      const idx = Number.parseInt(String(rawHost), 10);
      if (Number.isInteger(idx) && idx >= 0 && idx < PCDN_HOSTS.length) cfg.CDNHost = idx;
    }
    return cfg;
  }

  // Minimal RFC 1952 + RFC 1951 gunzip fallback (only invoked if $utils.ungzip is unavailable)
  function gunzipFallback(src) {
    if (src.length < 18 || src[0] !== 0x1f || src[1] !== 0x8b || src[2] !== 8) return null;
    const flg = src[3];
    let pos = 10;
    if (flg & 4) {
      if (pos + 2 > src.length) return null;
      pos += 2 + (src[pos] | (src[pos + 1] << 8));
    }
    if (flg & 8) while (pos < src.length && src[pos++] !== 0) {}
    if (flg & 16) while (pos < src.length && src[pos++] !== 0) {}
    if (flg & 2) pos += 2;
    if (pos >= src.length - 8) return null;

    const end = src.length - 8;
    let bitBuf = 0;
    let bitCnt = 0;
    const needBits = (n) => {
      while (bitCnt < n) {
        if (pos >= end) throw new Error("EOF");
        bitBuf |= src[pos++] << bitCnt;
        bitCnt += 8;
      }
      const val = bitBuf & ((1 << n) - 1);
      bitBuf >>>= n;
      bitCnt -= n;
      return val;
    };

    const buildTree = (lengths, num) => {
      const counts = new Int32Array(16);
      let maxBits = 0;
      for (let i = 0; i < num; i++) {
        const l = lengths[i];
        if (l) {
          counts[l]++;
          if (l > maxBits) maxBits = l;
        }
      }
      if (maxBits === 0) return { maxBits: 0, table: new Int32Array(0) };
      const offsets = new Int32Array(16);
      for (let b = 1; b < 15; b++) offsets[b + 1] = offsets[b] + counts[b];
      const syms = new Int32Array(num);
      for (let i = 0; i < num; i++) {
        const l = lengths[i];
        if (l) syms[offsets[l]++] = i;
      }
      const table = new Int32Array(1 << maxBits);
      let code = 0;
      let idx = 0;
      for (let len = 1; len <= maxBits; len++) {
        for (let k = 0; k < counts[len]; k++) {
          let rev = 0;
          let tmp = code;
          for (let r = 0; r < len; r++) {
            rev = (rev << 1) | (tmp & 1);
            tmp >>>= 1;
          }
          const entry = (syms[idx++] << 5) | len;
          const step = 1 << len;
          for (let fill = rev; fill < table.length; fill += step) table[fill] = entry;
          code++;
        }
        code <<= 1;
      }
      return { maxBits, table };
    };

    const readSym = (tree) => {
      while (bitCnt < tree.maxBits && pos < end) {
        bitBuf |= src[pos++] << bitCnt;
        bitCnt += 8;
      }
      const entry = tree.table[bitBuf & ((1 << tree.maxBits) - 1)];
      const len = entry & 31;
      if (!len || len > bitCnt) throw new Error("Bad Huffman code");
      bitBuf >>>= len;
      bitCnt -= len;
      return entry >>> 5;
    };

    const LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
    const LEN_EXT = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
    const DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
    const DIST_EXT = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
    const CL_ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

    let fixedLit = null;
    let fixedDist = null;
    const getFixed = () => {
      if (!fixedLit) {
        const ll = new Uint8Array(288);
        ll.fill(8, 0, 144);
        ll.fill(9, 144, 256);
        ll.fill(7, 256, 280);
        ll.fill(8, 280, 288);
        const dl = new Uint8Array(32);
        dl.fill(5);
        fixedLit = buildTree(ll, 288);
        fixedDist = buildTree(dl, 32);
      }
      return [fixedLit, fixedDist];
    };

    let out = new Uint8Array(Math.max(256, src.length * 3));
    let outLen = 0;
    const ensure = (extra) => {
      if (outLen + extra <= out.length) return;
      let nextLen = out.length * 2;
      while (nextLen < outLen + extra) nextLen *= 2;
      const next = new Uint8Array(nextLen);
      next.set(out.subarray(0, outLen));
      out = next;
    };

    let bfinal = 0;
    while (!bfinal) {
      bfinal = needBits(1);
      const btype = needBits(2);
      if (btype === 0) {
        bitBuf = 0;
        bitCnt = 0;
        if (pos + 4 > end) throw new Error("EOF");
        const len = src[pos] | (src[pos + 1] << 8);
        pos += 4;
        if (pos + len > end) throw new Error("EOF");
        ensure(len);
        out.set(src.subarray(pos, pos + len), outLen);
        outLen += len;
        pos += len;
      } else if (btype === 1 || btype === 2) {
        let litTree;
        let distTree;
        if (btype === 1) {
          [litTree, distTree] = getFixed();
        } else {
          const hlit = needBits(5) + 257;
          const hdist = needBits(5) + 1;
          const hclen = needBits(4) + 4;
          const clLens = new Uint8Array(19);
          for (let i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = needBits(3);
          const clTree = buildTree(clLens, 19);
          const total = hlit + hdist;
          const lens = new Uint8Array(total);
          let i = 0;
          while (i < total) {
            const sym = readSym(clTree);
            if (sym < 16) {
              lens[i++] = sym;
            } else if (sym === 16) {
              const rep = needBits(2) + 3;
              const prev = i > 0 ? lens[i - 1] : 0;
              for (let r = 0; r < rep && i < total; r++) lens[i++] = prev;
            } else if (sym === 17) {
              const rep = needBits(3) + 3;
              i += rep;
            } else {
              const rep = needBits(7) + 11;
              i += rep;
            }
          }
          litTree = buildTree(lens, hlit);
          distTree = buildTree(lens.subarray(hlit), hdist);
        }
        for (;;) {
          const sym = readSym(litTree);
          if (sym < 256) {
            ensure(1);
            out[outLen++] = sym;
          } else if (sym === 256) {
            break;
          } else {
            const li = sym - 257;
            const length = LEN_BASE[li] + (LEN_EXT[li] ? needBits(LEN_EXT[li]) : 0);
            const di = readSym(distTree);
            const dist = DIST_BASE[di] + (DIST_EXT[di] ? needBits(DIST_EXT[di]) : 0);
            ensure(length);
            for (let k = 0; k < length; k++) {
              out[outLen] = out[outLen - dist];
              outLen++;
            }
          }
        }
      } else {
        throw new Error("Invalid deflate block");
      }
    }
    return out.subarray(0, outLen);
  }

  function classifyCdn(url) {
    if (
      RE_VRES.test(url.pathname) &&
      (
        RE_IPV4.test(url.hostname) ||
        url.hostname.endsWith(".mcdn.bilivideo.cn") ||
        url.hostname.endsWith(".mcdn.bilivideo.com") ||
        url.hostname.endsWith(".mcdn.bilivideo.net")
      )
    ) return 4;
    if (url.hostname.endsWith(".mountaintoys.cn") && url.pathname.startsWith("/v1/resource/")) return 5;
    if (url.pathname.startsWith("/upgcxcode/")) {
      const os = url.searchParams.get("os") || "";
      if (url.hostname === "upos-sz-mirror14b.bilivideo.com" || os === "mcdn" || os === "302ppio" || os === "bcache") return 2;
      if (RE_UPOS_GOOD.test(url.hostname)) return url.hostname.includes("mirror") ? 1 : 3;
      return 2;
    }
    return 6;
  }

  function rewriteCdn(raw, host) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      return { url: raw, priority: 6, hostname: null };
    }
    const priority = classifyCdn(url);
    const hostname = url.hostname;
    if (priority === 2 || (priority === 1 && RE_UPOS_NON_ALI_COS.test(url.hostname))) {
      url.protocol = "http";
      url.port = "";
      url.hostname = host;
      return { url: url.href, priority, hostname };
    }
    if (priority === 4) {
      const next = new URL("http://proxy-tf-all-ws.bilivideo.com/");
      next.searchParams.set("url", url.href);
      return { url: next.href, priority, hostname };
    }
    return { url: raw, priority, hostname };
  }

  function optimizeUrlList(urls, host) {
    const items = urls.map((raw, index) => ({ ...rewriteCdn(raw, host), raw, index }));
    const existingHosts = new Set([host]);
    let mirrorLike = null;
    for (const item of items) {
      if (item.priority === 1 || item.priority === 2) {
        existingHosts.add(item.hostname);
        if (!mirrorLike) mirrorLike = item.raw;
      }
    }
    let availableHosts = null;
    for (const item of items) {
      if (item.priority !== 5) continue;
      if (!availableHosts) availableHosts = FALLBACK_MIRRORS.filter((c) => !existingHosts.has(c));
      const nextHost = availableHosts.pop();
      if (mirrorLike && nextHost) {
        try {
          const next = new URL(mirrorLike);
          next.protocol = "http";
          next.port = "";
          next.hostname = nextHost;
          item.url = next.href;
        } catch {}
      }
    }
    return items.sort((a, b) => a.priority - b.priority || a.index - b.index).map((item) => item.url);
  }

  function optimizePreloadUri(raw, host) {
    if (typeof raw !== "string" || !raw.startsWith("bilibili:") || !raw.includes("player_preload=")) return raw;
    let url;
    let preload;
    try {
      url = new URL(raw);
      preload = JSON.parse(url.searchParams.get("player_preload"));
    } catch {
      return raw;
    }
    const dash = preload && preload.dash;
    if (!dash || typeof dash !== "object") return raw;
    const resources = [];
    if (Array.isArray(dash.video)) resources.push(...dash.video);
    if (Array.isArray(dash.audio)) resources.push(...dash.audio);
    if (dash.dolby && Array.isArray(dash.dolby.audio)) resources.push(...dash.dolby.audio);
    if (dash.solution && typeof dash.solution === "object") {
      for (const value of Object.values(dash.solution)) {
        if (value && Array.isArray(value.video)) resources.push(...value.video);
      }
    }
    let changed = false;
    for (const resource of resources) {
      if (!resource || typeof resource.base_url !== "string") continue;
      const original = [
        resource.base_url,
        ...(Array.isArray(resource.backup_url) ? resource.backup_url.filter((item) => typeof item === "string") : []),
      ];
      const sorted = optimizeUrlList(original, host);
      if (sorted.every((item, index) => item === original[index])) continue;
      resource.base_url = sorted[0];
      resource.backup_url = sorted.slice(1);
      changed = true;
    }
    if (!changed) return raw;
    url.searchParams.set("player_preload", JSON.stringify(preload));
    return url.href;
  }

  try {
    const url = new URL($request.url);
    if (!GRPC_HOSTS.has(url.hostname)) return $done({});
    const parts = url.pathname.split("/").filter(Boolean);
    const service = parts[0];
    const method = parts[1];
    const isTarget =
      (service === "bilibili.app.show.v1.Popular" && method === "Index") ||
      (service === "bilibili.app.interface.v1.History" && method === "CursorV2");
    if (!isTarget) return $done({});

    const cfg = parseArgs();
    if (!cfg.CDNOptimize) return $done({});
    const host = PCDN_HOSTS[cfg.CDNHost] || PCDN_HOSTS[3];

    const headers = $response.headers || {};
    const rawCt = headers["Content-Type"] ?? headers["content-type"] ?? "";
    const ct = String(rawCt).split(";")[0].trim().toLowerCase();
    if (ct && ct !== "application/grpc" && ct !== "application/grpc+proto") return $done({});

    const src = $response.bodyBytes
      ? new Uint8Array($response.bodyBytes)
      : $response.body instanceof Uint8Array
        ? $response.body
        : $response.body instanceof ArrayBuffer
          ? new Uint8Array($response.body)
          : null;
    if (!src || src.length < 5) return $done({});

    let rawBody;
    if (src[0] === 1) {
      if (typeof $utils !== "undefined" && typeof $utils.ungzip === "function") {
        rawBody = $utils.ungzip(src.subarray(5));
      } else {
        rawBody = gunzipFallback(src.subarray(5));
      }
    } else {
      rawBody = src.subarray(5);
    }
    if (!rawBody || rawBody.length === 0) return $done({});

    const PRELOAD_NEEDLE = encodeUtf8("player_preload=");
    const URI_PREFIX = encodeUtf8("bilibili:");

    function containsPreload(bytes) {
      let from = 0;
      const nLen = PRELOAD_NEEDLE.length;
      const first = PRELOAD_NEEDLE[0];
      for (;;) {
        const i = bytes.indexOf(first, from);
        if (i < 0 || i + nLen > bytes.length) return false;
        let ok = true;
        for (let j = 1; j < nLen; j++) {
          if (bytes[i + j] !== PRELOAD_NEEDLE[j]) {
            ok = false;
            break;
          }
        }
        if (ok) return true;
        from = i + 1;
      }
    }

    // Zero-parse fast exit when no player_preload= appears anywhere in the payload
    if (!containsPreload(rawBody)) return $done({});

    function parseFields(bytes) {
      const fields = [];
      let pos = 0;
      const len = bytes.length;
      while (pos < len) {
        const start = pos;
        let tag = 0;
        let shift = 0;
        for (;;) {
          const byte = bytes[pos++];
          tag |= (byte & 0x7f) << shift;
          if (!(byte & 0x80)) break;
          shift += 7;
        }
        const no = tag >>> 3;
        const wt = tag & 7;
        if (wt === 0) {
          while (pos < len && (bytes[pos++] & 0x80)) {}
          fields.push({ no, wt, raw: bytes.subarray(start, pos) });
        } else if (wt === 2) {
          let flen = 0;
          shift = 0;
          for (;;) {
            const byte = bytes[pos++];
            flen |= (byte & 0x7f) << shift;
            if (!(byte & 0x80)) break;
            shift += 7;
          }
          if (pos + flen > len) throw new Error("Truncated length-delimited field");
          fields.push({ no, wt, value: bytes.subarray(pos, pos + flen), raw: bytes.subarray(start, pos + flen) });
          pos += flen;
        } else if (wt === 1) {
          if (pos + 8 > len) throw new Error("Truncated 64-bit field");
          fields.push({ no, wt, raw: bytes.subarray(start, pos + 8) });
          pos += 8;
        } else if (wt === 5) {
          if (pos + 4 > len) throw new Error("Truncated 32-bit field");
          fields.push({ no, wt, raw: bytes.subarray(start, pos + 4) });
          pos += 4;
        } else {
          throw new Error("Unsupported wire type " + wt);
        }
      }
      return fields;
    }

    function varintBytes(v) {
      const out = [];
      let n = v;
      while (n >= 0x80) {
        out.push((n & 0x7f) | 0x80);
        n = Math.floor(n / 128);
      }
      out.push(n & 0x7f);
      return Uint8Array.from(out);
    }

    function serializeFields(fields, offset = 0) {
      const parts = [];
      let total = offset;
      for (const field of fields) {
        if (field.raw) {
          parts.push(field.raw);
          total += field.raw.length;
          continue;
        }
        const tag = varintBytes(field.no * 8 + field.wt);
        const flen = varintBytes(field.value.length);
        parts.push(tag, flen, field.value);
        total += tag.length + flen.length + field.value.length;
      }
      const out = new Uint8Array(total);
      let pos = offset;
      for (const part of parts) {
        out.set(part, pos);
        pos += part.length;
      }
      return out;
    }

    const cache = new Map();
    function rewriteFields(fields, depth) {
      let changed = false;
      const out = fields.map((field) => {
        if (field.wt !== 2 || !containsPreload(field.value)) return field;
        if (
          field.value.length >= URI_PREFIX.length &&
          URI_PREFIX.every((byte, idx) => field.value[idx] === byte)
        ) {
          const text = decodeUtf8(field.value);
          let hit = cache.get(text);
          if (hit === undefined) {
            const next = optimizePreloadUri(text, host);
            hit = next === text ? null : encodeUtf8(next);
            cache.set(text, hit);
          }
          if (hit) {
            changed = true;
            return { no: field.no, wt: 2, value: hit };
          }
          return field;
        }
        if (depth < 10 && field.value.length > 2) {
          try {
            const sub = parseFields(field.value);
            const edited = rewriteFields(sub, depth + 1);
            if (edited !== sub) {
              changed = true;
              return { no: field.no, wt: 2, value: serializeFields(edited) };
            }
          } catch {}
        }
        return field;
      });
      return changed ? out : fields;
    }

    const fields = parseFields(rawBody);
    const edited = rewriteFields(fields, 0);
    if (edited === fields) return $done({});

    const framed = serializeFields(edited, 5);
    new DataView(framed.buffer).setUint32(1, framed.length - 5, false);
    const outHeaders = { ...headers };
    const ua = String($request.headers?.["User-Agent"] ?? $request.headers?.["user-agent"] ?? "");
    if (ua.includes("bili-universal/")) {
      if ($request.headers?.["x-bili-moss-engine-type"] === "1" && outHeaders["grpc-status"] === undefined) outHeaders["grpc-status"] = "0";
      if ($request.headers?.["X-Bili-Moss-Engine-Type"] === "1" && outHeaders["Grpc-Status"] === undefined) outHeaders["Grpc-Status"] = "0";
    }
    for (const name of ["Content-Length", "content-length", "Transfer-Encoding", "transfer-encoding"]) {
      delete outHeaders[name];
    }
    if (outHeaders["Content-Encoding"]) outHeaders["Content-Encoding"] = "identity";
    if (outHeaders["content-encoding"]) outHeaders["content-encoding"] = "identity";
    return $done({ headers: outHeaders, body: framed });
  } catch {
    return $done({});
  }
})();
