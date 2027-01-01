# 问题排查与解决实录（Troubleshooting Log）

本文档按 **「问题是什么 → 什么原因导致的 → 最后怎么解决的」** 的统一结构，完整记录本仓库在实际 iOS / macOS Surge 6 使用与调优过程中遇到并已彻底解决的典型问题，便于日后回溯或同类问题秒级复现修复。

## 速查目录

| # | 问题简述 | 根因关键词 | 关键提交 / 涉及文件 |
| :-: | :--- | :--- | :--- |
| 1 | 广告测试站未达满分 | 漏网国际广告域 + 浏览器 DoH / Private Relay 绕过 | `9b3221b` · [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) |
| 2 | 部分视频站开 Surge 无法播放 | Surge 默认拦截 DNS `HTTPS/SVCB`（Type 65）导致 ECH 失效 | `a207a12` · [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) |
| 3 | 网页被 Ad-Shield 重插广告 & 穿山甲备用域漏网 | Ad-Shield 轮换域恢复广告 + `tiktokpangle-b.us` 备用域 | `86bf5b9` / `cb94188` · [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) |
| 4 | 百度网盘 App「游戏中心」去不掉 | 漏 MITM `diskapi.baidu.com` + 整包拦截触发客户端回退 | `7fd4f6c` / `c40bf6b` · [BaiduNetdisk.sgmodule](../modules/app/BaiduNetdisk.sgmodule) |
| 5 | 知乎 PWA 模式右侧大块留白 | 桌面版 HTML 缺少 `viewport-fit=cover` | `faff5b5` · [ZhihuPWA.sgmodule](../modules/web/ZhihuPWA.sgmodule) |
| 6 | PWA 无法调用 SingleFile，且初版导出模块破坏知乎排版 | Surge 同 URL 仅执行 1 个 `http-response` 脚本发生槽位抢占 | `ea148e8` / `bdc292d` · [PWAHtmlExporter.sgmodule](../modules/debug/PWAHtmlExporter.sgmodule) |
| 7 | B 站桌面网页版在手机 / PWA 上排版错乱 | 固定宽屏布局未做移动端视口与播放器适配 | `bc45ef0` · [BiliBiliWebMobile.sgmodule](../modules/web/BiliBiliWebMobile.sgmodule) |
| 8 | 家庭 Wi-Fi + 开 Surge 无法打开部分 HTTPS 站点 | Xfinity CyberSecure 网关旁路检测明文 TLS SNI 并伪造断连 | `5c275b2` · [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) |
| 9 | 开 Surge 后失去 iCloud Private Relay 隐私保护 | 系统 VPN 与 Private Relay 互斥，且加密隧道会令去广告失效 | `556c520` · [CLOUDFLARE-WARP-GUIDE.md](./CLOUDFLARE-WARP-GUIDE.md) / [gen_warp_module.py](../tools/gen_warp_module.py) |
| 10 | 更新配置后 `🌐 隐私出口` 看不到 WARP（`0 Proxies`） | `private-key-keystore-name` 版本兼容 + Linked Profile 未关联新分段 | `1240de2` · [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) |
| 11 | 小红书开启 WARP 后封面图大面积空白加载不出来 | `TencentEdgeOne` 对 WARP 共享 IP TCP Reset + `xhscdn.com` QUIC 穿 WireGuard 黑洞 + 无 ECS 跨境解析 | `1142b62` · [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) / [Xiaohongshu.sgmodule](../modules/app/Xiaohongshu.sgmodule) |
| 12 | 开启 WARP 后 Gemini App Notebooks 加载失败 | WARP 共享 IP 触发 Google 归属地误判（`1060`）/ `/sorry/` 反爬及 `signaler-pa` TCP Reset | `f32dc8a` · [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) |
| 13 | 开启 WARP 后抖音视频加载慢 + Polaris 疯狂重试风暴 | 抖音音视频 CDN 全走 WARP（`1.1.1.1` 无 ECS 漂移至国内节点 + 共享 IP 限流 + QUIC 穿 WireGuard 降速）且 `polaris*` 用 `REJECT` 触发 47 次/2.5s RST 风暴 | [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) / [Douyin.sgmodule](../modules/app/Douyin.sgmodule) |
| 14 | 开启 WARP 后 Google 偶尔被识别到中国（「WARP 送中」） | 此前仅放行部分 Google AI/API 子域，`google.com` / `mtalk.google.com` / `youtube.com` 等仍落入 `FINAL -> WARP`，轮换抽中被 Google 标为 CN 的共享出口 IP | [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) / [direct_protect.conf](../rules/derived/direct_protect.conf) |
| 15 | 开启 WARP 后 Amex 网站打不开（白屏/卡死） | `americanexpress.com` 走 `DIRECT`，但配套静态资源域 `www.aexp-static.com` 落入 `FINAL -> WARP`，触发 Akamai WAF 跨 IP 风控连续 `Connection reset` | [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) / [direct_protect.conf](../rules/derived/direct_protect.conf) |
| 16 | 开启 WARP 后中国银行 App 指纹登录界面加载不出来 | `mbs.boc.cn` / `ebsnew.boc.cn` / `openapi.boc.cn` 等核心接口落入 `FINAL -> WARP`，全部发出 ~1.5 KB TLS 握手后 `inBytes = 0` 被国内源站丢弃 | [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) / [direct_protect.conf](../rules/derived/direct_protect.conf) |

---

## 1. 广告测试站未达到满分

- **问题是什么**
  开启 Surge 后测试 `d3ward.com/adblock`、`adblock-tester.com`、`adblocktester.pages.dev/zh/` 三个广告拦截评测网站，均无法拿到满分。
- **什么原因导致的**
  1. 少量欧美广告联盟、前端 RUM / 会话回放与社交像素子域尚未覆盖在基础规则集中；
  2. 浏览器若启用了自带安全 DNS（DoH）+ HTTP/3（UDP/443），或 Safari 开启了 iCloud Private Relay，请求会直接绕过 Surge DNS 与 `extended-matching`。
- **最后怎么解决的**
  - 在 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 精准补齐国际广告、RUM 与追踪子域（避免误杀主站与登录）；
  - 在 [README.md](../README.md) 增加浏览器防绕过检查项（关闭浏览器内置 DoH、处理 QUIC/Private Relay 绕过）。

---

## 2. 部分视频网站开 Surge 无法播放，关掉 Surge 恢复

- **问题是什么**
  部分视频站点在开启 Surge 时点击播放失败或 TLS 握手异常，关闭 Surge 后立即可播。
- **什么原因导致的**
  Surge 为保证 Fake-IP 机制正常运转，默认会将 DNS `HTTPS/SVCB`（Type 65）查询返回 `Not Implemented`。这导致 Safari 与系统应用无法拿到 Cloudflare ECH（Encrypted Client Hello，加密 SNI）与 HTTP/3 参数，在部分宽带网关下退化为明文 SNI 握手从而触发异常断开（`WRONG_VERSION_NUMBER` 等）。
- **最后怎么解决的**
  - 在 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) `[General]` 段显式开启 `allow-dns-svcb = true`（`a207a12`），放行 Type 65 记录，让客户端正常协商 ECH 与 HTTP/3。

---

## 3. 网页被 Ad-Shield 重新插广告 & 穿山甲备用广告域漏网

- **问题是什么**
  部分欧美网站在常规广告被拦后仍会重新冒出广告，同时抓包日志中发现 `tiktokpangle-b.us` 广告 SDK 域名漏网。
- **什么原因导致的**
  1. 部分网站接入了 **Ad-Shield** 反广告拦截恢复引擎，当主广告域被拒后，通过 `content-loader.com`、`html-load.com`、`css-load.com` 轮换子域重新注入广告资源；
  2. 字节跳动海外穿山甲（Pangle）SDK 启用了主规则集未覆盖的备用域名 `tiktokpangle-b.us`。
- **最后怎么解决的**
  - 将 `content-loader.com`、`html-load.com`、`css-load.com` 加入可一键放行的 **`🔥 强力拦截`** 策略组（`86bf5b9`），既能拦截恢复广告，又方便遇到极少数重度 Ad-Shield 站点白屏时一键切为 `DIRECT`；
  - 将 `tiktokpangle-b.us` 加入 **`🛡️ 广告拦截`**（`cb94188`），并将排查与放行方案写入 [README.md](../README.md)。

---

## 4. 百度网盘 App「游戏中心」去不掉 & 手机端调试流程固化

- **问题是什么**
  已启用 `BaiduNetdisk.sgmodule`，但百度网盘 App 里的「游戏中心」等推广入口仍然可见；同时手机上逐条翻看 Surge 请求效率太低。
- **什么原因导致的**
  1. 使用 iOS 快捷指令调用 Surge 本地 HTTP API（`/v1/requests/recent`）导出最近请求 JSON 后定位发现：新版百度网盘将部分推广卡片接口迁移到了 `diskapi.baidu.com`，而原模块 `[MITM]` 未包含该主机名；
  2. 对 `gamecenter` / `usercard` 接口粗暴直接返回空或 `REJECT` 会触发客户端结构校验失败或回退本地缓存。
- **最后怎么解决的**
  - 在 [modules/app/BaiduNetdisk.sgmodule](../modules/app/BaiduNetdisk.sgmodule) 的 `[MITM]` 补齐 `diskapi.baidu.com`，改用 Surge 6 原生 `http-response-jq` 保留外层 JSON 信封并精准清空推广数组（`7fd4f6c`）；
  - 将整套 **iOS 快捷指令 `Surge 诊断` + 本地只读 JSON 定位器 + 调试沙盒** 固化为 [docs/IOS-APP-DEBUG-GUIDE.md](./IOS-APP-DEBUG-GUIDE.md) 与 [README.md](../README.md) 流程（`86e2829`、`c40bf6b`）。

---

## 5. 知乎 PWA 模式右侧出现大块空白

- **问题是什么**
  将知乎桌面网页版添加到 iOS 主屏幕后，以 PWA 独立窗口模式打开时页面右侧留出一条明显空白区域。
- **什么原因导致的**
  知乎桌面版 HTML 的 `<meta name="viewport">` 未包含 `viewport-fit=cover`，在 iOS PWA 全屏安全区布局下 WebKit 保留了右侧安全区留白。
- **最后怎么解决的**
  - 新增纯 Surge 6 `[Body Rewrite]` 模块 [modules/web/ZhihuPWA.sgmodule](../modules/web/ZhihuPWA.sgmodule)（零 JS 开销，`faff5b5`），精准匹配知乎主站与专栏的 HTML 页面，自动在 `<meta name="viewport">` 中补齐 `viewport-fit=cover`。

---

## 6. PWA 内无法用 Safari 插件导网页，且初版导出模块破坏了知乎排版

- **问题是什么**
  1. 在 iOS PWA 独立窗口里无法调用 Safari 的 SingleFile 等扩展保存当前渲染后的网页 HTML；
  2. 做出第一版 `PWAHtmlExporter.sgmodule` 后，用户原有自定义知乎手机排版脚本失效，知乎页面布局直接崩坏。
- **什么原因导致的**
  1. iOS PWA 独立 WebView 沙盒隔离了 Safari 浏览器扩展；
  2. **Surge 架构硬限制：同一个 URL 在同一次请求中最多只能执行 1 个 `http-response` 脚本**。第一版导出模块使用 `type=http-response` 往 HTML 注入按钮脚本，结果抢占并覆盖了用户本地已启用的知乎手机排版脚本。
- **最后怎么解决的**
  - 彻底重构 [modules/debug/PWAHtmlExporter.sgmodule](../modules/debug/PWAHtmlExporter.sgmodule) 与 [scripts/debug/pwa_html_exporter.js](../scripts/debug/pwa_html_exporter.js)（`bdc292d`）：
    - 用 Surge 6 原生 **`[Body Rewrite]`** 在 HTML 末尾 `</body></html>` 前插入一行轻量 `<script/defer/data-surge-pwa-exporter/src=/__surge_pwa_exporter__.js></script>`（不占用 `http-response` 脚本槽位，与任意第三方/自定义排版脚本 100% 共存）；
    - 用 **`type=http-request`** 拦截虚拟路径 `/__surge_pwa_exporter__.js` 在本地直接返回 JS 正文（零外部网络请求）；
  - 在无头浏览器中实测与知乎排版脚本共存无冲突，并将支持范围扩展到知乎、X、B 站。

---

## 7. B 站桌面网页版在手机 / PWA 窄屏下难以浏览

- **问题是什么**
  在手机端通过桌面版访问 B 站（首页、视频播放页、搜索页、UP 主空间、动态页）时，页面横向溢出、播放器区域过小、点击视频强制开新标签页。
- **什么原因导致的**
  B 站桌面网页按宽屏固定多列布局渲染，没有为手机窄屏和 PWA 独立窗口提供响应式重排与同页跳转逻辑。
- **最后怎么解决的**
  - 新增自托管纯本地模块 [modules/web/BiliBiliWebMobile.sgmodule](../modules/web/BiliBiliWebMobile.sgmodule) + [scripts/bilibili/web_mobile.js](../scripts/bilibili/web_mobile.js)（`bc45ef0`）：
    - 正则严格限定仅匹配 HTML 页面，与 `BiliBili.ADBlock` / `BiliBili.Enhanced` 处理的 App API 子域和接口完全互斥；
    - 注入响应式移动布局、全宽 16:9 播放器重排及同页跳转，并补充了单元与正则边界回归测试。

---

## 8. 家庭 Wi-Fi 下开启 Surge 无法打开部分 HTTPS 站点

- **问题是什么**
  连着家里 Wi-Fi 且开启 Surge 时，Safari 访问个别托管在 Cloudflare 的 HTTPS 站点报 `Safari can't open the page because it couldn't establish a secure connection to the server.`；但关掉 Surge 或切到 5G 蜂窝网络即可立刻打开。
- **什么原因导致的**
  1. 调取 Surge 请求 JSON 日志并结合直连探测证实：**Surge 并未拦截该域名**（命中 `FINAL -> DIRECT`，`rejected: false`），且目标站点本身完全健康（HTTP/2 200、Let's Encrypt 证书有效，托管在 Cloudflare）；
  2. 通过日志里的时延与字节特征完成物理定位：本机到 Cloudflare 的真实 TCP RTT 为 `18–31 ms`，但每次发出含明文 TLS SNI 的 ClientHello（`outBytes: 1544`）后，仅过 **`6.8–8.8 ms`**（远小于真实往返时延）就收到恰好 `inBytes: 256` 并 `Remote closed sending stream`——实锤是**家庭宽带安全网关（Xfinity CyberSecure / Advanced Security）对明文 TLS SNI 进行旁路深度包检测并伪造断连**；
  3. 关掉 Surge 之所以能打开，是因为 Apple 系统在无活跃 VPN 时自动恢复了 Safari 的 **iCloud Private Relay** 加密隧道，绕过了家庭宽带 SNI 检测；切 5G 则是绕开了 Xfinity 网络。
- **最后怎么解决的**
  - **轻量分流方案（`5c275b2`）**：在 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 新增跨平台策略组 **`🔓 绕过WiFi拦截`**（利用 `#!IOS-ONLY` / `#!MACOS-ONLY` / `#!TVOS-ONLY` 让 iOS 默认用 Surge 内置 `CELLULAR` 优先走 5G 蜂窝、无蜂窝自动回退 Wi-Fi，Mac/tvOS 保持 `DIRECT`），用户可在本机私有 `.sgmodule` 中将需绕过的私人域名指向该组（不在公开仓库明文暴露）；开启下节的 Cloudflare WARP 后更是全站加密出站，无需逐个维护域名列表。

---

## 9. 开启 Surge 后失去 iCloud Private Relay —— 打造“支持去广告的增强版 Private Relay”

- **问题是什么**
  开启 Surge（或任何系统 VPN 工具）后，iOS 系统会强制让 VPN 接管原本受 iCloud Private Relay 保护的流量（二者互斥；且即便强行走 Private Relay，加密隧道也会令 Surge 看不到域名，所有去广告与脚本彻底失效），导致用户无法同时兼得 **“全机去广告” + “对网站隐藏真实 IP” + “对家庭宽带彻底隐藏 SNI”**。
- **什么原因导致的**
  iCloud Private Relay 在离开 Safari 之前即将流量双跳加密封装进 `mask.icloud.com`，处于 Surge 之前；要兼得两者的唯一架构是颠倒顺序——让流量**先经 Surge 完成去广告、MITM 与脚本改写，再把剩余干净流量送入加密出站隧道**。
- **最后怎么解决的**
  - 在 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 内置免费 **Cloudflare WARP（WireGuard）** 隐私出站能力（`556c520`）：
    - 置顶新增一键总开关 **`🌐 隐私出口 = select, DIRECT, ☁️ Cloudflare WARP`**（默认 `DIRECT` 零中断，切换一次后 Surge 永久记忆），`FINAL` 改为 `FINAL,🌐 隐私出口,dns-failed`，并将 `☁️ Cloudflare WARP` 一并加入 `🔓 绕过WiFi拦截`；
    - 在去广告规则（第 4 节）之后、IP 规则（第 5 节）之前新增 **第 `4.5` 节直连保护**，自动让美区主流银行 / 券商 / 支付 / 政务与 Apple 核心推送走本机真实 IP `DIRECT`，避免共享 WARP IP 触发银行反 VPN 风控锁号，同时补齐 WARP 接入点 IPv4/IPv6 防回环规则；
    - **公开仓库零私钥分离设计**：新增 [tools/gen_warp_module.py](../tools/gen_warp_module.py)（支持直接调用 Cloudflare `v0a5641` API 注册独立免费 WireGuard 凭据及离线转换 `wgcf` 配置）与 [.gitignore](../.gitignore) 防泄露规则，每台设备用独立的本地私有模块 `CloudflareWARP-*.sgmodule` 覆盖 `[WireGuard cloudflare-warp]`，详细手册见 [docs/CLOUDFLARE-WARP-GUIDE.md](./CLOUDFLARE-WARP-GUIDE.md)；
  - 实测在 Safari 打开 `https://cloudflare.com/cdn-cgi/trace` 返回 `warp=on`、`ip=104.28.x.x`、`colo=SJC`、`loc=US`，家庭 Wi-Fi 下彻底免疫 Xfinity SNI 拦截，且所有去广告与模块 100% 保留。

---

## 10. 更新配置后 Surge iOS 策略组看不到 `☁️ Cloudflare WARP`（`0 Proxies`）

- **问题是什么**
  推送完 WARP 主配置并在手机端点击更新后，Policy Group 里已经出现 `🌐 隐私出口`，但点开只有 `DIRECT`，`Profiles` 页面显示 `0 Proxies`。
- **什么原因导致的**
  两层原因叠加：
  1. **占位段版本兼容缺陷**：初版主配置在 `[WireGuard cloudflare-warp]` 使用了仅 Surge iOS `6.1.0+` 才支持的 `private-key-keystore-name` 且未写 `self-ip-v6`。用 Surge 官方在线校验接口（`services.nssurge.com`）实测，6.0.x 解析器会直接报错 `The parameter 'private-key' is required and must be provided.` 并丢弃该策略；
  2. **Surge 6 Linked Profile（关联配置）分段同步机制**：此前开启 MITM 证书时，Surge 6 将远程托管配置自动转为了 **Linked Profile（`Linked: Surge-AdBlock-US`）**，仅把导入当时存在的分段用 `#!include` 链接到 GitHub——后来主文件新增 `[Proxy]` 条目与 `[WireGuard cloudflare-warp]` 分段时，旧版关联外壳不会自动补写 `[WireGuard *]` 的 `#!include`，导致刷新关联配置后依然 `0 Proxies`。
- **最后怎么解决的**
  1. 将 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 末尾的 `[WireGuard cloudflare-warp]` 占位段改为全版本兼容的明显哑私钥（全 `0x01` Base64 `AQEB...`）并补齐双栈 `self-ip-v6` 与 IPv6 DNS，精简 `[Proxy]` 声明行，经 Surge 官方解析器校验通过（`{"valid": true}`，`1240de2`）；
  2. 在 Surge iOS 6 的 **`Managed Profile Scope`** 中**勾选除 `MITM` 之外的全部 7 项**（`General`、`Proxy`、`Proxy Group`、`Rule`、`Host`、`URL Rewrite`、`WireGuard cloudflare-warp`，切勿勾选 `MITM` 或点 `Fully Managed Mode`），再点 **Update Linked Profiles Now**；同时注意 Surge iOS 界面无“选择系统已有证书”按钮，重建配置前应先从旧配置 `Text Mode` 的 `[MITM]` 段复制 `ca-p12` 与 `ca-passphrase`（若旧配置已删则重新生成并信任新 CA 证书），并确认开启本地私有模块 `Cloudflare WARP 私有密钥 (iPhone)`，问题彻底解决。

---

## 11. 小红书开启 Cloudflare WARP 后首页封面图大面积空白加载不出来

- **问题是什么**
  开启 **`🌐 隐私出口 = ☁️ Cloudflare WARP`** 后，小红书首页（Explore）的文字标题与用户头像都能正常显示，但笔记封面图经常大面积空白灰块、持续转圈加载不出来。
- **什么原因导致的**
  结合 Surge 请求 JSON 日志与实测小红书各 CDN 域名，定位到三层叠加原因：
  1. **WARP 共享出口触发 CDN 主动断连与 GSLB 测速风暴**：日志显示小红书全部流量经 `☁️ Cloudflare WARP` 出口（`xhs-real-ip: 104.28.x.x`）访问 `TencentEdgeOne`（`43.175.136.145` / `240d:c010:c8:3::10f`）时直接收到 **`TCP error: Connection reset.`**，导致小红书 Cronet 内核陷入 GSLB `/speedtest` 与 30+ 裸 IP 并发探测风暴；
  2. **图床 `xhscdn.com` 走 QUIC (UDP/443) 穿 WireGuard 触发 PMTU 黑洞**：实测发现能正常加载的头像域 `sns-avatar-qc.xhscdn.com` 仅走 HTTP/2 TCP（无 `alt-svc`），而北美笔记封面图床 `sns-na-i1.xhscdn.com` 显式广播 **`alt-svc: h3=":443", quic=":443"`**；原配置仅屏蔽了 `xiaohongshu.com` 的 QUIC 而遗漏 `xhscdn.com`，大包 QUIC Initial 穿过 `mtu = 1280` 的 WireGuard 隧道极易丢包卡死；
  3. **WireGuard 内 `1.1.1.1` 无 ECS 导致跨境解析漂移**：实测 `1.1.1.1` 将 `edith.xiaohongshu.com` / `sns-na-i2.xhscdn.com` 解析到阿里昆仑或北京电信节点，而直连走 Google DoH（支持 ECS）则就近解析到美国西海岸 Akamai / 边缘节点。
- **最后怎么解决的**
  1. 在 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 第 `3` 节（`🚫 屏蔽QUIC`）与 [modules/app/Xiaohongshu.sgmodule](../modules/app/Xiaohongshu.sgmodule) `[Rule]` 中补齐 `xhscdn.com`（及 `rnote.com`）的 `UDP/443` `REJECT-NO-DROP` 规则，强制图床毫秒级回退稳定的 HTTP/2 TCP；
  2. 在 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 第 `4.5` 节（**严格位于第 4 节去广告之后、第 5 节 IP 规则之前**）新增小红书 / RedNote 业务与图床 CDN 域名（`xiaohongshu.com`、`xhscdn.com`、`xhscdn.net`、`rnote.com` 及对应 CNAME）直连规则：广告/追踪域名与 MITM 去水印依然 100% 生效，干净的图文请求直接走本机美区住宅 IP 就近拉取，彻底避开 WARP 共享 IP 风控与隧道开销。

---

## 12. 开启 Cloudflare WARP 后 Gemini App 侧边栏 Notebooks 加载失败（`Couldn't connect`）

- **问题是什么**
  开启 **`🌐 隐私出口 = ☁️ Cloudflare WARP`** 后，在 Gemini iOS App 侧边栏查看 **Notebooks（Gemini Notebook / NotebookLM）** 列表时持续显示 **`Couldn't connect` / `Retry`**，无法加载。
- **什么原因导致的**
  全量审计主配置全部 8 份去广告/防追踪规则集及 MITM 模块，确认 **0 条规则误杀或 MITM 解密**任何 Gemini / NotebookLM / Google AI 功能域名（日志中仅拦截纯 Firebase GA4 埋点 `app-analytics-services.com`）。真正诱因在于 **Cloudflare WARP 共享出口 IP 与 Google AI / 核心 API 的兼容性冲突**：
  1. **Google 对 WARP 共享出口的误判归属地与反爬风控**：Google 经常将 Cloudflare WARP 共享 IPv4/IPv6 段误判为受限地区（触发 `BardErrorInfo [1060]`）或触发异常流量检测返回 `302 -> www.google.com/sorry/index` 验证码页；移动端原生 App 无法渲染网页 CAPTCHA，直接报错 `Couldn't connect`；
  2. **WireGuard 隧道内 Google 实时通道断连**：Surge 日志直接观测到 `signaler-pa.googleapis.com` 与 `www.gstatic.com` 经 `☁️ Cloudflare WARP` 时频繁出现 **`TCP error: Connection reset.`** 及 **`QUIC-BLOCK`**，导致长连接与数据同步不断重试失败；
  3. **已登录账号走共享 IP 无额外隐私增益**：Gemini / NotebookLM 请求本身携带 Google OAuth 身份令牌，强行走共享 WARP IP 既无法对 Google 匿名，还会放大风控与断连风险。
- **最后怎么解决的**
  - 在 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 第 `4.5` 节（**严格位于第 3 节 YouTube QUIC 拦截及第 4 节广告/遥测拦截之后、第 5 节 IP 规则之前**）新增 **Google AI（Gemini / Gemini Notebook / NotebookLM）与 Google 核心 API / 鉴权**的 `DIRECT` 直连保护（`googleapis.com`、`gstatic.com`、`googleusercontent.com`、`clients6.google.com`、`clients.google.com`、`apis.google.com`、`accounts.google.com`、`gemini.google.com`、`gemini.google`、`notebook.google.com`、`notebook.google`、`notebooklm.google.com`、`notebooklm.google`、`aistudio.google.com`、`labs.google` 等）：
    - Google Ads / Analytics / Firebase 遥测（`googleads.*`、`ogads-pa.*`、`firebaselogging*`、`crashlyticsreports-pa`、`csi.gstatic.com`、`app-analytics-services.com`）与 YouTube QUIC 降级仍 100% 生效；
    - 整个 Gemini / NotebookLM 会话与 OAuth 鉴权统一走本机干净的美区住宅 IP，消除 Split-IP 校验不一致、WARP 误判风控与 `Connection reset`，同时其余第三方网页浏览继续受 `☁️ Cloudflare WARP` 隐私保护。

---

## 13. 开启 Cloudflare WARP 后抖音视频加载慢 & Polaris 高频重试风暴

- **问题是什么**
  开启 **`🌐 隐私出口 = ☁️ Cloudflare WARP`** 并启用 [modules/app/Douyin.sgmodule](../modules/app/Douyin.sgmodule) 后，刷抖音视频起播和缓冲偏慢；导出 Surge 最近 49 条请求 JSON 后发现 2.7 秒内出现 47 条 `polaris3-normal-zb.zijieapi.com` 连续被拒记录，且抖音核心连接落入了 `FINAL -> ☁️ Cloudflare WARP`。
- **什么原因导致的**
  结合 Surge 请求日志与美区实测抖音 CDN，定位到两层叠加根因：
  1. **抖音音视频 CDN 与核心 API 全量走 `☁️ Cloudflare WARP` 隧道**：日志显示 `frontier100-aweme.amemv.com` 等未命中第 4.5 节直连保护的抖音域名先在第 5 节触发 `RULE-SET LAN` 本地 DNS 解析，再落入 `FINAL -> ☁️ Cloudflare WARP` 并经 WireGuard 远端 `1.1.1.1`（无 ECS）二次解析到北京铁通等国内运营商 IP（`122.14.236.82`）；与此同时，抖音视频与图片 CDN（`douyinvod.com`、`zjcdn.com`、`douyinpic.com`、`byteimg.com` 等）在美区直连可直接命中低延迟美西/美东节点（`23–50 ms`），走 WARP 共享 IP 则面临 AliKunlun / 华为云 CDN / ByteCDN 限流、无 ECS 跨境回源以及 TTQUIC（UDP/443）经 `mtu = 1280` WireGuard 隧道双重封装降速；
  2. **`polaris*-normal*.zijieapi.com` 使用 `REJECT` 触发 20 req/s 重试风暴**：[modules/app/Douyin.sgmodule](../modules/app/Douyin.sgmodule) 原规则对字节增长/激励 SDK `polaris*-normal*.zijieapi.com` 使用 `REJECT`（毫秒级回 TCP RST），导致抖音 TTNet 经 IPv6 实地址（`[2404:2280:1b4:0:3::54]:443`）每 200 ms 并发重试 4 次、2.5 秒狂发 47 次连接，直至 Surge 触发保护自动升级为 `REJECT-DROP`（`Due to frequent triggering, REJECT policy upgraded to REJECT-DROP`）；对比同窗口内已使用 `REJECT-DROP` 的 `log-hl.snssdk.com` 仅触发 1 次即静默收敛。
- **最后怎么解决的**
  1. 在 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 第 `4.5` 节（**严格位于第 4 节去广告与 `Douyin.sgmodule` 之后、第 5 节 IP 规则之前**）新增抖音核心业务与音视频/图片 CDN 域名（`douyin.com`、`iesdouyin.com`、`amemv.com`、`snssdk.com`、`zijieapi.com`、`douyinvod.com`、`idouyinvod.com`、`zjcdn.com`、`douyincdn.com`、`douyinpic.com`、`byteimg.com`、`bytednsdoc.com`、`bytecdn.cn`、`toutiaovod.com`、`ixigua.com`、`pstatp.com` 等）的 `DIRECT` 直连保护：广告/穿山甲/Polaris/PCDN/遥测拦截与 MITM 去水印 100% 保持生效，同时干净视频流直接走本机美区住宅 IP 就近拉取并跳过 `RULE-SET,LAN` 多余 DNS 解析；
  2. 在 [modules/app/Douyin.sgmodule](../modules/app/Douyin.sgmodule) 第 `4` 节将 `polaris*-normal*.zijieapi.com`、`polaris.zijieapi.com`、`activity-ag.awemeughun.com`、`pitaya.bytedance.com` 改为 **`REJECT-DROP`**，首包即静默阻断重试风暴与耗电，同时保留 `dig.bdurl.net`（HTTPDNS）为 `REJECT` 确保毫秒级回退系统 DNS。

---

## 14. 开启 Cloudflare WARP 后 Google 偶尔被识别到中国（「WARP 送中」）

- **问题是什么**
  开启 **`🌐 隐私出口 = ☁️ Cloudflare WARP`** 后，日常使用 Google 服务时偶尔出现位置/区域被判定回中国大陆（或触发地区受限与验证码）。
- **什么原因导致的**
  核查 Surge 抓包 JSON 日志，确认配置内不存在任何回国规则，且 Google 目标节点 IP（`172.217.113.4`、`142.250.141.188`、`74.125.137.188`）均位于美国加州 Mountain View；真正诱因是**分裂分流 + WARP 共享出口 IP 被 Google 动态定位「送中」**：
  1. **部分 Google 域名未纳入第 `4.5` 节直连保护**：此前仅放行了 `googleapis.com`、`gstatic.com`、`accounts.google.com`、`gemini.google.com`、`notebooklm.google.com` 等 AI/API 子域（如 `play.googleapis.com` 命中 `DIRECT`），而主域 `google.com`（搜索、Maps、Gmail、`mtalk.google.com`）与 `youtube.com` / `googlevideo.com` 仍落入 `FINAL -> ☁️ Cloudflare WARP`；
  2. **Cloudflare WARP 共享出口池被 Google「送中」**：大量中国大陆用户通过美西（`SJC`/`LAX`）WARP 出口访问 Google，其设备定位/语言遥测会导致 Google 内部 GeoIP 将部分 WARP 出口 IP 标为 `CN`；网络切换或 WireGuard 重连轮换出口 IP 时即表现为“偶尔被识别回国内”。
- **最后怎么解决的**
  - 在 [rules/derived/direct_protect.conf](../rules/derived/direct_protect.conf)（由 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 第 `4.5` 节以 O(1) `DOMAIN-SET` 引用，**严格位于第 3 节 YouTube QUIC 拦截及第 4 节去广告/防追踪之后、第 5 节 IP 规则之前**）补齐 Google 与 YouTube 核心域及静态/视频资源域（`.google.com`、`.g.co`、`.goo.gl`、`.google.dev`、`.gvt1.com`、`.youtube.com`、`.youtu.be`、`.googlevideo.com`、`.ytimg.com`、`.ggpht.com`）：
    - `adservice.google.*`、`googleads.*`、`googlesyndication.com`、`doubleclick.net` 等广告/追踪规则及 YouTube QUIC 降级与 `YouTube.Enhance.sgmodule` 仍 100% 优先命中；
    - 全部 Google / YouTube 业务统一走本机干净的美区住宅 IP，彻底消除 WARP「送中」与一半直连一半走 WARP 的分裂分流，同时补齐 [tools/test_jq_regression.py](../tools/test_jq_regression.py) 顺序与条目回归断言。

---

## 15. 开启 Cloudflare WARP 后 Amex 网站打不开（白屏 / 反复加载）

- **问题是什么**
  开启 **`🌐 隐私出口 = ☁️ Cloudflare WARP`** 后，访问 American Express 官网（`www.americanexpress.com`）页面卡死或打不开。
- **什么原因导致的**
  核查 Surge 请求日志发现典型**银行主站与静态资源 CDN 分裂分流**问题：
  1. 主站 `www.americanexpress.com` 已命中 [`direct_protect.conf`](../rules/derived/direct_protect.conf) 走 **`DIRECT`**（本机美区 IP 正常拉回 600 KB+ HTML）；
  2. 但 Amex 前端核心 JS/CSS 资源托管在独立静态域名 **`www.aexp-static.com`**（Akamai `e5281.x.akamaiedge.net`），该域未纳入 `direct_protect.conf`，导致全部落入 `FINAL -> ☁️ Cloudflare WARP`；
  3. Akamai WAF / Bot Manager 对 WARP 共享出口 IP（或与主站 IP 不一致的会话）连续返回约 7.9 KB 拦截页并触发 `TCP error: Connection reset`（8 秒内连续失败 30 次），前端脚本完全无法加载。
- **最后怎么解决的**
  - 在 [`rules/derived/direct_protect.conf`](../rules/derived/direct_protect.conf)（及 [`Surge-AdBlock-US.conf`](../Surge-AdBlock-US.conf) `[MITM]` 排除项）补齐 Amex 及常见美区金融机构的配套静态资源与网银域名：`.aexp-static.com`、`.aexp.com`、`.paypalobjects.com`、`.chasecdn.com`、`.bac-assets.com`、`.wellsfargomedia.com`、`.citibankonline.com`、`.discovercard.com`、`.ibkr.com`（仍严格位于第 4 节去广告/防追踪之后，银行埋点子域依然优先拦截），并在 [`tools/test_jq_regression.py`](../tools/test_jq_regression.py) 补充回归断言。

---

## 16. 开启 Cloudflare WARP 后中国银行 App 指纹登录界面加载不出来

- **问题是什么**
  开启 **`🌐 隐私出口 = ☁️ Cloudflare WARP`** 后，打开中国银行手机银行 App 时指纹登录界面持续转圈加载不出来。
- **什么原因导致的**
  核查 Surge 请求日志发现：
  1. 静态 CDN（`cdn1.ebsnew.boc.cn`、`cdn1.mbs.boc.cn`）经海外 CDN 节点能正常返回数据，但全部中国银行核心业务接口（`mbs.boc.cn`、`ebsnew.boc.cn`、`openapi.boc.cn`、`iisp.mbs.boc.cn`、`iisp-oidea.mbs.boc.cn`、`smsp.mbs.boc.cn`）未在直连保护列表内，全部落入 `FINAL -> ☁️ Cloudflare WARP`；
  2. 上述 7 个核心接口连向国内源站（`36.102.x.x`、`36.35.x.x`、`218.23.x.x`、`220.248.x.x`）时，发出 ~1.5 KB TLS 握手包后全部 **`inBytes = 0`** 无响应（国内银行源站风控丢弃 Cloudflare WARP 共享出口 IP，且叠加 WireGuard `mtu = 1280` 对大尺寸后量子 TLS ClientHello 的分片黑洞），导致登录接口一直挂起。
- **最后怎么解决的**
  - 在 [`rules/derived/direct_protect.conf`](../rules/derived/direct_protect.conf)（及 [`Surge-AdBlock-US.conf`](../Surge-AdBlock-US.conf) `[MITM]` 排除项）补齐中国银行及国内主流银行/支付域名：`.boc.cn`、`.bankofchina.com`、`.icbc.com.cn`、`.ccb.com`、`.abchina.com`、`.abchina.com.cn`、`.cmbchina.com`、`.bankcomm.com`、`.psbc.com`、`.alipay.com`、`.alipayobjects.com`、`.unionpay.com`、`.95516.com`（严格位于第 4 节去广告/防追踪之后，`as.boc.cn`、`ads.95516.com`、`dualstack-logs.amap.com` 等广告与埋点仍优先拦截），并在 [`tools/test_jq_regression.py`](../tools/test_jq_regression.py) 补充回归断言。





