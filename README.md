# Surge 强力去广告配置（美国直连版）

基于 [Surge 官方文档](https://manual.nssurge.com/) 与 [Rabbit-Spec/Surge](https://github.com/Rabbit-Spec/Surge) 配置规范编写，专为**美国纯直连环境**设计的 **iOS & macOS 双端通用**强力去广告方案。

- **适用版本**：推荐最新版 Surge 6（iOS `6.1+` / Mac `6.13+`；最低兼容 iOS `5.23.0+` / Mac `6.10.0+`）
- **适用场景**：身处美国、无需翻墙节点与国内分流规则，追求低延迟直连与深度去广告/防追踪体验的用户

---

## 文件说明

| 文件 / 目录 | 作用 | 适用平台 | 说明 |
| :--- | :--- | :--- | :--- |
| [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf) | 双端通用主配置 | iOS / macOS | 包含美区直连 DNS/DoH、IPv6 防漏拦、HTTPDNS 与 QUIC 防绕过、双端高性能主力去广告规则集（全部指向本仓库）、策略组一键开关及 MITM 敏感域名排除 |
| [Mac-Ultra-AdBlock.sgmodule](./Mac-Ultra-AdBlock.sgmodule) | 超强力去广告扩展模块 | 仅 macOS（`#!system=mac`） | 叠加本仓库托管的 Sukka `reject_extra`、`reject_phishing` 及 `blackmatrix7` 完整广告域名集（数十万条规则），通过限定仅在 Mac 生效，避免触发 iOS 内存上限（OOM） |
| [rules/](./rules) | 自托管去广告与防追踪规则集 | iOS / macOS | 包含 Sukka（8 份）、anti-AD（1 份）与 blackmatrix7（3 份）共 12 份上游规则集的本仓库镜像 |
| [modules/](./modules) | 自托管扩展模块 | iOS / macOS | 按用途分为 [modules/app/](./modules/app)（15 个原生 App 模块：YouTube、B 站去广告与界面增强、DualSubs 通用/Netflix/Spotify 双语、Apple News 双语、1688、知乎、Reddit、番茄小说、百度网盘、微博、小红书、抖音）、[modules/web/](./modules/web)（4 个 Web 专用模块：X / Twitter 去广告与净化、URL 追踪净化与外链直达、知乎 PWA 全屏视口修复、BiliBili 桌面网页版手机适配）、[modules/debug/](./modules/debug)（手机端调试模块：App 调试沙盒模板、PWA 网页一键导出 HTML、Surge 6 MCP Server 按需开关）及根目录全局通用模块（`PrivacyMonitor.sgmodule`、`PrivacyDashboard.sgmodule`、`sukka_mitm_hostnames.sgmodule`，内部脚本与图标路径全部指向本仓库） |
| [scripts/](./scripts) | 自托管增强与去广告脚本 | iOS / macOS | 托管 YouTube、BiliUniverse（ADBlock / Enhanced / 网页手机适配）、DualSubs（Universal / Netflix / Spotify）、Apple News 双语、1688、知乎、Reddit、微博、小红书、抖音、X (Twitter)、URL 追踪净化、本地隐私审计面板（`privacy_dashboard.js`）、只读 JSON 调试定位器（`ad_locator.js`）与 PWA 网页 HTML 导出器（`pwa_html_exporter.js`）等模块的 JS 脚本 |
| [assets/icons/](./assets/icons) | 自托管模块图标 | iOS / macOS | 托管 16 个应用/网页模块的图标资源（PNG/JPEG 魔数与大小校验） |
| [docs/](./docs) | 调试、隐私与排障文档 | iOS / macOS | 包含 [Surge 6 × Antigravity × iPhone Duo MCP 指南](./docs/SURGE-MCP-ANTIGRAVITY-GUIDE.md)、[iOS App 调试指南](./docs/IOS-APP-DEBUG-GUIDE.md)、[Cloudflare WARP 增强版 Private Relay 指南](./docs/CLOUDFLARE-WARP-GUIDE.md) 与 [问题排查与解决实录](./docs/TROUBLESHOOTING-LOG.md) |
| [tools/](./tools) | 本地校验、同步与后门审计工具 | 本地执行 | 包含一键本地校验脚本 `local_check.sh`、本地安全同步脚本 `local_sync.sh`、资源清单 `manifest.json`、安全暂存同步与 Surge 6 消毒脚本 `sync_resources.py`、多层次后门审计工具 `security_audit.py` / `js_ast_audit.mjs`、Cloudflare WARP 本地模块生成器 `gen_warp_module.py`、Antigravity MCP 一键配置脚本 `setup_antigravity_mcp.py`、BiliBili gRPC 脚本 protobuf 懒初始化补丁 `patch_protobuf_lazy.py`（`--check` 已纳入本地校验），以及覆盖全部模块与脚本的冒烟测试、回归测试与 ReDoS/性能基准测试 |
| [.agents/skills/](./.agents/skills) | Antigravity 仓库级工作流技能 | Antigravity | 包含双模调试技能 [surge-mcp-debug](./.agents/skills/surge-mcp-debug/SKILL.md)（支持原生 Surge 6 MCP 闭环与纯 iPhone Duo 零电脑快捷指令闭环） |

**直接导入链接（全部由本仓库自托管，GitHub Raw）**：

- 主配置：`https://raw.githubusercontent.com/Hawk-Song/surge/main/Surge-AdBlock-US.conf`
- Mac 扩展模块：`https://raw.githubusercontent.com/Hawk-Song/surge/main/Mac-Ultra-AdBlock.sgmodule`
- 全局隐私监控与配套模块（`modules/`）：
  - 国产 App 隐私监控与定位/风控审计（纯原生 `[Rule]`，0 JS / 0 MITM）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/PrivacyMonitor.sgmodule`
  - 国产 App 隐私审计面板（纯本地 Surge 6 `[Panel]`，0 外部网络请求 / 0 MITM）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/PrivacyDashboard.sgmodule`
  - Sukka URL 正则配套 MITM 模块：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/sukka_mitm_hostnames.sgmodule`
- App 模块（`modules/app/`）：
  - YouTube / YouTube Music 纯本地增强模块（本地 UMP 解密 + 中插拦截 + 4x 倍速 / Jump Ahead / Auto-HD，仅 iOS）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/YouTube.Enhance.sgmodule`
  - BiliBili 去广告模块（Biliverse ADBlock v0.7.5 自托管安全清洗版，含开屏/推荐/Story/番剧/直播/动态/评论/漫画去广告与追踪清理）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/BiliBili.ADBlock.sgmodule`
  - BiliBili 界面增强模块（Biliverse Enhanced v0.6.4 自托管纯本地版，自定义顶栏/底栏/标签页/分区/我的页，可与 ADBlock 共存）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/BiliBili.Enhanced.sgmodule`
  - DualSubs 通用流媒体双语字幕模块（Disney+ / Prime Video / Max / Hulu / Paramount+ / Peacock / TED / BBC / MUBI 等 20 平台，排除 Apple 域与宽泛 S3）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/DualSubs.Universal.sgmodule`
  - DualSubs Netflix 双语字幕模块：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/DualSubs.Netflix.sgmodule`
  - DualSubs Spotify 双语歌词模块（仅直连官方翻译与网易云/QQ 音乐官方接口，已移除第三方镜像）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/DualSubs.Spotify.sgmodule`
  - Apple News 中英双语 + 去广告模块：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/AppleNewsBilingual.sgmodule`
  - 阿里巴巴（1688）去广告模块：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/1688.sgmodule`
  - 知乎去广告与面板净化模块：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/Zhihu.sgmodule`
  - Reddit 去广告与增强模块（本地合并版）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/Reddit.sgmodule`
  - 番茄小说去广告模块（纯规则，无 JS / MITM）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/FanqieNovel.sgmodule`
  - 百度网盘去广告增强模块（纯 Surge 6 原生规则 + JQ + Map Local，无 JS）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/BaiduNetdisk.sgmodule`
  - 微博去广告与净化模块：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/Weibo.sgmodule`
  - 小红书去广告与去水印模块：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/Xiaohongshu.sgmodule`
  - 抖音去广告、净化与去水印模块：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/Douyin.sgmodule`
- Web 模块（`modules/web/`）：
  - X (Twitter) 去广告与净化模块（网页版 / PWA 深度净化 + 全端广告域名拦截，安全兼容原生 App）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/web/X.sgmodule`
  - URL 追踪净化与外链直达模块（纯本地剥离追踪参数 + 跳过 19 个中外社区外链中转拦截页，0 外部网络请求）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/web/URLCleaner.sgmodule`
  - 知乎 PWA 全屏视口修复模块（纯 Surge 6 `[Body Rewrite]` 为桌面版知乎 HTML 补充 `viewport-fit=cover`，消除 iOS PWA 右侧安全区留白，0 JS）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/web/ZhihuPWA.sgmodule`
  - BiliBili 桌面网页版手机适配模块（PWA / 移动端响应式布局 + 全宽 16:9 播放器重排 + 同页跳转，0 外部网络请求）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/web/BiliBiliWebMobile.sgmodule`
- 调试模块（`modules/debug/`，按需开启）：
  - Surge 6 MCP Server 按需开关（参数化零密码泄露，兼容托管主配置，供本机或同局域网 Antigravity 连接 `/v1/mcp`）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/debug/SurgeMCPServer.sgmodule`
  - PWA 网页一键导出 HTML（不切 Safari，PWA 内部直呼系统分享面板导出含完整样式/CSS-in-JS 的单文件 HTML 与视口诊断，0 外部网络请求）：`https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/debug/PWAHtmlExporter.sgmodule`

---

## 核心设计亮点

### 1. 零翻墙冗余，纯美区直连调优（含可选 WARP 隐私出口）

- 移除机场分流与国内 GeoIP 冗余，未命中拦截的流量默认走 `FINAL,🌐 隐私出口,dns-failed`（默认 `DIRECT` 纯直连，启用本机私有 Cloudflare WARP 模块后可一键切为加密隐私出口，美区主流银行/支付/券商/政务自动保持直连）。
- **美区低延迟 DNS**：默认使用 `dns-server = system, 1.1.1.1, 8.8.8.8, 9.9.9.9` 搭配 Cloudflare / Google DoH，确保 Surge 内的白名单与策略组一键开关完全可控（配置第 49 行同时预留了已注释的 **AdGuard DNS DoQ/DoH** 双重拦截选项，按需开启）。
- **原生 IPv6 防漏拦**：开启 `ipv6 = true` 与 `ipv6-vif = auto`。美国主流运营商（T-Mobile、AT&T、Verizon、Xfinity 等）广泛启用原生 IPv6，开启后可防止广告请求走 IPv6 绕过 Surge VIF。

### 2. 多层强力去广告、全量自托管与自动后门审计

- **全部外部资源自托管于本仓库**（兼顾稳定性、可用性与供应链安全）：
  - **Sukka Ruleset**（`rules/sukka/`）：`domainset/reject.conf`、`non_ip/reject.conf`、`reject-no-drop.conf`、`reject-drop.conf`、`ip/reject.conf`，以及 Mac 扩展使用的 `reject_extra.conf`、`reject_phishing.conf`、`reject-url-regex.conf`（上游聚合 HaGeZi / OISD / AdGuard DNS / EasyList 等欧美与中文顶级规则）。
  - **anti-AD Surge 低内存版**（`rules/anti-ad/surge2.txt`）：覆盖中文 App 开屏/信息流与常见国际广告。
  - **blackmatrix7**（`rules/blackmatrix7/`）：隐私追踪域名集（`Privacy_Domain.list`）、反劫持规则（`Hijacking.list`）及 Mac 扩展完整广告域名集（`Advertising_Domain.list`）。
  - **扩展模块与脚本**（`modules/` & `scripts/`）：自托管 `modules/app/` 下的 15 个原生 App 模块、`modules/web/` 下的 4 个 Web 专用模块（X 网页版、URL 追踪净化与外链直达、知乎 PWA 全屏视口修复、BiliBili 桌面网页版手机适配）、通用 `modules/sukka_mitm_hostnames.sgmodule` 及全部配套脚本。
  - 所有域名 / Non-IP / URL 正则拦截规则均启用 `extended-matching`，同时匹配 TLS SNI 与 HTTP Host，防止直连 IP 绕过；高频重试风暴规则集（`reject-drop.conf`）与 HTTPDNS 域名/IP 规则启用 `pre-matching`，在 DNS / TCP SYN 阶段即零开销拦截，其余广告规则与 SDK 补充保留在策略组以便随时一键放行。
- **全面防绕过**：
  - 启用 `hijack-dns = *:53` 强制劫持 App 硬编码的明文 DNS；
  - 封锁常见私有 HTTPDNS 域名、关键词、User-Agent、裸 IP 接口与直连 IP；
  - `[MITM]` 显式启用 `auto-quic-block = true`，同时精准屏蔽广告重灾区 App（YouTube、Reddit、Instagram、TikTok、B站、微博、知乎、小红书）的 **QUIC（UDP/443）**，默认采用 `REJECT-NO-DROP` 毫秒级回退至 HTTPS/TCP，既不卡顿又能保证 MITM 去广告稳定生效，同时不误伤 FaceTime / Zoom / Discord。
- **iOS 内存防崩溃 + Mac 火力全开**：利用 Surge「模块开关不跨设备同步」的特性与 `#!system=mac` 标记，iOS 与 Mac 共享同一份主配置，仅在内存充裕的 **Mac** 端启用 [Mac-Ultra-AdBlock.sgmodule](./Mac-Ultra-AdBlock.sgmodule)，彻底避免 iOS Network Extension 因内存超限被系统杀后台（OOM）。

### 3. 可视化一键开关与防误杀保护

内置 7 个策略组（全部默认纯直连/本地拦截，同时预置可选的 Cloudflare WARP 加密隐私出口），遇到返利链接、推广商品、网站异常或家庭 Wi-Fi 运营商拦截时可在 Surge 界面一键切换：

| 策略组 | 默认策略 | 可选策略 | 用途 |
| :--- | :--- | :--- | :--- |
| `🌐 隐私出口` | `DIRECT` | `☁️ Cloudflare WARP` | 可选“支持去广告的增强版 Private Relay”（配置指南见 [docs/CLOUDFLARE-WARP-GUIDE.md](./docs/CLOUDFLARE-WARP-GUIDE.md)）：启用本机私有 WARP 模块后一键切为加密出站，既保留全部去广告/MITM，又对家庭宽带隐藏 SNI 与真实 IP |
| `🛡️ 广告拦截` | `REJECT` | `REJECT-TINYGIF`, `REJECT-DROP`, `DIRECT` | 核心广告规则拦截 |
| `🔥 强力拦截` | `REJECT` | `REJECT-DROP`, `DIRECT` | anti-AD 及 Mac 扩展大规则集（少量误杀时可单独关闭） |
| `🔒 隐私防追踪` | `REJECT-DROP` | `REJECT`, `DIRECT` | 隐私追踪、遥测、反劫持、HTTPDNS 与钓鱼防护（静默丢弃省电防重试风暴） |
| `🚫 屏蔽QUIC` | `REJECT-NO-DROP` | `DIRECT` | 屏蔽指定广告重灾区 App 的 UDP/443 QUIC |
| `👁️ 隐私监控` | `DIRECT` | `REJECT-DROP` | 可选配合 `PrivacyMonitor.sgmodule` 使用，一键在仅监控放行与静默拦截之间切换 |
| `🔓 绕过WiFi拦截` | `CELLULAR`（iOS）<br>`DIRECT`（Mac/tvOS） | `CELLULAR`（iOS）, `☁️ Cloudflare WARP`, `DIRECT` | 绕过家庭 Wi-Fi / 运营商明文 SNI 拦截（如 Xfinity CyberSecure 误杀）：iOS 默认优先走 5G 蜂窝，启用 WARP 后也可切为 `☁️ Cloudflare WARP` 留在 Wi-Fi 下绕过 |

此外，`[MITM]` 顶部已内置 `-` 排除规则，且 `[Rule]` 第 `4.5` 节默认保持美区主流银行、支付、券商与政务（PayPal、Venmo、Zelle、Stripe、Chase、Bank of America、Wells Fargo、Citi、Amex、Capital One、Discover、US Bank、Schwab、Fidelity、Vanguard、Robinhood、Interactive Brokers、Coinbase、IRS、SSA、USPS 等）直连，既防止第三方 MITM 模块触发 SSL Pinning 报错，也避免开启 WARP 时触发银行反 VPN 风控。

---

## 安装与使用步骤

### 1. 同步与导入（iOS & macOS）

- **方式一：直接从 URL 导入托管配置（推荐，支持每日自动更新与一键更新）**
  [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf) 首行已启用 `#!MANAGED-CONFIG`（`interval=86400 strict=false`），在 Surge 中选择 **「从 URL 下载配置」** 并粘贴上方 GitHub Raw 链接即可自动托管：后续每 24 小时自动同步最新规则，也可在配置列表中随时一键拉取；若临时断网导致更新失败仍会继续使用本地缓存（`strict=false`）。
  - **Surge iOS 6 `Managed Profile Scope`（托管同步范围）正确勾法（重要，避免以后更新丢证书或丢策略）**：
    - 当 Surge 弹出 **`Managed Profile Scope`** 选择要同步的分段时，**勾选除 `MITM` 之外的全部 7 项**（`General`、`Proxy`、`Proxy Group`、`Rule`、`Host`、`URL Rewrite`、`WireGuard cloudflare-warp`），**唯一不要勾选 `MITM`**，然后点确认保存：
      - 勾选的 7 项会随 GitHub 自动同步最新规则与优化；
      - 未勾选的 `MITM` 保留在本机，用于持久化保存你的 HTTPS 解密开关与 CA 根证书，更新配置时**绝不会被覆盖**；
      - **不要点底部的 `Fully Managed Mode`**（全托管模式只读，无法开启 MITM 与保存 CA 证书）。
  - **日常更新与防误操作红线**：
    - **正确更新方式**：打开 **Profiles → Update Linked Profiles Now（更新关联配置）** 同步主配置，再到 **Modules（模块）** 刷新外部模块。
    - **切勿删除底层托管文件 `Surge-AdBlock-US.conf`**：关联配置通过 `#!include` 引用它，误删会导致配置报红 `Failed to load detached section from: Surge-AdBlock-US.conf`（若误删，只需重新从上方 URL 下载同名 `Surge-AdBlock-US` 即可恢复）。
    - **切勿在删除旧配置前丢失 MITM 证书**：Surge iOS 界面**没有**“直接选择系统已有证书”的按钮，证书私钥（`ca-p12` / `ca-passphrase`）保存在配置文件的 `[MITM]` 段内。如需重建关联配置，**先点旧配置 → `Text Mode` 复制 `[MITM]` 段里的 `ca-p12` 与 `ca-passphrase` 贴到新配置保存后再删旧配置**，可免去重装系统描述文件；若旧配置已删，则按下方第 2 节重新生成并信任新 CA 证书（顺手在系统设置删掉旧描述文件）。
  - **自定义白名单**：托管配置与「从 URL 安装」的模块均为只读；如遇个别域名需长期放行或私人域名绕过，建议在本地新建私有 `.sgmodule`（模块 `[Rule]` 优先级高于主配置，不受托管更新覆盖，且不会暴露到公开仓库）。
- **方式二：通过 iCloud Drive 同步（适合需要直接编辑主配置文本的场景）**
  将 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf)（移除首行 `#!MANAGED-CONFIG` 即可转为普通本地配置）和 [Mac-Ultra-AdBlock.sgmodule](./Mac-Ultra-AdBlock.sgmodule) 放入 **iCloud Drive → Surge** 文件夹，即可在 iOS 与 macOS 之间同步并直接编辑文件。

导入后按设备完成以下设置：

- **Surge Mac**：
  1. 选中 `Surge-AdBlock-US` 配置，确认出站模式（Outbound Mode）为 **「规则判定 (Rule-Based)」**（切勿选择「直接连接 (Direct Outbound)」，否则会跳过全部去广告规则）；
  2. 同时开启 **「设置为系统代理 (Set as System Proxy)」** 与 **「增强模式 (Enhanced Mode)」**（增强模式负责接管所有不走系统代理的 App 流量）；
  3. 在 **模块 (Module)** 中勾选开启 `Mac 超强力去广告扩展`。
- **Surge iOS**：
  1. 选中 `Surge-AdBlock-US`，确认出站模式为 **「规则判定 (Rule-Based)」** 并启动即可；
  2. **不需要**开启 `Mac 超强力去广告扩展`（该模块已通过 `#!system=mac` 限制仅在 macOS 生效）。

> **重要提示（防止浏览器绕过 Surge）**：
> - **Safari（iCloud 专用代理）**：如果开启了 Apple **「iCloud 专用代理 (Private Relay)」**，Safari 流量在开启 Surge 时会被系统 VPN 接管（两者互斥）；如需在保留 Surge 全机去广告的同时获得“隐藏真实 IP + 防家庭宽带审查 SNI”的增强版 Private Relay 体验，请按 [docs/CLOUDFLARE-WARP-GUIDE.md](./docs/CLOUDFLARE-WARP-GUIDE.md) 启用可选的 **`☁️ Cloudflare WARP`** 隐私出口；也可按需取消 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L172-L173) 第 172–173 行（`mask.icloud.com`、`mask-h2.icloud.com`）的注释。
> - **Chrome / Edge / Firefox（内置安全 DNS / DoH）**：如果浏览器开启了自带 DoH，域名会绕过 Surge DNS 直接解析为真实 IP，再走 **HTTP/3 (UDP/443)** 时无法被 `extended-matching`（仅嗅探 TCP 80/443）拦截。由于 Surge 已在全局启用加密 DNS，建议关闭浏览器内置安全 DNS，或按需取消 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L194-L197) 第 197 行 `UDP/443` 屏蔽规则的注释。

### 2. 进阶极限去广告：开启 MITM + 按需安装 App 专用模块

纯域名/IP 规则无法拦截与正常内容**同域名**的 App 内置第一方广告（例如 YouTube 贴片广告、B站 / 微博 / 知乎信息流广告），可通过以下两步补齐：

1. **开启 HTTPS 解密（MITM）**
   - 在 iOS 和 Mac 的 Surge 中各自进入 **MITM → 配置根证书 → 生成新的 CA 证书 → 安装证书**：
     - **iOS**：先前往系统「设置 → 已下载描述文件」（或「设置 → 通用 → VPN 与设备管理」）完成描述文件安装，再进入「设置 → 通用 → 关于本机 → 证书信任设置」将该根证书手动开启完全信任；
     - **macOS**：在「钥匙串访问」中将该证书设置为「始终信任」。
   - 返回 Surge，将 **MitM（HTTPS 解密）**、**重写 (Rewrite)** 与 **脚本 (Scripting)** 三个总开关全部开启。
2. **按需安装本仓库自托管的 `.sgmodule` 模块**（在 Surge「模块 → 从 URL 安装」中粘贴）：
   - **YouTube / YouTube Music 去广告与增强（仅 iOS；基于 `gholts/surge` 纯本地 UMP 解密 + 2026 `player/ad_break` 中插与 `youtubei-att` 覆盖，支持画中画、后台播放、最高 4 倍速、Jump Ahead、On-the-go、Auto-HD 与 AI/商店/游戏屏蔽，0 外部网络请求）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/YouTube.Enhance.sgmodule
     ```
   - **BiliBili 去广告与界面增强（Biliverse ADBlock v0.7.5 + Enhanced v0.6.4 + 合并 `nekosayax/bilibiliEx` 特性自托管安全清洗版；支持开屏/推荐纯视频流/Story/搜索发现与相关搜索/番剧/直播轮播与最高画质/动态/评论/漫画去广告、新版/旧版后台播放解除、PCDN/MCDN 正常 CDN 与预载流优化（默认海外阿里云 `mirroraliov` 节点，亦可选 `mirrorcosov`/`mirrorhwov` 等）、P2P 端口阻断、空降助手、顶栏/底栏/分区/我的页自定义、我的页去大会员横幅与付费个性装扮解锁；两模块接口零重叠可安全共存，默认以 Surge 原生模块参数生效）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/BiliBili.ADBlock.sgmodule
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/BiliBili.Enhanced.sgmodule
     ```
   - **DualSubs 流媒体双语字幕与 Spotify 双语歌词（Universal v1.8.4 + Netflix v0.6.1 + Spotify v1.10.1 自托管安全清洗版；覆盖 Disney+ / Prime Video / Max / Hulu / Paramount+ / Peacock / TED / BBC / MUBI / Netflix / Spotify，默认直连 Google 官方免费翻译接口，Spotify 外部歌词仅直连网易云/QQ 音乐官方接口并已移除未审计的第三方 NodeJS 社区镜像；刻意未收录 `DualSubs.YouTube` 以免与 `YouTube.Enhance.sgmodule` 响应脚本冲突，同时 `DualSubs.Universal` 刻意排除了 Apple 域 `*.apple.com`/`*.itunes.apple.com`、宽泛 `s3.amazonaws.com` 与广告域 `pubads.g.doubleclick.net`）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/DualSubs.Universal.sgmodule
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/DualSubs.Netflix.sgmodule
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/DualSubs.Spotify.sgmodule
     ```
   - **Apple News 中英双语阅读 + 去广告（Hey News，内置 JS 自托管，翻译仅直连微软 Edge / Google 官方接口）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/AppleNewsBilingual.sgmodule
     ```
   - **阿里巴巴（1688）去广告（纯本地过滤，脚本与图标均已自托管）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/1688.sgmodule
     ```
   - **知乎去广告 + 60 项细分开关面板（纯本地过滤，脚本与图标均已自托管）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/Zhihu.sgmodule
     ```
   - **Reddit 去广告与增强（本地维护合并版：覆盖 `gql` / `gql-fed` / `cf.gql-fed`，融合 2026 新版 SDUI 广告、评论区 `PdpCommentsAds` 与分页游标修复，支持可选 NSFW / Games / 推荐过滤与原生自动翻译开关，0 外部网络请求）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/Reddit.sgmodule
     ```
   - **番茄小说去广告（纯 `[Rule]` 规则拦截，无 JS / 无需 MITM）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/FanqieNovel.sgmodule
     ```
   - **百度网盘去广告增强版（本地维护合并版：融合多源 2026 规则，移除开屏/回后台等待、首页信息流与卡片推广、金刚区小说短剧及游戏/福利推广，纯 Surge 6 原生 `[Rule]` + `[URL Rewrite]` + `[Body Rewrite]` JQ + `[Map Local]`，无 JS）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/BaiduNetdisk.sgmodule
     ```
   - **微博去广告与净化（来源 `fmz200/wool_scripts` 开源上游，脚本已自动清洗 `eval` 与冗余 `Env()`）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/Weibo.sgmodule
     ```
   - **小红书 / RedNote 去广告与去水印增强版（本地维护合并版：融合多源 2026 规则，修复 9.55+ 评论区实况/视频去水印与画质增强，支持可选开关，0 外部网络请求）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/Xiaohongshu.sgmodule
     ```
   - **抖音去广告、净化与去水印增强版（本地维护合并版：融合多源 2026 实测规则，严守 SSL Pinning 安全边界，支持 Protobuf + JSON 双格式推荐流去广告、左下角挂件移除、侧边栏/底栏皮肤净化及分享页无水印原画直存，支持 7 项可选开关，0 外部网络请求）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/app/Douyin.sgmodule
     ```
   - **X (Twitter) 去广告与净化增强版（Web / PWA 专用，本地维护合并版：移除信息流/评论区/搜索/趋势推广、多卡片广告轮播、视频前贴片与 Premium/Grok 卡片，拦截 2026 遥测上报，支持推荐关注与敏感媒体可选开关，0 外部网络请求；因原生 X iOS App 对 `api.x.com` 启用 SSL Pinning，模块刻意不解密 `api.x.com` 以免断网，iOS 建议通过 Safari 打开 `https://x.com` 并「添加到主屏幕」作为 PWA 使用，macOS 浏览器直接生效）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/web/X.sgmodule
     ```
   - **URL 追踪净化与外链直达（Web 隐私专用，纯本地 0 外部网络请求、0 存储读写：自动跳过知乎/掘金/CSDN/简书/豆瓣/少数派/开源中国/语雀/Gitee/微博/QQ/腾讯文档/微信提示页/YouTube/Reddit/Steam/Facebook/Instagram 等 19 个外链中转确认页，并在 B 站/YouTube/X/知乎/小红书/Amazon/Reddit/Instagram/TikTok/Spotify/Medium/Substack 等网页导航时自动剥离高置信度追踪参数，完整保留功能与返利/令牌参数）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/web/URLCleaner.sgmodule
     ```
   - **知乎 PWA 全屏视口修复（Web / PWA 专用，纯 Surge 6 `[Body Rewrite]`，0 JS / 0 外部网络请求：为桌面版知乎 `www.zhihu.com` / `zhuanlan.zhihu.com` SSR HTML 自动补充 `viewport-fit=cover`，消除 iOS 主屏幕 PWA 右侧安全区大片留白与操作栏按钮裁切；排除 API 与静态资源，幂等不重复注入，可与知乎去广告模块安全共存）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/web/ZhihuPWA.sgmodule
     ```
   - **BiliBili 桌面网页版手机适配（Web / PWA 专用，纯本地 0 外部网络请求 / 0 存储读写：为 B 站桌面网页 `www.bilibili.com` / `search` / `space` / `t` 自动补充 `viewport-fit=cover` 与窄屏响应式 CSS，首页与搜索页自动排布为双列卡片流并精简顶栏，视频播放页以纯 CSS 零 DOM 改写重排为「全宽 16:9 播放器 → 标题 → UP 主 → 三连栏 → 简介标签 → 选集 → 评论区 → 相关推荐」并保留原生全屏，PWA 模式下同站新标签视频自动当前页内跳转；宽屏桌面 `> 960px` 零影响，与 B 站 App 去广告/界面增强模块零冲突）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/web/BiliBiliWebMobile.sgmodule
     ```
   - **Surge 6 MCP Server 按需开关（调试工具，按需开启；兼容托管主配置每日更新、仓库零密钥：通过 `[General]` 参数表一键开启 Surge 6 原生 `/v1/mcp` Streamable HTTP Server，默认仅监听 `127.0.0.1:6171`，跨设备连同局域网 Mac/电脑 Antigravity 时将 `listen_ip` 改为 `0.0.0.0`；配套一键脚本 [tools/setup_antigravity_mcp.py](./tools/setup_antigravity_mcp.py)、双模 Skill [.agents/skills/surge-mcp-debug/SKILL.md](./.agents/skills/surge-mcp-debug/SKILL.md) 及含纯 iPhone Duo 零电脑工作流的完整指南 [docs/SURGE-MCP-ANTIGRAVITY-GUIDE.md](./docs/SURGE-MCP-ANTIGRAVITY-GUIDE.md)）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/debug/SurgeMCPServer.sgmodule
     ```
   - **PWA 网页一键导出 HTML（调试工具，按需开启；纯本地 0 外部网络请求 / 0 存储读写：采用 `[Body Rewrite]` 注入同源加载标签 + `http-request` 本地直返 JS 的零冲突架构，绝不抢占目标网站的 `http-response` 脚本位，可与任意第三方网页适配/去广告模块安全共存；在 iOS 主屏幕 PWA 内部右下角提供 Shadow DOM 悬浮按钮，直呼系统分享面板导出含完整 CSS-in-JS 与样式表的单文件 HTML、含图 HTML 或视口/安全区诊断 JSON；默认 `pwaOnly=true` 普通 Safari 零打扰，开箱支持知乎、X 与 B 站 PWA）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/debug/PWAHtmlExporter.sgmodule
     ```
   - **国产 App 隐私监控与定位风控审计（纯原生 `[Rule]`，0 JS / 0 MITM / 不触发 SSL Pinning：分类监控并按需拦截高德/百度/腾讯定位 SDK、数美/同盾/顶象/极光/个推/MobTech/易盾/字节风控设备指纹 SDK 与友盟/神策/TalkingData/埋点 SDK；默认定位与埋点静默丢弃、风控仅监控并弹通知，模块参数可一键切换 `DIRECT` / `REJECT-DROP` / `👁️ 隐私监控`）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/PrivacyMonitor.sgmodule
     ```
   - **国产 App 隐私审计面板（纯本地 Surge 6 `[Panel]`，0 外部网络请求 / 0 存储读写 / 0 MITM：仅通过只读本地 `$httpAPI("GET", "/v1/requests/recent")` 扫描最近请求，实时展示拦截 Top 域名与漏网走 `DIRECT` 的定位/风控/埋点/疑似追踪域名）**：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/PrivacyDashboard.sgmodule
     ```
   - **Sukka URL 正则深度去广告配套 MITM 域名**（仅在取消 [Mac-Ultra-AdBlock.sgmodule](./Mac-Ultra-AdBlock.sgmodule#L21) 第 21 行 `reject-url-regex.conf` 注释时搭配安装）：
     ```text
     https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/sukka_mitm_hostnames.sgmodule
     ```
   - **更多中文 App 净化模块（贴吧等）**：可前往 [Rabbit-Spec/Surge Module/Spec](https://github.com/Rabbit-Spec/Surge/tree/Master/Module/Spec) 按需挑选导入。

### 3. 浏览器网页视觉净化补充（推荐）

Surge 负责在网络层拦截广告请求（主配置已设 `show-error-page-for-reject = false` 避免网页出现破图或错误页）。如果希望进一步隐藏网页上残留的空白广告占位框，建议在 iOS / macOS Safari 中搭配一个轻量级内容拦截扩展（如 **uBlock Origin Lite** 或 **AdGuard for Safari**）负责 CSS 元素隐藏，即可获得近乎零广告的浏览体验。

---

## 本地校验、安全同步与后门审计（本地优先，无 GitHub Actions）

本仓库遵循**本地优先原则**：所有测试、性能基准、安全审计、上游同步与多源巡检均直接在本地完成，**不使用 GitHub Actions**：

1. **本地全量校验**（[tools/local_check.sh](./tools/local_check.sh)）：每次提交与推送前在本地一键执行全部 Python/Node.js 冒烟测试、回归测试、ReDoS/性能基准与后门安全审计。
2. **本地安全同步**（[tools/local_sync.sh](./tools/local_sync.sh) + [tools/sync_resources.py](./tools/sync_resources.py)）：在本地按需（或配合本机 `cron` / `launchd`）拉取已登记的规则集、图标及上游同步模块，经多层后门审计通过后再写入仓库并复检（本地维护的 `YouTube.Enhance`、`BiliBili.ADBlock`、`BiliBili.Enhanced`、`BiliBiliWebMobile`、`DualSubs.*`、`Xiaohongshu`、`Douyin`、`Reddit`、`BaiduNetdisk`、`X`、`URLCleaner`、`ZhihuPWA` 与 `PWAHtmlExporter` 不会被覆盖，但每次仍接受完整安全审计）。
3. **本地多源巡检与新方案发现**（[tools/discover_module_updates.py](./tools/discover_module_updates.py) + [tools/watch_sources.json](./tools/watch_sources.json)）：覆盖全部 **19 个 App/Web 模块**（涵盖所有本地维护与上游同步模块），在本地按需对比多源社区参考仓库最新提交、执行 GitHub 全网新仓库发现、提取新增规则/接口差异并调用 `js_ast_audit.mjs` 完成静态安全预审（严格只读、绝不执行第三方代码，按需输出本地 Markdown/JSON 报告供人工审查）。

### 多层后门检测（Fail-Closed 强拦截机制）

每次同步都会先将全部上游资源下载到**临时暂存目录**，改写模块内脚本与图标引用路径，并在写入仓库前由 [tools/security_audit.py](./tools/security_audit.py) 与 [tools/js_ast_audit.mjs](./tools/js_ast_audit.mjs) 执行严格安全审计：

1. **通用完整性与特洛伊源码检测**：拦截空文件、二进制 NUL 字节、非法 UTF-8、HTML/Cloudflare 错误页伪装，以及双向控制字符 / 零宽字符（Trojan Source）；对自托管图标执行 PNG/JPEG 魔数与体积校验。
2. **规则集（`DOMAIN-SET` / `RULE-SET`）语法与防投毒检测**：
   - 逐行校验 Surge 语法，严禁出现 `[MITM]` / `[Script]` / `[Host]` 等配置段注入、嵌套远程 `RULE-SET` / `DOMAIN-SET`、私自追加策略（如 `DIRECT` / `PROXY`）；
   - 保护核心关键域名与主顶级域（Apple/iCloud、GitHub、美区主流银行与券商、`.com`/`.gov` 等）不被恶意注入；
   - 拦截规则数异常暴跌（默认阈值 35%–50%）或低于下限。
3. **模块（`.sgmodule`）权限收紧校验**：
   - 严格限定允许的配置段、`[MITM] hostname` 白名单与 `%APPEND%` 要求，禁止宽泛通配符（`*`、`*.com` 等）与银行/登录/Apple/GitHub 等敏感域名；
   - 校验 `[Rule]` 仅使用 `REJECT*` 策略、`[URL Rewrite]` 严禁 `302`/`307` 外链劫持重定向、`[Header Rewrite]` 严禁篡改 `Cookie`/`Authorization`/`Host` 等敏感请求头、`[Body Rewrite]` 默认仅限 `http-response-jq`（仅对经清单显式白名单登记的纯本地模块允许 `http-response` 及精确逐字白名单同源本地标签）且严禁任何外部 URL 或未登记 `<script>`、`[Map Local]` 仅限本地 `text`/`tiny-gif`（或经清单显式逐字节白名单登记的 5 字节空 gRPC 帧 `AAAAAAA=`）且严禁外部文件/URL；
   - 锁定 `#!icon` 与 `script-path` 必须指向本仓库自托管路径，`pattern` 必须限定在对应业务域名内。
4. **JavaScript 深度词法与静态后门扫描（不执行代码）**：
   - 同步暂存阶段对微博脚本自动剥离未使用的旧版 Chavy `Env()` 冗余模板（替换为 12 行纯本地存储垫片）并将 `eval(method)` 替换为静态白名单函数映射表，保持最高安全标准不降级；
   - 使用 Node.js `vm.Script` 校验语法并完整词法分词，对字符串/模板字面量解码 `\xNN` / `\uNNNN` 转义与可疑 Base64 载荷；
   - 严禁 `eval`、`new Function`、`.constructor(...)` / `["constructor"]` 沙箱逃逸、`importScripts`、`require`、`XMLHttpRequest`、`WebSocket`、`atob`、全局 `unescape`、`_0x...` 混淆器特征及拆分协议字符串拼接；
   - 严禁出现 `Cookie` / `Authorization` / `SAPISID` / `token` / `password` 等敏感凭据访问，以及非只读 `$httpAPI("POST"/...)` 配置篡改调用；
   - 严禁任何第三方 Cloudflare Worker（`workers.dev`）及其他 Serverless 外链转发、裸 IPv4、未登记外链请求或 `$done({url:...})` 请求重定向。

> **安全策略说明（Fail-Closed）**：只要任意一个文件触发安全告警，本地同步脚本将**立即中止**（以非零退出码 `2` 返回，绝不覆写仓库文件或提交到 `main`），并在终端与可选报告文件中输出完整审计详情。
>
> **零不明运行时依赖保证**：
> - [modules/app/YouTube.Enhance.sgmodule](./modules/app/YouTube.Enhance.sgmodule) 由本仓库本地维护（同步任务不会覆盖），配套 4 支核心脚本（[scripts/youtube/key.js](./scripts/youtube/key.js)、[request.js](./scripts/youtube/request.js)、[response.js](./scripts/youtube/response.js)、[ump.js](./scripts/youtube/ump.js)）经本地安全审计同步自开源上游 [gholts/surge](https://github.com/gholts/surge)，全程纯本地完成 Onesie/UMP AES-CTR/HMAC 加解密、`player/ad_break` 中插拦截与 Protobuf 净化（0 Cloudflare Worker、0 `$httpClient` / `$task.fetch` 外链请求），并补充覆盖 `youtubei-att.googleapis.com`、QUIC 屏蔽与 `Alt-Svc: clear`；
> - [modules/app/BiliBili.ADBlock.sgmodule](./modules/app/BiliBili.ADBlock.sgmodule) 与 [modules/app/BiliBili.Enhanced.sgmodule](./modules/app/BiliBili.Enhanced.sgmodule) 及其配套 5 支自托管脚本（[scripts/bilibili/](./scripts/bilibili)）基于开源上游 [Biliverse/ADBlock](https://github.com/Biliverse/ADBlock)、[Biliverse/Enhanced](https://github.com/Biliverse/Enhanced) 并审计合并 [nekosayax/bilibiliEx](https://github.com/nekosayax/bilibiliEx) 特性：已剥离全部非 Surge 运行时死代码（`require("crypto")`、全局 `unescape`、`globalThis.fetch`、`auto-cookie`/`set-cookie`）与第三方 PreferencePanes 远端面板，默认启用 Surge 原生模块参数（`Storage=Argument`）；`ADBlock` 仅在用户主动开启 `DM.Airborne` 空降助手时请求 `bsbsb.top` 社区空降片段接口，`Enhanced` 配套 [skin.js](./scripts/bilibili/skin.js) 仅在用户进入「我的 → 个性装扮」挑选皮肤时直连官方 `api.bilibili.com/x/garb/*` 接口，0 第三方服务器或外链依赖；
> - [modules/app/DualSubs.Universal.sgmodule](./modules/app/DualSubs.Universal.sgmodule)、[DualSubs.Netflix.sgmodule](./modules/app/DualSubs.Netflix.sgmodule) 与 [DualSubs.Spotify.sgmodule](./modules/app/DualSubs.Spotify.sgmodule) 及其配套 6 支自托管脚本（[scripts/dualsubs/](./scripts/dualsubs)）基于开源上游 [DualSubs](https://github.com/DualSubs) 审计清洗：已剥离非 Surge 运行时死代码、远端 PreferencePanes 面板、宽泛 `s3.amazonaws.com` / 广告域 / Apple MITM 域名，以及未审计的第三方社区歌词代理镜像；翻译仅直连官方翻译 API（默认免费 Google Translate），外部歌词仅直连网易云音乐（`music.163.com`）与 QQ 音乐（`c.y.qq.com`）官方接口；
> - [modules/web/URLCleaner.sgmodule](./modules/web/URLCleaner.sgmodule) 与 [scripts/url-cleaner/url_cleaner.js](./scripts/url-cleaner/url_cleaner.js) 为本仓库纯本地编写维护（0 外部网络请求、0 存储读写、0 `$done({url})`），仅对 GET 页面导航返回本地 `302` 干净跳转并严格校验目标 URL 合法性（拦截 `javascript:`/`data:`、内嵌凭据、本机/内网地址及自跳转循环）；
> - [modules/web/ZhihuPWA.sgmodule](./modules/web/ZhihuPWA.sgmodule) 由本仓库纯本地编写维护（0 JS / 0 外部网络请求 / 0 存储读写），仅通过 Surge 6 原生 `[Body Rewrite]` 为桌面版知乎 SSR HTML `<meta name="viewport">` 补充 `viewport-fit=cover`；
> - [modules/web/BiliBiliWebMobile.sgmodule](./modules/web/BiliBiliWebMobile.sgmodule) 与 [scripts/bilibili/web_mobile.js](./scripts/bilibili/web_mobile.js) 由本仓库纯本地编写维护（0 外部网络请求 / 0 存储读写 / 0 `fetch`/`eval`），仅对 B 站桌面 HTML 注入 `viewport-fit=cover`、限定 `max-width: 960px` 的响应式 CSS 与同站 PWA 页内跳转助手；
> - [modules/debug/PWAHtmlExporter.sgmodule](./modules/debug/PWAHtmlExporter.sgmodule) 与 [scripts/debug/pwa_html_exporter.js](./scripts/debug/pwa_html_exporter.js) 为本仓库纯本地编写维护的按需调试工具（0 外部网络请求、0 存储读写、0 `fetch`/`eval`），通过 `[Body Rewrite]` 注入同源加载标签并由 `http-request` 本地直返浏览器 Shadow DOM 导出器（不占用 `http-response` 脚本位）；
> - [modules/app/Xiaohongshu.sgmodule](./modules/app/Xiaohongshu.sgmodule) 与 [scripts/xiaohongshu/xiaohongshu.js](./scripts/xiaohongshu/xiaohongshu.js) 由本仓库本地维护（同步任务不会覆盖），合并多源 2026 社区规则并修复 9.55+ 评论区去水印与已知崩溃缺陷，全程纯本地 JSON 处理（0 外部网络请求、无冗余 `Env()` 垫片）；
> - [modules/app/Douyin.sgmodule](./modules/app/Douyin.sgmodule) 与 [scripts/douyin/douyin.js](./scripts/douyin/douyin.js) 由本仓库本地维护（同步任务不会覆盖），融合 2026 社区实测方案并严守 SSL Pinning 边界（绝不解密已锁定的 `api*` 主机），支持 Protobuf 二进制与 BigInt 安全 JSON 双格式过滤、侧边栏/底栏净化及纯 HTML 分享页无水印直存（0 外部网络请求、0 持久化读写、无内联脚本注入）；
> - [modules/app/Reddit.sgmodule](./modules/app/Reddit.sgmodule) 与 [scripts/reddit/reddit.request.js](./scripts/reddit/reddit.request.js) / [scripts/reddit/reddit.response.js](./scripts/reddit/reddit.response.js) 由本仓库本地维护（同步任务不会覆盖），合并 2026 多源社区规则（覆盖 `cf.gql-fed.reddit.com`、11 类 SDUI 广告卡片、`PdpCommentsAds`、分页游标修复与修复版原生翻译开关），全程纯本地处理（0 外部网络请求、0 持久化读写）；
> - [modules/app/BaiduNetdisk.sgmodule](./modules/app/BaiduNetdisk.sgmodule) 由本仓库本地维护（同步任务不会覆盖），合并多源 2026 社区规则并升级至 Surge 6 原生语法（`[Rule]` + `[URL Rewrite]` + 空值安全 `http-response-jq` + `[Map Local]`），完全不含 JS 脚本与任何混淆代码（0 外部网络请求，不影响正常文件传输与真实会员权益）；
> - [modules/web/X.sgmodule](./modules/web/X.sgmodule) 与 [scripts/x/x.js](./scripts/x/x.js) 由本仓库本地维护（同步任务不会覆盖），融合 2026 多源社区最佳实践并严格限定仅解密网页端域名（规避原生 X App 的 SSL Pinning 断网风险），全程纯本地 JSON 过滤（0 外部网络请求、0 本地存储读写）；
> - `1688.js`、`Zhihu.js` 与微博脚本均为纯本地过滤（0 外部网络请求），`番茄小说` / `百度网盘` / `知乎 PWA` 模块完全不含 JS 脚本；`AppleNewsBilingual.v4.js` 翻译请求仅直连微软 Edge 与 Google 官方翻译接口，不经过任何第三方中转服务器。

### 本地常用命令

所有校验、审计、同步与多源巡检均可直接在本地执行（每次提交/推送前先运行 `./tools/local_check.sh`）：

```bash
# 一键运行全部本地校验（冒烟测试 + 回归测试 + ReDoS/性能基准 + 全仓后门安全审计）
./tools/local_check.sh

# 一键在本地同步上游资源并执行 Fail-Closed 安全审计与复检（支持 --dry-run / --commit / --push）
./tools/local_sync.sh --dry-run
./tools/local_sync.sh --commit --push

# 如需分步单独运行：
# 1. 运行全部 24 个模块的静态冒烟、JQ/正则回归、安全审计与巡检单元测试
python3 -m unittest -v tools/test_modules_smoke.py tools/test_jq_regression.py tools/test_security_audit.py tools/test_discover_module_updates.py

# 2. 运行全部 31 支 JS 脚本的沙箱冒烟测试（空响应/500/畸形 JSON/Panel 容错）
node tools/test_scripts_smoke.mjs

# 3. 运行全部 18 个 JS 模块的核心功能回归测试
node tools/test_modules_regression.mjs

# 4. 运行全部 24 个模块的 ReDoS 防护与核心脚本性能基准校验
node tools/bench_modules.mjs --check

# 5. 对当前仓库所有资源执行完整安全与后门审计
python3 tools/security_audit.py

# 6. 手动运行全部 19 个 App/Web 模块多源更新与安全预审巡检（支持 --module douyin / --module url-cleaner 单独检查）
python3 tools/discover_module_updates.py
```

---

## 效果测试

配置生效后，可通过以下三个在线测试网站验证去广告与防追踪的拦截效果：

- [d3ward AdBlock Test](https://d3ward.com/adblock) — 检测常见广告、统计分析、日志上报及系统遥测等域名拦截率
- [AdBlock Tester](https://adblock-tester.com) — 综合测试横幅广告、上下文广告、分析追踪脚本等拦截得分
- [AdBlock Tester（中文版）](https://adblocktester.pages.dev/zh) — 中文界面广告与追踪器拦截测试

> **测试提示**：
> - 测试前建议关闭 Safari 的「iCloud 专用代理 (Private Relay)」及 Chrome / Edge / Firefox 的「内置安全 DNS (DoH)」，并使用无痕窗口（或清缓存刷新）避免旧缓存干扰；
> - **纯 Surge 网络层边界**：上述测试站包含同源诱饵脚本（如 `/ads.js`、`/pagead.js`）、同源横幅图（`/banners/*`）以及 DOM/CSS 元素隐藏（Cosmetic Filter）测试项，且 `adblocktester.pages.dev` 包含 `www.facebook.com`、`graph.facebook.com` 等不应全局封锁的域名。因此仅开 Surge 时网络层可拦截几乎全部真实第三方广告/遥测域名，页面内的同源诱饵与 CSS 元素隐藏建议搭配浏览器内容拦截扩展补齐。

---

## 手机端快速调试（iOS 快捷指令 + Surge 6）

遇到**网页视频播不了、页面异常、广告/模块误杀**或**App 内有没去掉的卡片**时，推荐按下面由简到繁的三种方式排查：

### 1. 一键导出最近请求：iOS 快捷指令（免密钥、零截图，日常首选）

Surge iOS 6 在苹果 **快捷指令（Shortcuts）** 中内置了免密钥动作 **`Call HTTP API`**（无需开启 `http-api`，也无需配置密码）：

1. 打开 iPhone **快捷指令** → 新建快捷指令，命名为 `Surge 诊断`（可放到**控制中心 / 操作按钮 / 轻点背面**），仅添加 **2 个动作**：
   - **动作 1**：选择 Surge 的 **`Call HTTP API`** → 方法选 `GET`，路径填 `/v1/requests/recent`；
   - **动作 2**：选择 **`Copy to Clipboard`（拷贝到剪贴板）** → 输入选择上一步的 `Call HTTP API` 输出。
2. **使用方式**：在 Safari 或 App 里复现问题（如点一次播放失败）后，直接触发 `Surge 诊断` 快捷指令，把剪贴板 JSON 粘贴排查即可——一次就能看到最近全部请求的域名、命中策略/规则、远端 IP、失败报错（如 `WRONG_VERSION_NUMBER` / 超时 / 403）和耗时，无需切进 Surge 逐条截图。

> **隐私提示**：`/v1/requests/recent` 不包含响应正文；但若刚访问过开启 MITM 的登录/个人接口，URL 查询参数或请求头中可能带个人凭据。对外分享前请先避开敏感站点，或剔除含 `Cookie`、`Authorization`、`token`、`uid` 的条目。

### 2. 排查 App 内漏网广告卡片 / 冗余 UI 模块（需要查看响应正文）

- 按 [docs/IOS-APP-DEBUG-GUIDE.md](./docs/IOS-APP-DEBUG-GUIDE.md) 的手机端 4 步 SOP，使用 Surge iOS 6 **HTTP 抓包会话**（开启过滤、关闭全局 MITM 覆盖列表）定位具体接口与字段；
- 大体积 JSON 排查或手机端 30 秒热验证可搭配本地沙盒模板 [modules/debug/AppDebugSandbox.sgmodule](./modules/debug/AppDebugSandbox.sgmodule) 与只读 JSON 定位脚本 [scripts/debug/ad_locator.js](./scripts/debug/ad_locator.js)（平时保持关闭）。

### 3. 进阶：同局域网 Mac + Surge 6 原生 MCP / `surge-cli --remote`

在家庭可信 Wi-Fi 下，如需由本地 AI 或 Mac 端直接接管抓包、读取响应正文与重载配置：
- **Surge 6 原生 MCP Server**（需 Surge iOS 功能更新订阅）：在手机端通过**私有本地模块**临时开启 `http-api = <强随机密码>@0.0.0.0:6171` 与 `http-api-mcp = true`，本地客户端连接 `http://<iPhone局域网IP>:6171/v1/mcp`（Header 带 `Authorization: Bearer <密码>`）；
- **Surge Mac 远程控制**：在手机 Surge「更多 → 远程控制器」开启访问（或连 USB 线使用 `127.0.0.1`），在 Mac 端用 `surge-cli --remote` 或 Remote Dashboard 直接联机调试。
- ⚠️ **安全提醒**：包含 `http-api` / `external-controller-access` 密码的本地模块**切勿提交到公开仓库**，仅在受信任局域网临时开启，用完即关。

---

## 日常微调与常见问题

- **发现 App 内有没去掉的广告卡片 / 冗余模块怎么在手机上排查？**
  - 先用上方 **iOS 快捷指令 `Surge 诊断`** 快速确认域名与策略，需要排查响应正文时直接按 [docs/IOS-APP-DEBUG-GUIDE.md](./docs/IOS-APP-DEBUG-GUIDE.md) 的手机端 4 步 SOP 操作，搭配 [modules/debug/AppDebugSandbox.sgmodule](./modules/debug/AppDebugSandbox.sgmodule) 与 [scripts/debug/ad_locator.js](./scripts/debug/ad_locator.js) 定位字段并现场热测。
- **遇到网站或 App 误杀怎么办？**
  - **临时放行**：在 Surge 界面将 `🔥 强力拦截` 或 `🛡️ 广告拦截` 策略组一键切换为 `DIRECT` 即可快速定位。
  - **添加永久白名单**：
    - 托管配置（推荐）：在 Surge 本地新建一个个人白名单 `.sgmodule`（如写入 `DOMAIN-SUFFIX,example.com,DIRECT`），其 `[Rule]` 会自动置顶且不受每日托管更新覆盖；
    - 本地主配置：写入 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L95-L116) 的 `[Rule]` 顶部自定义白名单区域；
    - Mac 扩展模块误杀：由于 Surge 模块的 `[Rule]` 会插入到主配置 `[Rule]` 最顶部，需将放行规则写在 [Mac-Ultra-AdBlock.sgmodule](./Mac-Ultra-AdBlock.sgmodule#L7-L9) 的 `[Rule]` 顶部（或个人白名单模块中）。
- **连接家庭 Wi-Fi 时个别网站报“无法建立安全连接”，或希望开启 Surge 后继续拥有类似 iCloud Private Relay 的防宽带审查与隐藏 IP？**
  - **典型原因**：部分美国家庭宽带安全网关（如 **Xfinity CyberSecure / Advanced Security**）会在路由/宽带出口旁路检测 HTTPS 明文 TLS SNI 并主动重置连接（`TCP FIN/RST`）；而 Apple 系统层面规定 VPN 与 iCloud Private Relay 互斥，因此开启 Surge 走 `DIRECT` 时会直接经过家庭 Wi-Fi。
  - **进阶全机加密方案（推荐，“支持去广告的增强版 Private Relay”）**：按 [docs/CLOUDFLARE-WARP-GUIDE.md](./docs/CLOUDFLARE-WARP-GUIDE.md) 用 `python3 tools/gen_warp_module.py` 为本机生成私有 WARP 模块并开启后，将 **`🌐 隐私出口`** 切为 **`☁️ Cloudflare WARP`** 即可全机加密出站（先经 Surge 完成去广告与 MITM，再走 Cloudflare WARP 隧道隐藏 SNI 与真实 IP；美区主流银行/支付/券商/政务已在第 `4.5` 节自动保持直连）。
  - **轻量零配置绕过方案**：不启用 WARP 时，[Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L90-L93) 已内置 **`🔓 绕过WiFi拦截`** 策略组（iOS 默认 `CELLULAR` 优先走 5G 蜂窝、无蜂窝自动回退 Wi-Fi），在本机私有 `.sgmodule`（或本地副本 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L118-L123) 第 `1.5` 节，勿将私人域名提交到公开仓库）追加 `DOMAIN-SUFFIX,example.com,🔓 绕过WiFi拦截,extended-matching` 即可定向绕过。
- **开启 `☁️ Cloudflare WARP` 后，小红书等中文 App 封面图大面积空白加载不出来怎么办？**
  - **典型原因**：① 小红书使用的 `TencentEdgeOne` / 阿里昆仑等 CDN 对 Cloudflare WARP 共享出口 IP 容易直接触发 `TCP Connection reset` 与反爬限流；② 北美封面图床（如 `sns-na-i1.xhscdn.com`）广播 HTTP/3 QUIC（`UDP/443`），大包 QUIC 穿过 `mtu = 1280` 的 WireGuard 隧道易丢包黑洞；③ WireGuard 内 `1.1.1.1` 不带 ECS 可能导致中文图床跨境解析漂移。
  - **已内置解决方案**：[Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L191-L193) 与 [modules/app/Xiaohongshu.sgmodule](./modules/app/Xiaohongshu.sgmodule#L17-L21) 已为 `xhscdn.com` / `rnote.com` 补齐 `UDP/443` `REJECT-NO-DROP` 毫秒级回退 TCP，且 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L436-L446) 第 `4.5` 节（严格位于第 4 节去广告之后）已将小红书与图床 CDN 自动保持 `DIRECT`（广告拦截与 MITM 去水印不受影响；完整排障过程见 [docs/TROUBLESHOOTING-LOG.md](./docs/TROUBLESHOOTING-LOG.md#11-小红书开启-cloudflare-warp-后首页封面图大面积空白加载不出来)）。更新配置与模块后，**划掉 App 后台重开**以清理旧连接池即可生效；其他中文 App 若遇到同类图床空白，可按相同方式将其主站与图床 CDN 域名追加到第 `4.5` 节 `DIRECT` 区域。
- **开启 `☁️ Cloudflare WARP` 后，Google 偶尔被识别到中国（「WARP 送中」）或 Gemini Notebooks 提示 `Couldn't connect` 怎么办？**
  - **典型原因**：Cloudflare WARP 是全球共享出口池，部分美西出口 IP 会被 Google 动态归属地库误标为中国大陆或触发反爬 `/sorry/` 验证码（且此前仅放行了部分 Google AI/API 子域，导致 `google.com`、`mtalk.google.com`、`youtube.com` 等仍落入 `FINAL -> ☁️ Cloudflare WARP` 形成分裂分流），或引起 `signaler-pa.googleapis.com` / `www.gstatic.com` 经 WireGuard 断连。
  - **已内置解决方案**：[Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L258-L263) 第 `4.5` 节（`rules/derived/direct_protect.conf`，严格位于第 3 节 YouTube QUIC 拦截及第 4 节去广告/防追踪之后）已将 **Google 与 YouTube 核心域及 AI / API**（`google.com`、`googleapis.com`、`gstatic.com`、`googleusercontent.com`、`g.co`、`goo.gl`、`google.dev`、`gvt1.com`、`youtube.com`、`youtu.be`、`googlevideo.com`、`ytimg.com`、`ggpht.com`、Gemini / NotebookLM 等）统一保持本机美区 IP `DIRECT`（Google 广告/分析/Firebase 遥测与 YouTube 去广告不受影响；详见 [docs/TROUBLESHOOTING-LOG.md](./docs/TROUBLESHOOTING-LOG.md#12-开启-cloudflare-warp-后-gemini-app-侧边栏-notebooks-加载失败couldnt-connect) 与 [#14](./docs/TROUBLESHOOTING-LOG.md#14-开启-cloudflare-warp-后-google-偶尔被识别到中国warp-送中)）。更新配置后重开对应 App / 刷新网页即可恢复。
- **部分网页通过 Ad-Shield 重新插广告，或触发“请关闭广告拦截器”白屏提示怎么办？**
  - 部分网站接入了 **Ad-Shield** 反广告拦截恢复引擎，当常规广告被拦截时，会通过 `content-loader.com`、`html-load.com`、`css-load.com` 的轮换子域名重新注入广告。
  - [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L373-L376) 已将这三个域名纳入可一键切换的 **`🔥 强力拦截`** 策略组默认拦截。
  - **防白屏应急放行**：极少数重度集成 Ad-Shield 的欧美博客、菜谱或媒体站（如 Raptive / AdThrive 站点）在网络层拦截这三个域名后可能主动破坏页面 CSS 或弹出“请关闭广告拦截器”提示——此时在 Surge 首页直接将 **`🔥 强力拦截`** 一键切为 **`DIRECT`** 即可恢复访问（不影响主力 `🛡️ 广告拦截`）。
  - **无副作用进阶方案**：如需在这类站点兼顾去广告与不触发白屏，可在 Safari 浏览器扩展层搭配开源拆弹脚本 [tinyShield](https://github.com/FilteringDev/tinyShield) 从 JS 层中和 Ad-Shield。
- **美区返利 / 购物推广链接被拦截**
  - [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L106-L116) 第 106–116 行已预置 Google Sponsored（`googleadservices.com`）、Rakuten（`rakuten.com` / `ebates.com`）、Slickdeals、CJ Affiliate、Partnerize（`prf.hn`）等常用白名单模板，在本地副本中按需取消注释，或复制到个人白名单模块中即可放行。
  - 若在 **Mac** 上同时启用了 `Mac 超强力去广告扩展`，由于模块 `[Rule]` 优先级高于主配置，需将对应放行规则同步写入本地 [Mac-Ultra-AdBlock.sgmodule](./Mac-Ultra-AdBlock.sgmodule#L7-L9) 顶部，或在点击返利跳转时临时将 `🔥 强力拦截` 切为 `DIRECT`。
- **开启上游 AdGuard DNS 双重拦截（可选）**
  - 注释 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L47-L50) 第 47 行并取消第 50 行注释即可切换为 AdGuard DoQ/DoH。
  - 注意：启用后，在 Surge 内加入 `DIRECT` 白名单的域名仍可能被上游 AdGuard DNS 拦截。
- **给局域网其他设备（Apple TV / 游戏机等）共享去广告**
  - 将 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L27) 中的 `allow-wifi-access` 修改为 `true`。
- **HomeKit 摄像头兼容性**
  - 若遇到 HomeKit 摄像头连接异常，可按需取消 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L68) 中 `compatibility-mode = 5` 的注释（可能影响部分去广告模块，请按需取舍）。

---

## 参考与致谢

- [Surge 官方文档](https://manual.nssurge.com/)
- [Rabbit-Spec/Surge](https://github.com/Rabbit-Spec/Surge)
- [Sukka Ruleset](https://ruleset.skk.moe/)
- [anti-AD](https://anti-ad.net/)
- [blackmatrix7/ios_rule_script](https://github.com/blackmatrix7/ios_rule_script)
- [gholts/surge](https://github.com/gholts/surge)
- [Maasea/sgmodule](https://github.com/Maasea/sgmodule)
- [Biliverse](https://github.com/Biliverse)
- [DualSubs](https://github.com/DualSubs)