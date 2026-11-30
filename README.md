# Surge 强力去广告配置（美国直连版）

基于 [Surge 官方文档](https://manual.nssurge.com/) 与 [Rabbit-Spec/Surge](https://github.com/Rabbit-Spec/Surge) 配置规范编写，专为**美国纯直连环境**设计的 **iOS & macOS 双端通用**强力去广告方案。

- **适用版本**：Surge iOS `5.8.0+` / Surge Mac `5.4.0+`（完整支持 Surge 5 & Surge 6）
- **适用场景**：身处美国、无需翻墙节点与国内分流规则，追求低延迟直连与深度去广告/防追踪体验的用户

---

## 文件说明

| 文件 | 作用 | 适用平台 | 说明 |
| :--- | :--- | :--- | :--- |
| [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf) | 双端通用主配置 | iOS / macOS | 包含美区直连 DNS/DoH、IPv6 防漏拦、HTTPDNS 与 QUIC 防绕过、双端高性能主力去广告规则集、策略组一键开关及 MITM 敏感域名排除 |
| [Mac-Ultra-AdBlock.sgmodule](./Mac-Ultra-AdBlock.sgmodule) | 超强力去广告扩展模块 | 仅 macOS（`#!system=mac`） | 叠加 Sukka `reject_extra`、`reject_phishing` 及 `blackmatrix7` 完整广告域名集（数十万条规则），通过限定仅在 Mac 生效，避免触发 iOS 内存上限（OOM） |

**直接导入链接（GitHub Raw）**：

- 主配置：`https://raw.githubusercontent.com/Hawk-Song/surge/main/Surge-AdBlock-US.conf`
- Mac 扩展模块：`https://raw.githubusercontent.com/Hawk-Song/surge/main/Mac-Ultra-AdBlock.sgmodule`

---

## 核心设计亮点

### 1. 零翻墙冗余，纯美区直连调优

- 移除所有代理节点、机场分流与国内 GeoIP 规则，未命中拦截的流量直接 `FINAL,DIRECT`。
- **美区低延迟 DNS**：默认使用 `dns-server = system, 1.1.1.1, 8.8.8.8, 9.9.9.9` 搭配 Cloudflare / Google DoH，确保 Surge 内的白名单与策略组一键开关完全可控（配置第 50 行同时预留了已注释的 **AdGuard DNS DoQ/DoH** 双重拦截选项，按需开启）。
- **原生 IPv6 防漏拦**：开启 `ipv6 = true` 与 `ipv6-vif = auto`。美国主流运营商（T-Mobile、AT&T、Verizon、Xfinity 等）广泛启用原生 IPv6，开启后可防止广告请求走 IPv6 绕过 Surge VIF。

### 2. 多层强力去广告与全面防绕过

- **双端高性能主力规则集**（兼顾 iOS 内存限制）：
  - **Sukka Ruleset**：`domainset/reject.conf`、`non_ip/reject.conf`、`reject-no-drop.conf`、`reject-drop.conf`、`ip/reject.conf`（上游聚合 HaGeZi / OISD / AdGuard DNS / EasyList 等欧美与中文顶级规则）。
  - **anti-AD Surge 低内存版**：`https://anti-ad.net/surge2.txt`（覆盖中文 App 开屏/信息流与常见国际广告）。
  - **blackmatrix7**：隐私追踪域名集（`Privacy_Domain.list`）与反劫持规则（`Hijacking.list`）。
  - 所有域名 / Non-IP 拦截规则均启用 `extended-matching`，同时匹配 TLS SNI 与 HTTP Host，防止直连 IP 绕过。
- **全面防绕过**：
  - 启用 `hijack-dns = *:53` 强制劫持 App 硬编码的明文 DNS；
  - 封锁常见私有 HTTPDNS 域名与直连 IP；
  - 精准屏蔽广告重灾区 App（YouTube、Reddit、Instagram、TikTok、B站、微博、知乎、小红书）的 **QUIC（UDP/443）**，默认采用 `REJECT-NO-DROP` 毫秒级回退至 HTTPS/TCP，既不卡顿又能保证 MITM 去广告稳定生效，同时不误伤 FaceTime / Zoom / Discord。
- **iOS 内存防崩溃 + Mac 火力全开**：利用 Surge「模块开关不跨设备同步」的特性与 `#!system=mac` 标记，iOS 与 Mac 共享同一份主配置，仅在内存充裕的 **Mac** 端启用 [Mac-Ultra-AdBlock.sgmodule](./Mac-Ultra-AdBlock.sgmodule)，彻底避免 iOS Network Extension 因内存超限被系统杀后台（OOM）。

### 3. 可视化一键开关与防误杀保护

内置 4 个无需任何代理节点的策略组，遇到返利链接、推广商品或网站异常时可在 Surge 界面一键切回 `DIRECT`：

| 策略组 | 默认策略 | 可选策略 | 用途 |
| :--- | :--- | :--- | :--- |
| `🛡️ 广告拦截` | `REJECT` | `REJECT-TINYGIF`, `REJECT-DROP`, `DIRECT` | 核心广告规则拦截 |
| `🔥 强力拦截` | `REJECT` | `REJECT-DROP`, `DIRECT` | anti-AD 及 Mac 扩展大规则集（少量误杀时可单独关闭） |
| `🔒 隐私防追踪` | `REJECT-DROP` | `REJECT`, `DIRECT` | 隐私追踪、遥测、反劫持、HTTPDNS 与钓鱼防护（静默丢弃省电防重试风暴） |
| `🚫 屏蔽QUIC` | `REJECT-NO-DROP` | `DIRECT` | 屏蔽指定广告重灾区 App 的 UDP/443 QUIC |

此外，`[MITM]` 顶部已内置 `-` 排除规则，保护 Apple / iCloud、证书校验服务及美区主流银行、支付与券商域名（PayPal、Stripe、Chase、Bank of America、Wells Fargo、Citi、Amex、Capital One、Schwab、Fidelity、Vanguard、Coinbase、IRS 等），防止第三方 MITM 模块触发 SSL Pinning 报错或带来隐私风险。

---

## 安装与使用步骤

### 1. 同步与导入（iOS & macOS）

- **方式一：通过 iCloud Drive 同步（推荐，支持直接编辑本地配置与模块）**
  将 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf) 和 [Mac-Ultra-AdBlock.sgmodule](./Mac-Ultra-AdBlock.sgmodule) 下载并放入 **iCloud Drive → Surge** 文件夹，即可在 iOS 与 macOS 之间同步，且可随时修改白名单或调整模块规则。
- **方式二：直接从 URL 导入**
  在 Surge 中使用上方提供的 GitHub Raw 链接下载主配置或安装模块。
  - 注意：通过「从 URL 安装模块」导入的 `Mac-Ultra-AdBlock.sgmodule` 在 Surge 中为只读状态；若后续需要向模块内添加白名单或取消第 21 行 `reject-url-regex.conf` 的注释，请改用方式一放入本地配置目录。

导入后按设备完成以下设置：

- **Surge Mac**：
  1. 选中 `Surge-AdBlock-US` 配置，确认出站模式（Outbound Mode）为 **「规则判定 (Rule-Based)」**（切勿选择「直接连接 (Direct Outbound)」，否则会跳过全部去广告规则）；
  2. 同时开启 **「设置为系统代理 (Set as System Proxy)」** 与 **「增强模式 (Enhanced Mode)」**（增强模式负责接管所有不走系统代理的 App 流量）；
  3. 在 **模块 (Module)** 中勾选开启 `Mac 超强力去广告扩展`。
- **Surge iOS**：
  1. 选中 `Surge-AdBlock-US`，确认出站模式为 **「规则判定 (Rule-Based)」** 并启动即可；
  2. **不需要**开启 `Mac 超强力去广告扩展`（该模块已通过 `#!system=mac` 限制仅在 macOS 生效）。

> **重要提示（iCloud Private Relay）**：如果你在系统中开启了 Apple **「iCloud 专用代理 (Private Relay)」**，Safari 流量会绕过 Surge 导致网页去广告失效。建议直接在系统设置中关闭它，或取消 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L129-L130) 第 129–130 行（`mask.icloud.com`、`mask-h2.icloud.com`）的注释。

### 2. 进阶极限去广告：开启 MITM + 按需安装 App 专用模块

纯域名/IP 规则无法拦截与正常内容**同域名**的 App 内置第一方广告（例如 YouTube 贴片广告、B站 / 微博 / 知乎信息流广告），可通过以下两步补齐：

1. **开启 HTTPS 解密（MITM）**
   - 在 iOS 和 Mac 的 Surge 中各自进入 **MITM → 配置根证书 → 生成新的 CA 证书 → 安装证书**：
     - **iOS**：先前往系统「设置 → 已下载描述文件」（或「设置 → 通用 → VPN 与设备管理」）完成描述文件安装，再进入「设置 → 通用 → 关于本机 → 证书信任设置」将该根证书手动开启完全信任；
     - **macOS**：在「钥匙串访问」中将该证书设置为「始终信任」。
   - 返回 Surge，将 **MitM（HTTPS 解密）**、**重写 (Rewrite)** 与 **脚本 (Scripting)** 三个总开关全部开启。
2. **按需安装远程 `.sgmodule` 模块**（在 Surge「模块 → 从 URL 安装」中粘贴）：
   - **YouTube / YouTube Music 去广告 + 后台播放 + 画中画（Maasea）**：
     ```text
     https://raw.githubusercontent.com/Maasea/sgmodule/master/YouTube.Enhance.sgmodule
     ```
   - **Sukka URL 正则深度去广告配套 MITM 域名**（仅在取消 [Mac-Ultra-AdBlock.sgmodule](./Mac-Ultra-AdBlock.sgmodule#L21) 第 21 行 `reject-url-regex.conf` 注释时搭配安装）：
     ```text
     https://ruleset.skk.moe/Modules/sukka_mitm_hostnames.sgmodule
     ```
   - **中文 App 净化模块（B站 / 微博 / 知乎 / 贴吧等）**：可前往 [Rabbit-Spec/Surge Module/Spec](https://github.com/Rabbit-Spec/Surge/tree/Master/Module/Spec) 按需挑选导入。

### 3. 浏览器网页视觉净化补充（推荐）

Surge 负责在网络层拦截广告请求（主配置已设 `show-error-page-for-reject = false` 避免网页出现破图或错误页）。如果希望进一步隐藏网页上残留的空白广告占位框，建议在 iOS / macOS Safari 中搭配一个轻量级内容拦截扩展（如 **uBlock Origin Lite** 或 **AdGuard for Safari**）负责 CSS 元素隐藏，即可获得近乎零广告的浏览体验。

---

## 效果测试

配置生效后，可通过以下三个在线测试网站验证去广告与防追踪的拦截效果：

- [d3ward AdBlock Test](https://d3ward.com/adblock) — 检测常见广告、统计分析、日志上报及系统遥测等域名拦截率
- [AdBlock Tester](https://adblock-tester.com) — 综合测试横幅广告、上下文广告、分析追踪脚本等拦截得分
- [AdBlock Tester（中文版）](https://adblocktester.pages.dev/zh) — 中文界面广告与追踪器拦截测试

> **测试提示**：如需单独检验 Surge 的网络层拦截能力，建议测试前先关闭 Safari 的「iCloud 专用代理 (Private Relay)」并暂时停用浏览器广告拦截扩展；若需覆盖页面内静态元素类测试项，可再搭配 Safari 内容拦截扩展。

---

## 日常微调与常见问题

- **遇到网站或 App 误杀怎么办？**
  - **临时放行**：在 Surge 界面将 `🔥 强力拦截` 或 `🛡️ 广告拦截` 策略组一键切换为 `DIRECT` 即可快速定位。
  - **添加永久白名单**：
    - 主配置误杀：写入 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L84-L99) 的 `[Rule]` 顶部自定义白名单区域；
    - Mac 扩展模块误杀：由于 Surge 模块的 `[Rule]` 会插入到主配置 `[Rule]` 最顶部，需将放行规则写在 [Mac-Ultra-AdBlock.sgmodule](./Mac-Ultra-AdBlock.sgmodule#L7-L9) 的 `[Rule]` 顶部。
- **美区返利 / 购物推广链接被拦截**
  - [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L90-L99) 第 90–99 行已预置 Google Sponsored（`googleadservices.com`）、Rakuten（`rakuten.com` / `ebates.com`）、Slickdeals、CJ Affiliate 等常用白名单模板，在 iOS（或未启用 Mac 扩展模块时）按需取消注释即可放行。
  - 若在 **Mac** 上同时启用了 `Mac 超强力去广告扩展`，由于模块 `[Rule]` 优先级高于主配置，需将对应放行规则同步写入本地 [Mac-Ultra-AdBlock.sgmodule](./Mac-Ultra-AdBlock.sgmodule#L7-L9) 顶部，或在点击返利跳转时临时将 `🔥 强力拦截` 切为 `DIRECT`。
- **开启上游 AdGuard DNS 双重拦截（可选）**
  - 注释 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L47-L50) 第 47 行并取消第 50 行注释即可切换为 AdGuard DoQ/DoH。
  - 注意：启用后，在 Surge 内加入 `DIRECT` 白名单的域名仍可能被上游 AdGuard DNS 拦截。
- **给局域网其他设备（Apple TV / 游戏机等）共享去广告**
  - 将 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L27) 中的 `allow-wifi-access` 修改为 `true`。
- **HomeKit 摄像头兼容性**
  - 若遇到 HomeKit 摄像头连接异常，可按需取消 [Surge-AdBlock-US.conf](./Surge-AdBlock-US.conf#L65) 中 `compatibility-mode = 5` 的注释（可能影响部分去广告模块，请按需取舍）。

---

## 参考与致谢

- [Surge 官方文档](https://manual.nssurge.com/)
- [Rabbit-Spec/Surge](https://github.com/Rabbit-Spec/Surge)
- [Sukka Ruleset](https://ruleset.skk.moe/)
- [anti-AD](https://anti-ad.net/)
- [blackmatrix7/ios_rule_script](https://github.com/blackmatrix7/ios_rule_script)
- [Maasea/sgmodule](https://github.com/Maasea/sgmodule)