#!/usr/bin/env python3
"""
Regression test suite for JQ Body Rewrites, Map Local payloads, Rule/MITM safety boundaries,
and URL regex positive/negative matching across all 19 Surge modules.
"""

from __future__ import annotations

import base64
import json
import re
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_modules_smoke as smoke  # noqa: E402

JQ_BIN = shutil.which("jq")


def run_jq(expr: str, payload: object) -> object:
    assert JQ_BIN is not None, "jq binary not found"
    proc = subprocess.run(
        [JQ_BIN, "-c", expr],
        input=json.dumps(payload, ensure_ascii=False),
        text=True,
        capture_output=True,
    )
    if proc.returncode != 0:
        raise AssertionError(f"jq failed (rc={proc.returncode}): {proc.stderr.strip()} | expr={expr}")
    return json.loads(proc.stdout)


def load_module(rel: str) -> dict:
    return smoke.parse_sgmodule(REPO_ROOT / rel)


def get_script_pattern(mod: dict, name: str) -> re.Pattern[str]:
    for _, line in mod["sections"].get("Script", []):
        if "=" in line:
            n, rhs = [x.strip() for x in line.split("=", 1)]
            if n == name:
                params = smoke.parse_script_kv(rhs)
                return re.compile(params["pattern"])
    raise KeyError(f"Script {name!r} not found in {mod['rel']}")


class TestNonJsAndHybridModuleRegressions(unittest.TestCase):
    # ------------------------------------------------------------------
    # 1. Mac-Ultra-AdBlock.sgmodule
    # ------------------------------------------------------------------
    def test_01_mac_ultra_adblock(self) -> None:
        mod = load_module("Mac-Ultra-AdBlock.sgmodule")
        self.assertEqual(mod["meta"].get("system"), "mac")
        rules = [line for _, line in mod["sections"].get("Rule", [])]
        self.assertEqual(len(rules), 3)
        for r in rules:
            self.assertTrue(r.startswith("DOMAIN-SET,"))
            self.assertIn("extended-matching", r)
            url = r.split(",", 2)[1].strip()
            local = REPO_ROOT / url.removeprefix(smoke.RAW_BASE)
            lines = [x.strip() for x in local.read_text(encoding="utf-8").splitlines() if x.strip() and not x.startswith("#")]
            self.assertGreater(len(lines), 20000, f"Ruleset {local} unexpectedly small")
            line_set = set(lines)
            for safe in ("apple.com", "github.com", "google.com"):
                self.assertNotIn(safe, line_set)

    # ------------------------------------------------------------------
    # 2. modules/sukka_mitm_hostnames.sgmodule
    # ------------------------------------------------------------------
    def test_02_sukka_mitm_hostnames(self) -> None:
        mod = load_module("modules/sukka_mitm_hostnames.sgmodule")
        has_append, hosts = smoke.extract_mitm_hosts(mod)
        self.assertTrue(has_append)
        self.assertGreater(len(hosts), 100)
        for bad in ("*.apple.com", "icloud.com", "github.com", "*"):
            self.assertNotIn(bad, hosts)

    # ------------------------------------------------------------------
    # 3. modules/app/FanqieNovel.sgmodule
    # ------------------------------------------------------------------
    def test_03_fanqie_novel_rules(self) -> None:
        mod = load_module("modules/app/FanqieNovel.sgmodule")
        rules = [line for _, line in mod["sections"].get("Rule", [])]
        blocked = {r.split(",")[1].strip() for r in rules if r.startswith("DOMAIN,")}
        self.assertIn("log3-applog.fqnovel.com", blocked)
        self.assertIn("ads3-normal.zijieapi.com", blocked)
        self.assertIn("minigame3-normal.zijieapi.com", blocked)
        # Ensure normal reading/API domains are NOT blocked
        for safe in ("api.fqnovel.com", "reading.fqnovel.com", "novel.snssdk.com"):
            self.assertNotIn(safe, blocked)

    # ------------------------------------------------------------------
    # 4. modules/app/BaiduNetdisk.sgmodule (JQ + URL Rewrite + Map Local)
    # ------------------------------------------------------------------
    def test_04_baidu_netdisk_jq_and_regexes(self) -> None:
        mod = load_module("modules/app/BaiduNetdisk.sgmodule")
        jq_entries = smoke.extract_jq_entries(mod)
        self.assertEqual(len(jq_entries), 7)

        # 4a. kingkongdistrict JQ
        kk_pat, kk_expr = jq_entries[0][1], jq_entries[0][2]
        self.assertRegex("https://pan.baidu.com/feed/kingkongdistrict?clienttype=1", kk_pat)
        kk_out = run_jq(
            kk_expr,
            {
                "errno": 0,
                "data": {
                    "data": [
                        {"type": "album", "name": "相册"},
                        {"type": "novel", "name": "小说"},
                        {"type": "shortplay", "name": "短剧"},
                        {"type": "print", "name": "打印"},
                        {"type": "job_hunt", "name": "求职"},
                        {"type": "backup", "name": "备份"},
                    ]
                },
            },
        )
        self.assertEqual([x["type"] for x in kk_out["data"]["data"]], ["album", "backup"])
        self.assertEqual(run_jq(kk_expr, {"errno": 0, "data": None}), {"errno": 0, "data": None})

        # 4b. cardinfos JQ
        ci_pat, ci_expr = jq_entries[1][1], jq_entries[1][2]
        self.assertRegex("https://pan.baidu.com/feed/cardinfos?a=1", ci_pat)
        ci_out = run_jq(
            ci_expr,
            {
                "errno": 0,
                "data": {
                    "cards": [
                        {"source": "product", "id": 1},
                        {"source": "ad", "id": 2},
                        {"source": "recent", "id": 3},
                        {"source": "vip_promo", "id": 4},
                        "malformed",
                    ]
                },
            },
        )
        self.assertEqual([x["id"] for x in ci_out["data"]["cards"]], [1, 3])
        self.assertEqual(run_jq(ci_expr, {}), {})

        # 4c. tasklist JQ
        tl_pat, tl_expr = jq_entries[2][1], jq_entries[2][2]
        self.assertRegex("https://pan.baidu.com/api/taskscore/tasklist?channel=ios", tl_pat)
        tl_out = run_jq(tl_expr, {"errno": 0, "result": {"score": 10, "list": [{"id": 1}, {"id": 2}]}})
        self.assertEqual(tl_out, {"errno": 0, "result": {"score": 10, "list": []}})

        # 4d. gamecenter JQ (merged pan|diskapi): preserves outer errno envelope & data type ({} vs [])
        gc_pat, gc_expr = jq_entries[3][1], jq_entries[3][2]
        for u in (
            "https://pan.baidu.com/act/v2/gamecenter/gamematerial?clienttype=1",
            "https://pan.baidu.com/act/v2/gamecenter/recommend?clienttype=1",
            "https://pan.baidu.com/act/v2/gamecenter/gametaskinfo?clienttype=1",
            "https://pan.baidu.com/act/v2/gamecenter/historyplay?clienttype=1",
            "https://diskapi.baidu.com/act/v2/gamecenter/gamematerial?clienttype=1",
        ):
            self.assertRegex(u, gc_pat)
        self.assertEqual(
            run_jq(gc_expr, {"errno": 0, "request_id": 123, "data": {"gamefly_175566": {"title": "玩寻道领下载券"}}}),
            {"errno": 0, "request_id": 123, "data": {}},
        )
        self.assertEqual(
            run_jq(gc_expr, {"errno": 0, "request_id": 124, "data": [{"game_id": 1}, {"game_id": 2}]}),
            {"errno": 0, "request_id": 124, "data": []},
        )
        self.assertEqual(run_jq(gc_expr, {"errno": 0, "data": None}), {"errno": 0, "data": None})

        # 4e. membership/user usercard & gamecenter JQ (merged pan|diskapi): NEVER touches method=query
        uc_pat, uc_expr = jq_entries[4][1], jq_entries[4][2]
        self.assertRegex("https://pan.baidu.com/rest/2.0/membership/user?method=usercard&clienttype=1", uc_pat)
        self.assertRegex("https://pan.baidu.com/rest/2.0/membership/user?app_id=250528&method=usercard&version=13.40.5", uc_pat)
        self.assertRegex("https://pan.baidu.com/rest/2.0/membership/user?method=gamecenter", uc_pat)
        self.assertNotRegex("https://pan.baidu.com/rest/2.0/membership/user?method=query&clienttype=1", uc_pat)
        self.assertNotRegex("https://pan.baidu.com/rest/2.0/membership/user?method=usercard_extra", uc_pat)
        self.assertRegex("https://diskapi.baidu.com/rest/2.0/membership/user?method=usercard&clienttype=1", uc_pat)
        self.assertNotRegex("https://diskapi.baidu.com/rest/2.0/membership/user?method=query&clienttype=1", uc_pat)
        self.assertEqual(
            run_jq(uc_expr, {"errno": 0, "data": {"banner": "直升SVIP10，领专属福利"}}),
            {"errno": 0, "data": {}},
        )

        # 4f. coins/center/notice & api/notice/list JQ
        cn_pat, cn_expr = jq_entries[5][1], jq_entries[5][2]
        nl_pat, nl_expr = jq_entries[6][1], jq_entries[6][2]
        self.assertRegex("https://pan.baidu.com/coins/center/notice?clienttype=1", cn_pat)
        self.assertEqual(run_jq(cn_expr, {"errno": 0, "data": {"tip": "领下载券"}}), {"errno": 0, "data": {}})
        self.assertRegex("https://pan.baidu.com/api/notice/list?clienttype=1", nl_pat)
        self.assertEqual(
            run_jq(nl_expr, {"errno": 0, "data": {"list": [{"title": "AI推广"}], "total": 1}}),
            {"errno": 0, "data": {"list": [], "total": 1}},
        )

        # 4g. URL Rewrite, Body Rewrite, & Map Local non-overlap & anti-false-positive checks
        url_rewrites = [re.compile(line.split()[0]) for _, line in mod["sections"].get("URL Rewrite", [])]
        map_locals = [re.compile(line.split()[0]) for _, line in mod["sections"].get("Map Local", [])]
        jq_patterns = [re.compile(e[1]) for e in jq_entries]

        # afd/entry must NOT hit URL Rewrite (handled by Map Local for instant 200 {})
        afd_entry = "https://afd.baidu.com/afd/entry?client=ios"
        self.assertFalse(any(r.search(afd_entry) for r in url_rewrites))
        self.assertTrue(any(r.search(afd_entry) for r in map_locals))

        # afd/other and diskapi netdisk/log MUST hit URL Rewrite reject
        self.assertTrue(any(r.search("https://afd.baidu.com/ad/splash") for r in url_rewrites))
        self.assertTrue(any(r.search("https://diskapi.baidu.com/rest/2.0/netdisk/log?clienttype=1") for r in url_rewrites))

        # JQ-handled Mine-page APIs must NOT be shadowed by Map Local bare "{}"
        for u in (
            "https://pan.baidu.com/act/v2/gamecenter/gamematerial?clienttype=1",
            "https://pan.baidu.com/act/v2/gamecenter/recommend?clienttype=1",
            "https://pan.baidu.com/rest/2.0/membership/user?method=usercard&clienttype=1",
            "https://pan.baidu.com/rest/2.0/membership/user?method=gamecenter&clienttype=1",
            "https://pan.baidu.com/coins/center/notice?clienttype=1",
            "https://pan.baidu.com/api/notice/list?clienttype=1",
        ):
            self.assertFalse(any(r.search(u) for r in map_locals), f"Map Local shadows JQ rule on {u}")
            self.assertTrue(any(r.search(u) for r in jq_patterns), f"JQ rule missing on {u}")

        # Core Netdisk file/share/download/membership APIs must NEVER be touched
        safe_urls = [
            "https://pan.baidu.com/rest/2.0/xpan/file?method=list&dir=%2F",
            "https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas",
            "https://pan.baidu.com/api/share/set?channel=chunlei",
            "https://pan.baidu.com/rest/2.0/membership/user?method=query",
            "https://diskapi.baidu.com/rest/2.0/xpan/file?method=list&dir=%2F",
            "https://diskapi.baidu.com/rest/2.0/membership/user?method=query",
            "https://issuecdn.baidupcs.com/issue/netdisk/iOS/normal_asset.png",
        ]
        for u in safe_urls:
            self.assertFalse(any(r.search(u) for r in url_rewrites), f"URL Rewrite false-positive on {u}")
            self.assertFalse(any(r.search(u) for r in map_locals), f"Map Local false-positive on {u}")
            self.assertFalse(any(r.search(u) for r in jq_patterns), f"Body Rewrite false-positive on {u}")

    # ------------------------------------------------------------------
    # 5. modules/app/BiliBili.ADBlock.sgmodule (JQ + gRPC base64 + regex)
    # ------------------------------------------------------------------
    def test_05_bilibili_adblock_jq_and_grpc(self) -> None:
        mod = load_module("modules/app/BiliBili.ADBlock.sgmodule")
        jq_entries = smoke.extract_jq_entries(mod)
        self.assertEqual(len(jq_entries), 2)
        pat, expr = jq_entries[0][1], jq_entries[0][2]
        self.assertRegex("https://api.bilibili.com/pgc/view/v2/app/season?season_id=123", pat)
        out = run_jq(expr, {"code": 0, "data": {"title": "Test", "payment": {"vip": 1}}})
        self.assertEqual(out, {"code": 0, "data": {"title": "Test"}})
        self.assertEqual(run_jq(expr, {"code": 0, "data": None}), {"code": 0, "data": None})

        # Second JQ: live getInfoByUser clears play_together_info / play_together_info_v2 / function_card
        pat2, expr2 = jq_entries[1][1], jq_entries[1][2]
        self.assertRegex("https://api.live.bilibili.com/xlive/app-room/v1/index/getInfoByUser?room_id=1", pat2)
        self.assertRegex("https://api.live.biliapi.net/xlive/app-room/v1/index/getInfoByUser", pat2)
        out2 = run_jq(
            expr2,
            {
                "code": 0,
                "data": {
                    "info": {"uid": 1},
                    "play_together_info": {"show": 1},
                    "play_together_info_v2": {"show": 1},
                    "function_card": {"id": 9},
                },
            },
        )
        self.assertEqual(
            out2,
            {
                "code": 0,
                "data": {
                    "info": {"uid": 1},
                    "play_together_info": None,
                    "play_together_info_v2": None,
                    "function_card": None,
                },
            },
        )
        self.assertEqual(run_jq(expr2, {"code": 0, "data": None}), {"code": 0, "data": None})

        # Verify empty gRPC frame in Map Local decodes to exact 5 zero bytes (1-byte flag + 4-byte length 0)
        ml_lines = [line for _, line in mod["sections"].get("Map Local", [])]
        grpc_line = next(l for l in ml_lines if "DefaultWords" in l)
        m = re.search(r'data="([^"]+)"', grpc_line)
        self.assertIsNotNone(m)
        decoded = base64.b64decode(m.group(1))
        self.assertEqual(decoded, b"\x00\x00\x00\x00\x00")

    # ------------------------------------------------------------------
    # 6. modules/app/Weibo.sgmodule (JQ + regex coverage)
    # ------------------------------------------------------------------
    def test_06_weibo_jq(self) -> None:
        mod = load_module("modules/app/Weibo.sgmodule")
        jq_entries = smoke.extract_jq_entries(mod)
        self.assertEqual(len(jq_entries), 2)

        # cardlist JQ removes category == "group" and preserves normal cards
        card_out = run_jq(
            jq_entries[0][2],
            {"items": [{"category": "group", "id": 1}, {"category": "feed", "id": 2}]},
        )
        self.assertEqual(card_out, {"items": [{"category": "feed", "id": 2}]})

        # weibointl trends banner JQ removes .data.banner and keeps .data.list
        banner_out = run_jq(
            jq_entries[1][2],
            {"data": {"banner": [{"ad": 1}], "list": [{"topic": "news"}]}},
        )
        self.assertEqual(banner_out, {"data": {"list": [{"topic": "news"}]}})

    # ------------------------------------------------------------------
    # 7. SSL Pinning & Mutual-Exclusivity Guards (Douyin, X, YouTube, DualSubs)
    # ------------------------------------------------------------------
    def test_07_ssl_pinning_and_regex_boundaries(self) -> None:
        # Douyin: must NEVER MITM api*.amemv.com or *.amemv.com
        dy = load_module("modules/app/Douyin.sgmodule")
        _, dy_hosts = smoke.extract_mitm_hosts(dy)
        for pinned in ("api3-normal-c.amemv.com", "api5-core-lq.amemv.com", "api-social.amemv.com"):
            self.assertFalse(smoke.mitm_matches_host(dy_hosts, pinned), f"Douyin MITM violates SSL pinning for {pinned}")
        self.assertTrue(smoke.mitm_matches_host(dy_hosts, "aggr3-normal-hl.amemv.com"))

        # Douyin: douyin-feed and douyin-aggr must be mutually exclusive
        p_feed = get_script_pattern(dy, "douyin-feed")
        p_aggr = get_script_pattern(dy, "douyin-aggr")
        feed_url = "https://aggr3-normal-hl.amemv.com/aweme/v2/feed/?count=6"
        aggr_url = "https://aggr3-normal-hl.amemv.com/aweme/v1/follow/feed/?count=6"
        self.assertTrue(p_feed.search(feed_url))
        self.assertFalse(p_aggr.search(feed_url), "douyin-aggr overlapped with douyin-feed!")
        self.assertFalse(p_feed.search(aggr_url))
        self.assertTrue(p_aggr.search(aggr_url))

        # X: must NEVER MITM api.x.com or api.twitter.com
        xm = load_module("modules/web/X.sgmodule")
        _, x_hosts = smoke.extract_mitm_hosts(xm)
        for pinned in ("api.x.com", "api.twitter.com"):
            self.assertFalse(smoke.mitm_matches_host(x_hosts, pinned), f"X MITM violates SSL pinning for {pinned}")

        # YouTube: initplayback skips owc=yes/1 & pai=0 & pvi=0 probe, matches real playback
        yt = load_module("modules/app/YouTube.Enhance.sgmodule")
        p_ump = get_script_pattern(yt, "youtube.enhance.ump")
        self.assertTrue(p_ump.search("https://rr1---sn-abc.googlevideo.com/initplayback?cpn=xyz&rn=1&owc=yes&pai=0&pvi=0"))
        self.assertTrue(p_ump.search("https://rr1---sn-abc.googlevideo.com/initplayback?cpn=xyz&id=123"))
        self.assertFalse(p_ump.search("https://rr1---sn-abc.googlevideo.com/initplayback?owc=yes&pai=0&pvi=0"))
        self.assertFalse(p_ump.search("https://rr1---sn-abc.googlevideo.com/initplayback?owc=1&pai=0&pvi=0"))

        # AppleNewsBilingual: excludes AgEk*, matches AgE* and imgfile
        an = load_module("modules/app/AppleNewsBilingual.sgmodule")
        p_an = get_script_pattern(an, "AppleNewsBilingual")
        self.assertTrue(p_an.search("https://c.apple.news/AgEabc123_XYZ"))
        self.assertTrue(p_an.search("https://c.apple.news/P/1/docid123/imgfile?size=1"))
        self.assertFalse(p_an.search("https://c.apple.news/AgEk123456"))

        # DualSubs.Universal: matches subtitle/M3U8, NEVER matches video segments (.ts/.m4s/.mp4)
        dsu = load_module("modules/app/DualSubs.Universal.sgmodule")
        dsu_pats = [re.compile(pat) for _, _, pat in smoke.extract_all_regexes(dsu)]
        self.assertTrue(any(p.search("https://vod.media.dssott.com/ps01/disney/11111111-2222-3333-4444-555555555555/cbcs-all-1.m3u8") for p in dsu_pats))
        self.assertTrue(any(p.search("https://vod-sub-ww.live.cf.md.bbci.co.uk/iplayer/subtitles/test.xml") for p in dsu_pats))
        for media_seg in (
            "https://vod.media.dssott.com/ps01/disney/11111111-2222-3333-4444-555555555555/r/seg_0001.m4s",
            "https://cf.prod.media.max.com/v1/video/chunk_12345.mp4",
            "https://vod-us.cbsaavideo.com/assets/2026/video/segment_99.ts",
            "https://cdn.content.britbox.co.uk/show/ep1.ism/video_1080p_0042.m4s",
        ):
            self.assertFalse(any(p.search(media_seg) for p in dsu_pats), f"DualSubs.Universal matched media segment {media_seg}")

        # DualSubs.Spotify: .json and .proto scripts should be mutually exclusive
        dss = load_module("modules/app/DualSubs.Spotify.sgmodule")
        p_req_json = get_script_pattern(dss, "DualSubs.Spotify.Lyrics.request.json")
        p_req_proto = get_script_pattern(dss, "DualSubs.Spotify.Lyrics.request.proto")
        sp_json_url = "https://spclient.wg.spotify.com/color-lyrics/v2/track/4cOdK2wGLETKBW3PvgPWqT?format=json&vocalRemoval=false"
        sp_proto_url = "https://spclient.wg.spotify.com/color-lyrics/v2/track/4cOdK2wGLETKBW3PvgPWqT?vocalRemoval=false"
        self.assertTrue(p_req_json.search(sp_json_url))
        self.assertFalse(p_req_proto.search(sp_json_url), "Spotify request.proto overlaps with request.json!")
        self.assertFalse(p_req_json.search(sp_proto_url))
        self.assertTrue(p_req_proto.search(sp_proto_url))

        # 1688: URL Rewrite rejects appkey=21622010 only
        m1688 = load_module("modules/app/1688.sgmodule")
        rw_1688 = [re.compile(line.split()[0]) for _, line in m1688["sections"].get("URL Rewrite", [])]
        self.assertTrue(any(r.search("https://amdc.m.taobao.com/amdc/mobileDispatch?a=1&appkey=21622010") for r in rw_1688))
        self.assertFalse(any(r.search("https://amdc.m.taobao.com/amdc/mobileDispatch?a=1&appkey=99999999") for r in rw_1688))

        # URLCleaner: X API paths must NOT match tracking cleaner
        uc = load_module("modules/web/URLCleaner.sgmodule")
        p_uc_intl = get_script_pattern(uc, "url-cleaner-tracking-intl")
        self.assertTrue(p_uc_intl.search("https://x.com/jack/status/123456?s=20&t=abc"))
        self.assertFalse(p_uc_intl.search("https://x.com/i/api/graphql/xyz/HomeTimeline?variables=1"))

        # Xiaohongshu: covers both xiaohongshu.com & rnote.com, does NOT intercept detailfeed/preload
        xhs = load_module("modules/app/Xiaohongshu.sgmodule")
        xhs_pats = [re.compile(pat) for _, _, pat in smoke.extract_all_regexes(xhs)]
        self.assertTrue(any(p.search("https://edith.rnote.com/api/sns/v6/homefeed?a=1") for p in xhs_pats))
        self.assertFalse(any(p.search("https://edith.xiaohongshu.com/api/sns/v1/note/detailfeed/preload?a=1") for p in xhs_pats))

    # ------------------------------------------------------------------
    # 8. modules/PrivacyMonitor.sgmodule & modules/PrivacyDashboard.sgmodule
    # ------------------------------------------------------------------
    def test_08_privacy_monitor_and_dashboard_modules(self) -> None:
        pm = load_module("modules/PrivacyMonitor.sgmodule")
        self.assertEqual(set(pm["sections"].keys()), {"Rule"})
        rules = [line for _, line in pm["sections"]["Rule"]]
        self.assertGreaterEqual(len(rules), 80)

        # Must preserve core map web/tile services (zero false-positive blocks)
        rule_domains = {line.split(",", 2)[1].strip().lower() for line in rules if "," in line}
        for safe_map in ("restapi.amap.com", "m.amap.com", "map.baidu.com", "map.qq.com", "apple.com"):
            self.assertNotIn(safe_map, rule_domains, f"PrivacyMonitor must not block normal map/core host {safe_map}")

        # Must cover core LBS, Risk/Fingerprint, and Telemetry SDKs
        for expected in (
            "apilocate.amap.com",
            "loc.map.baidu.com",
            "lbs.map.qq.com",
            "fengkongcloud.com",
            "tongdun.net",
            "getui.com",
            "jpush.cn",
            "umeng.com",
            "sensorsdata.cn",
            "log.snssdk.com",
            "gm.mmstat.com",
        ):
            self.assertIn(expected, rule_domains)

        # Every notify==true rule must have a matching silent notify!=true counterpart
        notify_on = [l.split(",", 2)[1].strip() for l in rules if "'{{{notify}}}' == 'true'" in l]
        notify_off = [l.split(",", 2)[1].strip() for l in rules if "'{{{notify}}}' != 'true'" in l]
        self.assertEqual(sorted(notify_on), sorted(notify_off))
        self.assertGreaterEqual(len(notify_on), 30)

        # PrivacyDashboard: Panel + generic Script, zero MITM
        pd = load_module("modules/PrivacyDashboard.sgmodule")
        self.assertEqual(set(pd["sections"].keys()), {"Panel", "Script"})
        self.assertEqual(len(pd["sections"]["Panel"]), 1)
        self.assertEqual(len(pd["sections"]["Script"]), 1)
        self.assertIn("script-name=privacy-dashboard", pd["sections"]["Panel"][0][1])
        self.assertIn("type=generic", pd["sections"]["Script"][0][1])

        # Main profile defines optional 👁️ 隐私监控 select group
        conf_text = (REPO_ROOT / "Surge-AdBlock-US.conf").read_text(encoding="utf-8")
        self.assertIn("👁️ 隐私监控 = select, DIRECT, REJECT-DROP", conf_text)
        # Cross-platform Wi-Fi SNI bypass group (iOS prefers CELLULAR; WARP available on all platforms)
        self.assertIn("🔓 绕过WiFi拦截 = select, CELLULAR, ☁️ Cloudflare WARP, DIRECT #!IOS-ONLY", conf_text)
        self.assertIn("🔓 绕过WiFi拦截 = select, DIRECT, ☁️ Cloudflare WARP #!MACOS-ONLY", conf_text)
        self.assertIn("🔓 绕过WiFi拦截 = select, DIRECT, ☁️ Cloudflare WARP #!TVOS-ONLY", conf_text)
        self.assertIn("# 1.5 绕过家庭 Wi-Fi / 运营商 SNI 拦截", conf_text)
        self.assertIn(
            "DOMAIN-SUFFIX,example.com,🔓 绕过WiFi拦截,extended-matching",
            conf_text,
        )
        active_wifi_bypass_rules = [
            line.strip()
            for line in conf_text.splitlines()
            if line.strip() and not line.strip().startswith("#") and ",🔓 绕过WiFi拦截" in line
        ]
        self.assertEqual(active_wifi_bypass_rules, [])

    # ------------------------------------------------------------------
    # 9. modules/web/ZhihuPWA.sgmodule (HTML viewport-fit=cover Body Rewrite)
    # ------------------------------------------------------------------
    def test_09_zhihu_pwa_body_rewrite(self) -> None:
        mod = load_module("modules/web/ZhihuPWA.sgmodule")
        self.assertEqual(set(mod["sections"].keys()), {"Rule", "Body Rewrite", "MITM"})
        br_lines = [line for _, line in mod["sections"]["Body Rewrite"]]
        self.assertEqual(len(br_lines), 2)

        parsed_rules: list[tuple[re.Pattern[str], list[tuple[str, str]]]] = []
        for line in br_lines:
            toks = line.split()
            self.assertEqual(toks[0], "http-response")
            self.assertEqual(len(toks), 6, f"Expected 6 space-delimited tokens, got {len(toks)}")
            # Ensure no raw quotes inside tokens that could break quote-aware Surge tokenization
            for tok in toks[1:]:
                self.assertNotIn('"', tok)
                self.assertNotIn("'", tok)
            url_re = re.compile(toks[1])
            pairs = [(toks[2], toks[3]), (toks[4], toks[5])]
            for pat, _ in pairs:
                re.compile(pat)
            parsed_rules.append((url_re, pairs))

        www_re, www_pairs = parsed_rules[0]
        zl_re, zl_pairs = parsed_rules[1]

        # Positive HTML URL matches
        for u in (
            "https://www.zhihu.com/",
            "https://www.zhihu.com/hot",
            "https://www.zhihu.com/follow",
            "https://www.zhihu.com/question/19550225/answer/123456",
            "https://www.zhihu.com/people/john.doe",
            "https://www.zhihu.com/search?type=content&q=test.js",
        ):
            self.assertTrue(www_re.search(u), f"Expected www rule to match HTML page {u}")

        for u in (
            "https://zhuanlan.zhihu.com/",
            "https://zhuanlan.zhihu.com/p/123456789",
            "https://zhuanlan.zhihu.com/p/123456789?utm_id=0",
        ):
            self.assertTrue(zl_re.search(u), f"Expected zhuanlan rule to match HTML page {u}")

        # Negative API / static asset / unrelated host matches
        for u in (
            "https://www.zhihu.com/api/v3/feed/topstory/recommend?limit=6",
            "https://www.zhihu.com/api/v4/me",
            "https://www.zhihu.com/commercial_api/real_time_launch_v2",
            "https://www.zhihu.com/zhihu-clean-settings",
            "https://www.zhihu.com/appview/v2/answer/12345",
            "https://www.zhihu.com/comment_v5/answers/123/root_comment",
            "https://www.zhihu.com/static/app.bundle.js?v=1",
            "https://www.zhihu.com/sw.js",
            "https://www.zhihu.com/manifest.webmanifest",
            "https://www.zhihu.com/favicon.ico",
            "https://www.zhihu.com/assets/hero.webp",
            "https://zhuanlan.zhihu.com/api/articles/123456",
            "https://zhuanlan.zhihu.com/static/main.css",
            "https://api.zhihu.com/topstory/recommend",
        ):
            self.assertFalse(www_re.search(u), f"www rule falsely matched non-HTML {u}")
            self.assertFalse(zl_re.search(u), f"zhuanlan rule falsely matched non-HTML {u}")

        # Simulate Surge consecutive JS/PCRE $1/$2 regex replacement via a single Node.js invocation
        node_sim = """
        const fs = require('fs');
        const { pairSets, cases } = JSON.parse(fs.readFileSync(0, 'utf8'));
        const applyOnce = (pairs, body) => {
          let out = body;
          for (const [pat, repl] of pairs) {
            out = out.replace(new RegExp(pat, 'g'), repl);
          }
          return out;
        };
        const out = pairSets.map((pairs) =>
          cases.map((c) => {
            const once = applyOnce(pairs, c.input);
            const twice = applyOnce(pairs, once);
            return { name: c.name, once, twice };
          })
        );
        process.stdout.write(JSON.stringify(out));
        """
        cases = [
            {
                "name": "desktop-ssr-exact",
                "input": '<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"/></head>',
                "expected": '<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover"/></head>',
            },
            {
                "name": "reversed-attr-order",
                "input": '<meta content="width=device-width,initial-scale=1" name="viewport"/>',
                "expected": '<meta content="width=device-width,initial-scale=1,viewport-fit=cover" name="viewport"/>',
            },
            {
                "name": "unquoted-name-and-extra-attr",
                "input": '<meta data-rh="true" name=viewport content="width=device-width,initial-scale=1">',
                "expected": '<meta data-rh="true" name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">',
            },
            {
                "name": "single-quoted-attrs",
                "input": "<meta name='viewport' content='width=device-width,initial-scale=1'/>",
                "expected": "<meta name='viewport' content='width=device-width,initial-scale=1,viewport-fit=cover'/>",
            },
            {
                "name": "mobile-already-has-viewport-fit",
                "input": '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=0,viewport-fit=cover"/>',
                "expected": '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=0,viewport-fit=cover"/>',
            },
            {
                "name": "escaped-json-script-untouched",
                "input": '<script>window.__DATA__={"html":"<meta name=\\"viewport\\" content=\\"width=device-width\\"/>"};</script>',
                "expected": '<script>window.__DATA__={"html":"<meta name=\\"viewport\\" content=\\"width=device-width\\"/>"};</script>',
            },
            {
                "name": "plain-json-untouched",
                "input": '{"data":[{"id":1,"viewport":"test"}]}',
                "expected": '{"data":[{"id":1,"viewport":"test"}]}',
            },
        ]
        proc = subprocess.run(
            ["node", "-e", node_sim],
            input=json.dumps({"pairSets": [www_pairs, zl_pairs], "cases": cases}),
            text=True,
            capture_output=True,
            check=True,
        )
        for results in json.loads(proc.stdout):
            for case, res in zip(cases, results):
                self.assertEqual(res["once"], case["expected"], f"Case {case['name']} failed")
                self.assertEqual(res["twice"], res["once"], f"Case {case['name']} is not idempotent")

    # ------------------------------------------------------------------
    # 10. modules/debug/PWAHtmlExporter.sgmodule (Body Rewrite + local http-request JS, zero http-response script conflict)
    # ------------------------------------------------------------------
    def test_10_pwa_html_exporter_regex_boundaries(self) -> None:
        mod = load_module("modules/debug/PWAHtmlExporter.sgmodule")
        self.assertEqual(set(mod["sections"].keys()), {"Rule", "Body Rewrite", "Script", "MITM"})

        # Must NOT register any http-response [Script] (avoids colliding with Zhihu/Bilibili/third-party web scripts)
        for _, line in mod["sections"]["Script"]:
            self.assertIn("type=http-request", line)
            self.assertNotIn("type=http-response", line)

        p_local_js = get_script_pattern(mod, "pwa-export-local-js")
        for u in (
            "https://www.zhihu.com/__surge_pwa_exporter__.js",
            "https://zhuanlan.zhihu.com/__surge_pwa_exporter__.js",
            "https://x.com/__surge_pwa_exporter__.js",
            "https://mobile.x.com/__surge_pwa_exporter__.js",
            "https://www.bilibili.com/__surge_pwa_exporter__.js",
            "https://search.bilibili.com/__surge_pwa_exporter__.js",
            "https://space.bilibili.com/__surge_pwa_exporter__.js",
            "https://t.bilibili.com/__surge_pwa_exporter__.js",
        ):
            self.assertTrue(p_local_js.search(u), f"pwa-export-local-js missed {u}")
        for u in (
            "https://www.zhihu.com/",
            "https://www.zhihu.com/api/v4/me",
            "https://evil.example/__surge_pwa_exporter__.js",
        ):
            self.assertFalse(p_local_js.search(u), f"pwa-export-local-js should not match {u}")

        br_lines = mod["sections"]["Body Rewrite"]
        self.assertEqual(len(br_lines), 4)
        url_pats = []
        body_pairs = []
        for _, line in br_lines:
            toks = line.split()
            self.assertEqual(toks[0], "http-response")
            self.assertEqual(len(toks), 4, f"Expected 4 whitespace-free tokens in [Body Rewrite], got {len(toks)}")
            url_pats.append(re.compile(toks[1]))
            body_pairs.append((re.compile(toks[2]), toks[3]))

        # Matches HTML navigation pages across Zhihu, X, and Bilibili
        for u in (
            "https://www.zhihu.com/",
            "https://www.zhihu.com/hot",
            "https://www.zhihu.com/question/19550225",
            "https://www.zhihu.com/people/john.doe",
            "https://zhuanlan.zhihu.com/p/123456",
            "https://x.com/home",
            "https://mobile.x.com/jack/status/123",
            "https://www.bilibili.com/",
            "https://www.bilibili.com/en/video/BV1Z3UAzGEmz/",
            "https://search.bilibili.com/all?keyword=test",
            "https://space.bilibili.com/12345/video",
            "https://t.bilibili.com/",
        ):
            self.assertTrue(any(p.search(u) for p in url_pats), f"Body Rewrite missed HTML page {u}")

        # Must NOT match APIs, static assets, or /__surge_pwa_exporter__.js itself
        for u in (
            "https://www.zhihu.com/api/v3/feed/topstory/recommend?limit=6",
            "https://www.zhihu.com/zhihu-clean-settings",
            "https://www.zhihu.com/commercial_api/real_time_launch_v2",
            "https://www.zhihu.com/topstory/recommend?limit=6",
            "https://www.zhihu.com/search_v3?q=test",
            "https://www.zhihu.com/questions/123/feeds",
            "https://www.zhihu.com/comment_v5/answers/123/root_comment",
            "https://www.zhihu.com/static/app.js",
            "https://www.zhihu.com/__surge_pwa_exporter__.js",
            "https://zhuanlan.zhihu.com/api/articles/123",
            "https://x.com/i/api/graphql/abc/HomeTimeline",
            "https://x.com/i/api/1.1/jot/client_event.json",
            "https://x.com/sw.js",
            "https://api.x.com/1.1/statuses/home_timeline.json",
            "https://www.bilibili.com/x/web-interface/nav",
            "https://www.bilibili.com/static/app.js",
        ):
            self.assertFalse(any(p.search(u) for p in url_pats), f"Body Rewrite overlapped {u}")

        # Verify replacement injects once before </body></html>, skips inline JS string "</body>", and is idempotent
        body_re, repl = body_pairs[0]
        py_repl = repl.replace("$1", r"\1")
        sample = '<!DOCTYPE html><html><body><script>const x = "</body>";</script><div>ok</div></body>\n</html>'
        once = body_re.sub(py_repl, sample)
        self.assertEqual(once.count("<script/defer/data-surge-pwa-exporter/src=/__surge_pwa_exporter__.js></script>"), 1)
        self.assertIn('const x = "</body>";', once)
        self.assertTrue(once.endswith("<script/defer/data-surge-pwa-exporter/src=/__surge_pwa_exporter__.js></script></body>\n</html>"))
        twice = body_re.sub(py_repl, once)
        self.assertEqual(twice, once, "Body Rewrite injection must be idempotent")

    # ------------------------------------------------------------------
    # 11. modules/web/BiliBiliWebMobile.sgmodule (HTML-only & disjoint from BiliBili App APIs)
    # ------------------------------------------------------------------
    def test_11_bilibili_web_mobile_regex_boundaries(self) -> None:
        mod = load_module("modules/web/BiliBiliWebMobile.sgmodule")
        self.assertEqual(set(mod["sections"].keys()), {"Rule", "Script", "MITM"})
        p_web = get_script_pattern(mod, "bili-web-mobile")

        for u in (
            "https://www.bilibili.com/",
            "https://www.bilibili.com/en",
            "https://www.bilibili.com/video/BV1Z3UAzGEmz/",
            "https://www.bilibili.com/en/video/BV1Z3UAzGEmz/?spm_id_from=333.1007",
            "https://www.bilibili.com/v/popular/all",
            "https://search.bilibili.com/all?keyword=test",
            "https://space.bilibili.com/3546823618726359/video",
            "https://t.bilibili.com/",
        ):
            self.assertTrue(p_web.search(u), f"bili-web-mobile missed {u}")

        # Must NOT match API paths, static assets, or app/api subdomains handled by BiliBili.ADBlock/Enhanced
        for u in (
            "https://www.bilibili.com/x/web-interface/nav",
            "https://www.bilibili.com/api/v1/test",
            "https://www.bilibili.com/correspond/1/abc",
            "https://www.bilibili.com/static/app.js",
            "https://www.bilibili.com/favicon.ico",
            "https://search.bilibili.com/x/web-interface/search/all/v2?keyword=a",
            "https://api.bilibili.com/x/web-interface/wbi/index/top/feed/rcmd?ps=10",
            "https://app.bilibili.com/x/v2/feed/index?idx=1",
        ):
            self.assertFalse(p_web.search(u), f"bili-web-mobile overlapped {u}")

    # ------------------------------------------------------------------
    # 12. Cloudflare WARP Enhanced Private Relay profile & generator
    # ------------------------------------------------------------------
    def test_12_cloudflare_warp_profile_and_generator(self) -> None:
        import base64
        import importlib.util

        conf_text = (REPO_ROOT / "Surge-AdBlock-US.conf").read_text(encoding="utf-8")

        # Main profile declares WARP policy, safe DIRECT-first privacy egress, anti-loop rules, and FINAL
        self.assertIn(
            "☁️ Cloudflare WARP = wireguard, section-name=cloudflare-warp",
            conf_text,
        )
        self.assertIn("🌐 隐私出口 = select, DIRECT, ☁️ Cloudflare WARP", conf_text)
        self.assertIn("DOMAIN,engage.cloudflareclient.com,DIRECT", conf_text)
        self.assertIn("IP-CIDR,162.159.192.0/24,DIRECT,no-resolve", conf_text)
        self.assertIn("IP-CIDR6,2606:4700:d0::/48,DIRECT,no-resolve", conf_text)
        self.assertIn("FINAL,🌐 隐私出口,dns-failed", conf_text)

        # Financial, Xiaohongshu/Douyin CDN & Google/YouTube direct protection MUST sit AFTER ad-blocking (Section 4) and BEFORE IP rules (Section 5)
        direct_ds_rule = "DOMAIN-SET,https://raw.githubusercontent.com/Hawk-Song/surge/main/rules/derived/direct_protect.conf,DIRECT,extended-matching"
        idx_ad = conf_text.index("DOMAIN-SUFFIX,css-load.com,🔥 强力拦截,extended-matching")
        idx_google_ad = conf_text.index("DOMAIN-WILDCARD,adservice.google.*,🛡️ 广告拦截,extended-matching")
        idx_direct_ds = conf_text.index(direct_ds_rule)
        idx_lan = conf_text.index("RULE-SET,LAN,DIRECT")
        self.assertLess(idx_ad, idx_direct_ds)
        self.assertLess(idx_google_ad, idx_direct_ds)
        self.assertLess(idx_direct_ds, idx_lan)
        direct_entries = {
            l.strip().lower()
            for l in (REPO_ROOT / "rules/derived/direct_protect.conf").read_text(encoding="utf-8").splitlines()
            if l.strip() and not l.strip().startswith("#")
        }
        for required_direct_suffix in (
            ".chase.com",
            ".chasecdn.com",
            ".paypalobjects.com",
            ".bac-assets.com",
            ".wellsfargomedia.com",
            ".citibankonline.com",
            ".americanexpress.com",
            ".aexp-static.com",
            ".aexp.com",
            ".discovercard.com",
            ".ibkr.com",
            ".boc.cn",
            ".bankofchina.com",
            ".icbc.com.cn",
            ".ccb.com",
            ".abchina.com",
            ".cmbchina.com",
            ".alipay.com",
            ".unionpay.com",
            ".xhscdn.com",
            ".xiaohongshu.com",
            ".douyin.com",
            ".amemv.com",
            ".snssdk.com",
            ".zijieapi.com",
            ".douyinvod.com",
            ".zjcdn.com",
            ".douyinpic.com",
            ".byteimg.com",
            ".google.com",
            ".googleapis.com",
            ".gstatic.com",
            ".googleusercontent.com",
            ".g.co",
            ".goo.gl",
            ".google.dev",
            ".gvt1.com",
            ".youtube.com",
            ".youtu.be",
            ".googlevideo.com",
            ".ytimg.com",
            ".ggpht.com",
            ".clients6.google.com",
            ".accounts.google.com",
            ".gemini.google.com",
            ".notebook.google.com",
            ".notebooklm.google.com",
        ):
            self.assertIn(required_direct_suffix, direct_entries)
        # Douyin.sgmodule must use REJECT-DROP for Polaris retry-storm domains while keeping dig.bdurl.net fast-fail REJECT
        dy_mod = (REPO_ROOT / "modules/app/Douyin.sgmodule").read_text(encoding="utf-8")
        self.assertIn("DOMAIN-WILDCARD,polaris*-normal*.zijieapi.com,REJECT-DROP,extended-matching,pre-matching", dy_mod)
        self.assertIn("DOMAIN-SUFFIX,polaris.zijieapi.com,REJECT-DROP,extended-matching,pre-matching", dy_mod)
        self.assertIn("DOMAIN-SUFFIX,dig.bdurl.net,REJECT,extended-matching,pre-matching", dy_mod)
        # Merged QUIC block covering youtube/googlevideo/youtubei.googleapis.com & xhscdn.com MUST stay BEFORE Section 4.5 direct_protect DOMAIN-SET
        quic_line = next(
            (l for l in conf_text.splitlines() if l.startswith("AND,((PROTOCOL,UDP),(DEST-PORT,443),") and ",🚫 屏蔽QUIC" in l),
            "",
        )
        self.assertIn("(DOMAIN-SUFFIX,googlevideo.com,extended-matching)", quic_line)
        self.assertIn("(DOMAIN-SUFFIX,youtube.com,extended-matching)", quic_line)
        self.assertIn("(DOMAIN-SUFFIX,youtubei.googleapis.com,extended-matching)", quic_line)
        self.assertIn("(DOMAIN-SUFFIX,xhscdn.com,extended-matching)", quic_line)
        self.assertLess(conf_text.index(quic_line), idx_direct_ds)
        xhs_mod = (REPO_ROOT / "modules/app/Xiaohongshu.sgmodule").read_text(encoding="utf-8")
        xhs_quic = next(
            (l for l in xhs_mod.splitlines() if l.startswith("AND,((PROTOCOL,UDP),(DEST-PORT,443),") and ",REJECT-NO-DROP" in l),
            "",
        )
        self.assertIn("(DOMAIN-SUFFIX,xhscdn.com,extended-matching)", xhs_quic)

        # Public profile MUST ONLY use the all-0x01 dummy placeholder (never a real private key)
        dummy_key = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE="
        self.assertIn("[WireGuard cloudflare-warp]", conf_text)
        self.assertIn(f"private-key = {dummy_key}", conf_text)
        self.assertIn("self-ip-v6 = 2606:4700:110::2", conf_text)
        priv_matches = re.findall(r"(?m)^\s*private-key\s*=\s*(\S+)", conf_text)
        self.assertEqual(priv_matches, [dummy_key])

        # .gitignore must block local private WARP credential files
        gitignore = (REPO_ROOT / ".gitignore").read_text(encoding="utf-8")
        self.assertIn("CloudflareWARP*.sgmodule", gitignore)
        self.assertIn("wgcf-account.toml", gitignore)

        # Offline unit tests for tools/gen_warp_module.py
        spec = importlib.util.spec_from_file_location(
            "gen_warp_module", REPO_ROOT / "tools" / "gen_warp_module.py"
        )
        assert spec and spec.loader
        gw = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(gw)

        # X25519 keygen produces valid 32-byte Base64 private & public keys
        priv_b64, pub_b64 = gw.generate_x25519_keypair()
        self.assertEqual(len(base64.b64decode(priv_b64)), 32)
        self.assertEqual(len(base64.b64decode(pub_b64)), 32)
        self.assertNotEqual(priv_b64, pub_b64)

        # client_id decoding across Base64, hex, slash-decimal, and bracket-list formats
        self.assertEqual(gw.decode_client_id("Uwzr"), "83/12/235")
        self.assertEqual(gw.decode_client_id("530ceb"), "83/12/235")
        self.assertEqual(gw.decode_client_id("0x530CEB"), "83/12/235")
        self.assertEqual(gw.decode_client_id("83/12/235"), "83/12/235")
        self.assertEqual(gw.decode_client_id("[83, 12, 235]"), "83/12/235")
        self.assertIsNone(gw.decode_client_id(""))
        with self.assertRaises(ValueError):
            gw.decode_client_id("256/0/1")

        # Offline wgcf-profile.conf parsing and Surge .sgmodule rendering (both embedded & Keystore modes)
        sample_wgcf = (
            "[Interface]\n"
            f"PrivateKey = {priv_b64}\n"
            "Address = 172.16.0.2/32, 2606:4700:110:8000::2/128\n"
            "DNS = 1.1.1.1\n"
            "MTU = 1280\n"
            "[Peer]\n"
            "PublicKey = bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=\n"
            "AllowedIPs = 0.0.0.0/0, ::/0\n"
            "Endpoint = engage.cloudflareclient.com:2408\n"
        )
        parsed = gw.parse_wgcf_profile(sample_wgcf, client_id_override="Uwzr")
        self.assertEqual(parsed["self_ip"], "172.16.0.2")
        self.assertEqual(parsed["self_ip_v6"], "2606:4700:110:8000::2")
        self.assertEqual(parsed["client_id"], "83/12/235")

        rendered = gw.render_sgmodule(parsed, device_label="iPhone")
        self.assertIn("#!name=Cloudflare WARP 私有密钥 (iPhone)", rendered)
        self.assertIn("[WireGuard cloudflare-warp]", rendered)
        self.assertIn(f"private-key = {priv_b64}", rendered)
        self.assertIn("self-ip = 172.16.0.2", rendered)
        self.assertIn("self-ip-v6 = 2606:4700:110:8000::2", rendered)
        self.assertIn("dns-server = 1.1.1.1, 1.0.0.1, 2606:4700:4700::1111, 2606:4700:4700::1001", rendered)
        self.assertIn('allowed-ips = "0.0.0.0/0, ::/0"', rendered)
        self.assertIn("client-id = 83/12/235", rendered)

        rendered_ks = gw.render_sgmodule(parsed, device_label="Mac", keystore_name="cloudflare-warp-key")
        self.assertIn("private-key-keystore-name = cloudflare-warp-key", rendered_ks)
        self.assertNotIn(priv_b64, rendered_ks)


if __name__ == "__main__":
    unittest.main(verbosity=2)


