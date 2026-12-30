/**
 * Surge 6 Local Privacy Audit Panel (PrivacyDashboard)
 *
 * Pure local, read-only privacy monitor:
 *   - Calls ONLY read-only `$httpAPI("GET", "/v1/requests/recent", ...)`
 *   - 0 external network requests (`$httpClient` unused)
 *   - 0 persistent storage writes (`$persistentStore` unused)
 *   - Classifies recent requests into blocked vs leaked DIRECT trackers
 *     (LBS location SDKs, risk/device-fingerprint SDKs, telemetry SDKs,
 *      and heuristic suspicious tracking/location subdomains or paths).
 */
(() => {
  "use strict";

  const LBS_SET = new Set([
    "apilocate.amap.com",
    "abroad.apilocate.amap.com",
    "cgicol.amap.com",
    "adiu.amap.com",
    "dualstack-arestapi.amap.com",
    "logs.amap.com",
    "loc.map.baidu.com",
    "ofloc.map.baidu.com",
    "uls.map.baidu.com",
    "lbs.map.qq.com",
    "stat.map.qq.com",
    "pr.map.qq.com",
  ]);

  const RISK_SET = new Set([
    "fengkongcloud.com",
    "fengkongcloud.cn",
    "tongdun.net",
    "fraudmetrix.cn",
    "dingxiang-inc.com",
    "data.mob.com",
    "dutils.com",
    "getui.com",
    "getui.net",
    "igexin.com",
    "gepush.com",
    "jpush.cn",
    "jiguang.cn",
    "jpush.io",
    "sofire.baidu.com",
    "dun.163.com",
    "mssdk.volces.com",
    "sec.snssdk.com",
    "security.snssdk.com",
    "mcs.snssdk.com",
    "bds.snssdk.com",
  ]);

  const TELEMETRY_SET = new Set([
    "umeng.com",
    "umengcloud.com",
    "umsns.com",
    "uyunad.com",
    "sensorsdata.cn",
    "sensorsdata.com",
    "growingio.com",
    "giocdn.com",
    "talkingdata.com",
    "talkingdata.net",
    "tenddata.com",
    "cpatrk.net",
    "log.snssdk.com",
    "log-hl.snssdk.com",
    "log-lf.snssdk.com",
    "mon.snssdk.com",
    "mon-hl.snssdk.com",
    "mon-va.byteoversea.com",
    "applog.zijieapi.com",
    "mon.toutiaocloud.com",
    "mon.toutiaocloud.net",
    "mmstat.com",
    "adashx.m.taobao.com",
    "ut.taobao.com",
    "px.ucweb.com",
    "mdt.qq.com",
    "bugly.qq.com",
    "rqd.uu.qq.com",
    "tpstelemetry.tencent.com",
    "trace.qq.com",
    "hm.baidu.com",
    "hmma.baidu.com",
    "als.baidu.com",
    "nsclick.baidu.com",
    "log-sdk.gifshow.com",
    "ulog-sdk.gifshow.com",
    "reportlog.corp.kuaishou.com",
    "dreport.meituan.net",
    "lx0.meituan.com",
    "lx1.meituan.com",
    "spider-tracker.xiaohongshu.com",
    "referee.xiaohongshu.com",
    "openinstall.com",
    "openinstall.online",
  ]);

  // Benign core infrastructure excluded from heuristic subdomain alerts
  const HEURISTIC_SAFE_SET = new Set([
    "apple.com",
    "icloud.com",
    "mzstatic.com",
    "github.com",
    "githubusercontent.com",
    "cloudflare.com",
    "googleapis.com",
    "gstatic.com",
    "microsoft.com",
  ]);

  const SUSPICIOUS_LABEL_RE =
    /^(?:applog\d*|apilocate|locate|lbs\d*|fengkong|fingerprint|telemetry|tracker\d*|tracking\d*|beacon\d*|analytics\d*|dreport|adash\w*|mssdk\w*|rtlog\d*-applog|mon\d*-misc|log\d*-applog|log-sdk|ulog-sdk)$/i;

  const SUSPICIOUS_PATH_RE =
    /\/(?:applog|app_log|device_register|fengkong|fingerprint|telemetry|track_event|upload_log|sdkad\.php|get-lbs-cell-info)\b/i;

  const HTTP_PREFIX_RE = /^https?:\/\//i;
  const REJECT_POLICY_RE = /\bREJECT(?:-[A-Z]+)?\b/i;
  const RULE_REJECT_RE = /\bREJECT\b/i;
  const DIRECT_POLICY_RE = /\bDIRECT\b/i;
  const TRAILING_DOTS_RE = /\.+$/;

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function formatNow() {
    const d = new Date();
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }

  function parseArgs(rawArg) {
    const cfg = { maxItems: 4, ignoreSet: null };
    if (typeof rawArg !== "string" || !rawArg) return cfg;
    const parts = rawArg.split("&");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const k = part.slice(0, eq).trim();
      let v = part.slice(eq + 1).trim();
      if (v.length >= 2 && v.charCodeAt(0) === 34 && v.charCodeAt(v.length - 1) === 34) {
        v = v.slice(1, -1);
      }
      if (v.startsWith("{{{") && v.endsWith("}}}")) continue;
      if (k === "max_items") {
        const n = parseInt(v, 10);
        if (Number.isFinite(n) && n >= 1 && n <= 12) cfg.maxItems = n;
      } else if (k === "ignore_domains" && v) {
        const list = v.split(",");
        for (let j = 0; j < list.length; j++) {
          const dom = list[j].trim().toLowerCase().replace(/^\.+/, "");
          if (dom) {
            if (!cfg.ignoreSet) cfg.ignoreSet = new Set();
            cfg.ignoreSet.add(dom);
          }
        }
      }
    }
    return cfg;
  }

  function matchesDomainSet(host, set) {
    if (!set || set.size === 0) return false;
    if (set.has(host)) return true;
    let dot = host.indexOf(".");
    while (dot !== -1) {
      const suffix = host.slice(dot + 1);
      if (set.has(suffix)) return true;
      dot = host.indexOf(".", dot + 1);
    }
    return false;
  }

  function parseHostAndPath(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl) return { host: "", path: "" };
    let s = rawUrl.trim();
    if (!s) return { host: "", path: "" };

    // Strip http(s):// prefix without using split-protocol literals
    const schemeMatch = HTTP_PREFIX_RE.exec(s);
    if (schemeMatch) {
      s = s.slice(schemeMatch[0].length);
    }

    let path = "";
    const slashIdx = s.indexOf("/");
    let authority = s;
    if (slashIdx !== -1) {
      authority = s.slice(0, slashIdx);
      const qIdx = s.indexOf("?", slashIdx);
      path = qIdx !== -1 ? s.slice(slashIdx, qIdx) : s.slice(slashIdx);
    } else {
      const qIdx = s.indexOf("?");
      if (qIdx !== -1) authority = s.slice(0, qIdx);
    }

    // Strip userinfo if any
    const atIdx = authority.lastIndexOf("@");
    if (atIdx !== -1) authority = authority.slice(atIdx + 1);

    // Handle IPv6 bracket notation [::1]:443
    if (authority.charCodeAt(0) === 91) {
      const closeIdx = authority.indexOf("]");
      const host = closeIdx !== -1 ? authority.slice(1, closeIdx).toLowerCase() : authority.toLowerCase();
      return { host, path };
    }

    const colonIdx = authority.indexOf(":");
    let host = (colonIdx !== -1 ? authority.slice(0, colonIdx) : authority).toLowerCase();
    if (host.length > 0 && host.charCodeAt(host.length - 1) === 46) {
      host = host.replace(TRAILING_DOTS_RE, "");
    }
    return { host, path };
  }

  function isRejectedRequest(req) {
    if (!req || typeof req !== "object") return false;
    if (req.rejected === true) return true;
    const pol = req.policyName || req.policy || "";
    if (pol === "DIRECT") return req.status === "Rejected";
    const polStr = String(pol);
    if (polStr && REJECT_POLICY_RE.test(polStr)) return true;
    if (req.status === "Rejected") return true;
    const rule = req.rule;
    if (rule && RULE_REJECT_RE.test(String(rule)) && !DIRECT_POLICY_RE.test(polStr)) return true;
    return false;
  }

  function classifyHost(host, ignoreSet) {
    if (!host) return null;
    if (ignoreSet && matchesDomainSet(host, ignoreSet)) return "ignored";
    if (matchesDomainSet(host, LBS_SET)) return { tier: 1, tag: "定位" };
    if (matchesDomainSet(host, RISK_SET)) return { tier: 2, tag: "风控" };
    if (matchesDomainSet(host, TELEMETRY_SET)) return { tier: 3, tag: "埋点" };
    if (matchesDomainSet(host, HEURISTIC_SAFE_SET)) return "safe";
    const labels = host.split(".");
    const checkEnd = Math.max(0, labels.length - 2);
    for (let i = 0; i < checkEnd; i++) {
      if (SUSPICIOUS_LABEL_RE.test(labels[i])) {
        return { tier: 4, tag: "疑似" };
      }
    }
    return null;
  }

  function classifyDirectRequest(host, path, ignoreSet, hostCache) {
    let base = hostCache ? hostCache.get(host) : undefined;
    if (base === undefined) {
      base = classifyHost(host, ignoreSet);
      if (hostCache) hostCache.set(host, base);
    }
    if (base === "ignored" || base === "safe") return null;
    if (base) return base;
    if (path && SUSPICIOUS_PATH_RE.test(path)) {
      return { tier: 4, tag: "疑似" };
    }
    return null;
  }

  function topKEntries(map, k) {
    const top = [];
    for (const [host, count] of map) {
      let pos = top.length;
      if (pos < k) {
        top.push([host, count]);
      } else if (count > top[k - 1][1]) {
        top[k - 1] = [host, count];
        pos = k - 1;
      } else {
        continue;
      }
      while (pos > 0 && top[pos][1] > top[pos - 1][1]) {
        const tmp = top[pos - 1];
        top[pos - 1] = top[pos];
        top[pos] = tmp;
        pos--;
      }
    }
    return top;
  }

  function analyzeRequests(rawData, cfg) {
    const reqs =
      rawData && Array.isArray(rawData.requests)
        ? rawData.requests
        : rawData && rawData.data && Array.isArray(rawData.data.requests)
          ? rawData.data.requests
          : [];

    if (reqs.length === 0) {
      return {
        title: "隐私审计 · 等待采样",
        content: "暂无最近请求记录\n打开 App 浏览片刻后点击本面板刷新",
        style: "info",
        stats: { total: 0, blocked: 0, direct: 0, leakedHosts: 0, leakedLbs: 0 },
      };
    }

    let blockedCount = 0;
    let directCount = 0;
    const blockedHosts = new Map();
    const leakedHosts = new Map();
    const hostCache = new Map();
    let leakedLbsCount = 0;
    let hasRiskOrTelemetryLeak = false;

    for (let i = 0; i < reqs.length; i++) {
      const req = reqs[i];
      if (!req || typeof req !== "object") continue;
      const { host, path } = parseHostAndPath(req.URL || req.url || req.host || "");
      if (!host) continue;

      if (isRejectedRequest(req)) {
        blockedCount++;
        blockedHosts.set(host, (blockedHosts.get(host) || 0) + 1);
      } else {
        directCount++;
        const hit = classifyDirectRequest(host, path, cfg.ignoreSet, hostCache);
        if (hit) {
          if (hit.tier !== 1) hasRiskOrTelemetryLeak = true;
          const prev = leakedHosts.get(host);
          if (prev) {
            prev.count++;
            if (hit.tier < prev.tier) {
              if (hit.tier === 1 && prev.tier !== 1) leakedLbsCount++;
              prev.tier = hit.tier;
              prev.tag = hit.tag;
            }
          } else {
            if (hit.tier === 1) leakedLbsCount++;
            leakedHosts.set(host, { host, count: 1, tier: hit.tier, tag: hit.tag });
          }
        }
      }
    }

    const sortedLeaks = Array.from(leakedHosts.values()).sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      return b.count - a.count;
    });

    const lines = [];
    lines.push("近 " + reqs.length + " 条：已拦 " + blockedCount + " | 直连 " + directCount);

    if (sortedLeaks.length > 0) {
      lines.push("⚠️ 漏网直连 (" + sortedLeaks.length + " 域)：");
      const showN = Math.min(cfg.maxItems, sortedLeaks.length);
      for (let i = 0; i < showN; i++) {
        const it = sortedLeaks[i];
        lines.push("• [" + it.tag + "] " + it.host + " ×" + it.count);
      }
      if (sortedLeaks.length > showN) {
        lines.push("… 其余 " + (sortedLeaks.length - showN) + " 个域名请在最近请求查看");
      }
    } else {
      lines.push("✅ 未发现定位 / 风控 / 埋点直连漏网");
    }

    if (blockedHosts.size > 0) {
      const topLimit = Math.min(3, cfg.maxItems);
      const topBlocked = topKEntries(blockedHosts, topLimit);
      const topParts = [];
      for (let i = 0; i < topBlocked.length; i++) {
        topParts.push(topBlocked[i][0] + "(" + topBlocked[i][1] + ")");
      }
      lines.push("🛡️ 拦截 Top：" + topParts.join(", "));
    }

    lines.push("⏱ " + formatNow());

    let title = "隐私审计 · 运行正常";
    let style = "good";
    if (leakedLbsCount > 0) {
      title = "隐私审计 · 发现定位外连";
      style = "error";
    } else if (hasRiskOrTelemetryLeak) {
      title = "隐私审计 · 发现疑似追踪";
      style = "alert";
    }

    return {
      title,
      content: lines.join("\n"),
      style,
      stats: {
        total: reqs.length,
        blocked: blockedCount,
        direct: directCount,
        leakedHosts: sortedLeaks.length,
        leakedLbs: leakedLbsCount,
      },
    };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { analyzeRequests, parseHostAndPath, parseArgs, classifyDirectRequest };
  }

  if (typeof $done === "function") {
    try {
      const cfg = parseArgs(typeof $argument === "string" ? $argument : "");
      if (typeof $httpAPI !== "function") {
        $done({
          title: "隐私审计面板",
          content: "当前运行环境不支持本地 $httpAPI\n请在 Surge iOS / Mac 面板中运行",
          style: "info",
        });
        return;
      }
      $httpAPI("GET", "/v1/requests/recent", null, (res) => {
        try {
          const panel = analyzeRequests(res, cfg);
          $done({ title: panel.title, content: panel.content, style: panel.style });
        } catch (_) {
          $done({
            title: "隐私审计面板",
            content: "请求解析异常，请稍后重试",
            style: "info",
          });
        }
      });
    } catch (_) {
      $done({
        title: "隐私审计面板",
        content: "初始化异常，请稍后重试",
        style: "info",
      });
    }
  }
})();
