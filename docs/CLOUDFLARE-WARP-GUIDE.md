# Surge + Cloudflare WARP：支持去广告的“增强版 Private Relay”指南

> **适用场景**：在 iPhone / Mac 开启 Surge 全机去广告的同时，把未拦截的常规流量送入免费 **Cloudflare WARP（WireGuard）** 加密隧道：
> - **100% 保留 Surge 所有能力**：域名去广告、HTTPS MITM、URL 净化、App 专用模块（YouTube / B站 / 知乎 / 小红书 / 微博等）全部照常生效（流量先经 Surge 清洗，再进入 WARP 加密出站）。
> - **彻底屏蔽家庭 Wi-Fi / 运营商 SNI 审查**：家里宽带网关（如 Xfinity CyberSecure / Advanced Security）只能看到发往 Cloudflare 的加密 WireGuard UDP 流量，无法再嗅探或重置任何网站的 TLS SNI。
> - **隐藏家庭宽带真实 IP，且覆盖全机 App**：不仅保护 Safari，也保护第三方浏览器和日常 App。
> - **金融、Google / YouTube 与敏感直连保护**：主配置第 `4.5` 节（严格位于第 4 节去广告之后）已将美区主流银行、支付、券商、政务（Chase / BofA / Wells Fargo / Citi / Amex / Capital One / Schwab / Fidelity / Vanguard / PayPal / Venmo / Coinbase / IRS 等）、Apple 核心推送、Google 与 YouTube 主域/API/AI（`google.com`、`googleapis.com`、`gstatic.com`、`youtube.com`、`googlevideo.com`、Gemini / NotebookLM 等），以及小红书/抖音图床视频 CDN 保持 `DIRECT`，避免共享 WARP IP 触发银行风控、Google「送中」/反爬误判或 CDN 断连。

---

## 架构设计：托管配置安全分离（公开仓库零私钥）

[Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 是公开仓库的 `#!MANAGED-CONFIG` 托管配置，**绝不包含任何真实私钥**：

1. 主配置中预先声明了策略 `☁️ Cloudflare WARP = wireguard, section-name=cloudflare-warp`、隐私出口策略组 `🌐 隐私出口 = select, DIRECT, ☁️ Cloudflare WARP` 以及全版本兼容的无真实私钥占位段 `[WireGuard cloudflare-warp]`（使用明显哑值 `AQEB...`，确保 Surge 5.x / 6.0 / 6.1+ 均能完整加载策略组）。
2. 每台设备（iPhone、Mac 各自独立）在本机启用一个私有的本地模块 **`CloudflareWARP-<设备>.sgmodule`**，模块里的 `[WireGuard cloudflare-warp]` 会按 Surge 官方模块规则**整段覆盖**主配置占位段。
3. 优势：
   - **主配置可继续每日自动托管更新**，私有密钥永远不会被覆盖、也不会泄露到公开仓库；
   - **iPhone 与 Mac 各用独立密钥**（模块开关不跨设备同步），避免多设备共用同一 WireGuard 密钥导致互踢掉线。

---

## 第一步：为当前设备生成私有 WARP 模块

> ⚠️ **安全原则**：每台同时在线的设备（如 iPhone 与 Mac）请分别运行一次命令生成独立模块，**切勿提交到公开 Git 仓库**（`.gitignore` 已屏蔽 `CloudflareWARP*.sgmodule` 与 `wgcf-*`）。

### 方式 A：使用仓库自带脚本一键生成（推荐，仅需 Python 3）

```bash
# 为 iPhone 生成独立免费 WARP 凭据
python3 tools/gen_warp_module.py --device iPhone -o ~/Desktop/CloudflareWARP-iPhone.sgmodule

# 如同时在 Mac 上使用，再为 Mac 单独生成一份独立凭据
python3 tools/gen_warp_module.py --device Mac -o ~/Desktop/CloudflareWARP-Mac.sgmodule
```

> 可选参数：
> - `--keystore`（Surge iOS 6.1+ / Mac 6.13+）：不在模块中写入明文 `private-key`，改为生成 `private-key-keystore-name = cloudflare-warp-key`，并在终端输出私钥供你填入 Surge Keystore（系统钥匙串）。
> - `--endpoint engage.cloudflareclient.com:4500`：若所在公司/酒店 Wi-Fi 屏蔽了默认 UDP `2408`，可换用 Cloudflare 官方备用端口 `500`、`1701` 或 `4500`。

### 方式 B：离线转换现有 `wgcf` 配置（长期兜底）

若未来 Cloudflare 调整注册接口版本，也可使用开源工具 [ViRb3/wgcf](https://github.com/ViRb3/wgcf) 注册后直接转换为 Surge 模块：

```bash
wgcf register && wgcf generate
python3 tools/gen_warp_module.py --from-wgcf wgcf-profile.conf --device iPhone -o ~/Desktop/CloudflareWARP-iPhone.sgmodule
```

---

## 第二步：在 Surge 中导入并开启

### iPhone（Surge iOS）
1. **更新主配置**：在 Surge 配置列表对 `Surge-AdBlock-US.conf` 点击 **更新（Update）**。
2. **导入本机私有模块**（二选一）：
   - **直接粘贴（最快）**：打开 Surge → **模块（Module）** → **新建本地模块**，将生成的 `CloudflareWARP-iPhone.sgmodule` 全文粘贴保存，并打开该模块开关；
   - **iCloud Drive**：将 `CloudflareWARP-iPhone.sgmodule` 放进 **iCloud Drive → Surge** 文件夹，再在 Surge → 模块中开启（仅在 iPhone 上开启，Mac 上启用各自的 `CloudflareWARP-Mac.sgmodule`）。
3. **测速验证**：在 Surge 策略列表中对 **`☁️ Cloudflare WARP`** 点一次延迟测试（正常美区约 `15–45 ms`）。
4. **一键切换隐私出口**：
   - 将 **`🌐 隐私出口`** 切换为 **`☁️ Cloudflare WARP`**（全机默认出口加密，Surge 会永久记住你的选择）；
   - 如在本机私有模块中为被家庭宽带拦截的站点配置了 `🔓 绕过WiFi拦截`，也可顺手将 **`🔓 绕过WiFi拦截`** 切为 **`☁️ Cloudflare WARP`**，留在家里 Wi-Fi 下走 WARP 而非消耗 5G 流量。

### Mac（Surge Mac）
1. 用 `--device Mac` 生成独立的 `CloudflareWARP-Mac.sgmodule` 放入配置目录并在 **模块** 中勾选开启。
2. 将 **`🌐 隐私出口`**（及 **`🔓 绕过WiFi拦截`**）切换为 **`☁️ Cloudflare WARP`** 即可。

---

## 第三步：验证生效

1. 在 Safari 打开 `https://cloudflare.com/cdn-cgi/trace`：
   - 看到 **`warp=on`**（或 `warp=plus`）即说明流量已通过 Cloudflare WARP 加密出站，且出口 IP 已不再是家庭宽带真实 IP。
2. 在家庭 Wi-Fi 下打开原本被宽带网关拦截的网站，应可直接秒开。
3. 打开广告测试站（如 `https://adblock-tester.com/`），去广告效果应保持满分。

---

## 常见问题与排错

- **某个网站弹出人机验证（CAPTCHA）或拒绝 Cloudflare IP？**
  - **临时恢复**：在 Surge 首页直接将 **`🌐 隐私出口`** 一键切回 **`DIRECT`**（1 秒切回纯直连，所有去广告规则依然生效）。
  - **永久直连单个网站**：在你本机的个人白名单 `.sgmodule` 中追加一行 `DOMAIN-SUFFIX,example.com,DIRECT,extended-matching`。
- **更新配置后 `🌐 隐私出口` 里只有 `DIRECT`（Profiles 显示 `0 Proxies`）？**
  - 这是 Surge 6 **Linked Profile（关联配置）** 的常见现象：如果此前导入时主配置尚无 `[WireGuard]` 分段，或 `Managed Profile Scope` 未勾选 `WireGuard cloudflare-warp`，刷新关联配置时不会同步该分段。
  - **解决方法**：进入该配置的 **`Managed Profile Scope`**（或重新从 URL 导入并建立关联配置），**勾选除 `MITM` 之外的全部 7 项**（`General`、`Proxy`、`Proxy Group`、`Rule`、`Host`、`URL Rewrite`、`WireGuard cloudflare-warp`，**不要勾选 `MITM`，也不要点 `Fully Managed Mode`**），保存后点 **Update Linked Profiles Now** 即可。若需重建配置且不想重装系统证书，删旧配置前先从旧配置 `Text Mode` 的 `[MITM]` 段复制 `ca-p12` 和 `ca-passphrase` 到新配置。
- **测速 `☁️ Cloudflare WARP` 超时（Timeout）？**
  - 优先检查：① 本机私有模块 `CloudflareWARP-*.sgmodule` 是否已在 Surge「模块」中打开（未开启时会命中主配置里的全 `0x01` 哑占位私钥，握手必然超时）；② 当前 Wi-Fi 是否屏蔽了 UDP `2408`（可改模块里 `endpoint` 端口为 `4500` / `1701` / `500`）；③ 是否把同一份私钥同时开在了 iPhone 和 Mac 两台设备上（请用 `--device` 分别重新生成）。
