# Surge 6 × Antigravity × iPhone Duo：原生 MCP 与零电脑工作流指南

本指南专为同时满足以下三个条件的用户设计：
1. **已开通最新 Surge 6 订阅**（Surge iOS 6.0+ 特性订阅 / Mac 6.11+，已解锁原生 `/v1/mcp` Streamable HTTP Server 与 `HTTP Capture Automation`）；
2. **日常主力使用 Google Antigravity**（Antigravity Mobile iOS App / 桌面 App / `agy` CLI）；
3. **主要在 iPhone Duo（折叠屏 iPhone，iOS 26+）上使用**，配合本仓库的托管配置 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf)。

---

## 一、先看清拓扑：为什么「纯云端模式」不能直连手机内网？

在动手前，先把两个硬性架构边界讲透明，避免踩坑或做出危险配置：

1. **Surge iOS 6 的安全限制**：Surge iOS 的 HTTP API / MCP 在监听 `0.0.0.0` 时**只接受同一局域网 Wi-Fi 访问**，监听 `127.0.0.1` 时只接受本机访问。**绝对禁止**通过内网穿透把 `http-api` 暴露到公网（拿到 `X-Key` 等于拥有 Surge 全部控制权，包括执行脚本、查看流量和停止引擎）。
2. **Antigravity 的执行位置**：
   - **Remote Agents（云端模式）**：Agent 运行在 Google 托管的隔离云端 VM 中，物理上**无法访问**你 iPhone Duo 的 `127.0.0.1:6171` 或家庭局域网 `192.168.x.x:6171`；官方自定义 `mcp_config.json` 也仅适用于本地运行的 Antigravity App / CLI / IDE。
   - **Remote Control（控本机电脑模式）**：你在 iPhone Duo 上用 Antigravity Mobile 展开双栏分屏，通过加密 WebRTC 操控同局域网里的 Mac/电脑，由电脑端的 Antigravity 去连 iPhone Duo 的局域网 `/v1/mcp`。

因此，根据你当下**手头有没有开电脑**，有三种最顺手的实战模式：

| 模式 | 是否需要电脑 | 实际链路 | 适合场景 |
| :--- | :---: | :--- | :--- |
| **模式 1：纯 iPhone Duo 零电脑工作流（当前主力 · 今天立刻能用）** | **不需要** | `Surge iOS 6 原生快捷指令 / 落盘抓包` → 脱敏贴入 `iPhone Duo Antigravity Mobile (Remote Agents)` → 云端改仓跑审计并推送 GitHub → Surge 一键更新 | 外出、沙发上、完全不想开电脑时排查误杀、写新 App 去广告模块、做隐私巡检 |
| **模式 2：纯 iPhone Duo 真·本机 MCP** | **不需要** | 本仓库 [SurgeMCPServer.sgmodule](../modules/debug/SurgeMCPServer.sgmodule)（默认 `127.0.0.1:6171`）← iPhone Duo 本机运行的 iOS MCP 客户端 App / iSH | 在手机本机直接用自然语言调用 60+ Surge MCP 工具，零局域网暴露 |
| **模式 3：全自动 MCP 闭环（Mac/电脑 + iPhone Duo 双栏 Remote Control）** | 需要同 Wi-Fi 电脑 | `iPhone Duo Antigravity Mobile` ⇄ `Mac/PC Antigravity` → `http://<iPhone-Duo-IP>:6171/v1/mcp`（及可选 `surge-mac` `127.0.0.1:6171`） | 偶尔坐桌前或家里有常开 Mac mini 时，让 AI 自动开关抓包、拉响应体、写脚本、临时规则验真一条龙 |

---

## 二、iPhone Duo 端：1 分钟装好零密码泄露的 Surge MCP 模块

因为 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 是公开仓库的 `#!MANAGED-CONFIG` 托管配置，**不要把 `http-api` 密钥写进公开主配置**。本仓库已为你准备好参数化、零密钥的按需开关模块：

```text
https://raw.githubusercontent.com/Hawk-Song/surge/main/modules/debug/SurgeMCPServer.sgmodule
```

### 安装与开启步骤（iPhone Duo）
1. 打开 **Surge iOS 6** → **模块（Module）** → **安装新模块（Install New Module）** → 粘贴上方链接安装。
2. 点进 **`Surge 6 MCP Server（按需开关）`** → **参数（Arguments）**，填写：
   - `api_key`：填入你自己生成的 **24 位以上随机字母数字强密码**（只保存在你这台 iPhone Duo 的 Surge 本地实例里，不会被仓库或同步覆盖）。
   - `listen_ip`：
     - 纯本机使用（模式 2）：保持默认 **`127.0.0.1`**（最安全，局域网其他设备完全不可见）；
     - 跨设备让同 Wi-Fi 电脑上的 Antigravity 连接（模式 3）：改为 **`0.0.0.0`**。
   - `port`：默认 `6171`。
   - `enable_tls`：本机或可信家庭 Wi-Fi 保持 `false`。
3. 需要用 MCP 时打开该模块开关，**用完一键关掉**即可彻底停止监听。
4. 托管主配置每天自动更新时，该模块会自动叠加生效，不会被覆盖。

---

## 三、纯 iPhone Duo 零电脑实战（搭配 Antigravity Mobile 云端）

虽然云端 Antigravity 物理上直连不了手机内网，但 **Surge iOS 6.0+** 在 Apple「快捷指令 (Shortcuts)」中新增了两个**免 API Key、免开 `http-api`** 的核弹级原生动作：
- **`Run Surge CLI Command`**（直接运行 `rule explain`、`dump traffic-stat-breakdown`、`capture-session`、`rule temp` 等 CLI 命令并勾选 **Raw JSON Output**）
- **`Call HTTP API`**（直接调用 `/v1/requests/recent`、`/v1/capture/sessions` 等任意 HTTP API）

搭配 **iPhone Duo 展开后的 Antigravity Mobile 双栏分屏** 和本仓库内置的 [.agents/skills/surge-mcp-debug/SKILL.md](../.agents/skills/surge-mcp-debug/SKILL.md)，你可以完全不开电脑完成闭环：

### 推荐在 iPhone Duo 上建的 3 条 iOS 快捷指令

#### 快捷指令 1：网站/App 误杀秒查（`Surge 误杀诊断`）
1. 动作 `询问输入`：提示「输入打不开的域名或 URL」（如 `example.com`）。
2. 动作 **`Run Surge CLI Command`**（Surge iOS 6 自带）：
   - 命令：`rule explain [提供的输入]`
   - 打开 **Raw JSON Output**。
3. 动作 `拷贝至剪贴板`（或直接用 `打开 URL` 跳转到 `antigravity://open?prompt=...`）。
4. 切到 Antigravity Mobile（本仓库项目）粘贴发出一句：**「用 surge-mcp-debug 查下为什么被拦，帮我加最小白名单并推送」**。
   - 云端 Antigravity 会自动解析 `rule-policy` / `matched-sub-rules` 找到具体命中的规则集条目，修改 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf)，跑完 `./tools/local_check.sh` 推送 GitHub，你在 Surge 点一次 **更新** 即修复。

#### 快捷指令 2：后台隐私/遥测一键体检（`Surge 隐私巡检`）
1. 动作 **`Run Surge CLI Command`**：
   - 命令：`dump traffic-stat-breakdown policy host`
   - 打开 **Raw JSON Output**。
2. 粘贴给 Antigravity Mobile：**「分析今天有哪些漏网走 DIRECT 的追踪/风控域名，帮我补充到 PrivacyMonitor.sgmodule」**。

#### 快捷指令 3：零电脑抓包写新 App 去广告模块
1. 按 [IOS-APP-DEBUG-GUIDE.md](./IOS-APP-DEBUG-GUIDE.md) 用 Surge iOS 6 的过滤抓包（务必关闭「抓包时使用 MITM 覆盖列表」）或 [AppDebugSandbox.sgmodule](../modules/debug/AppDebugSandbox.sgmodule) 录下漏网卡片。
2. 复制脱敏后的 JSON 响应片段（**务必先删掉 `Cookie` / `Authorization` / `token`**），或把 `ad_locator.js` 输出的命中路径贴进 Antigravity Mobile。
3. 云端 Antigravity 自动按仓库规范写出 Surge 6 原生 `http-response-jq` / `Map Local` / 零外链 JS 模块，自动在云端 VM 跑完所有冒烟测试、回归测试、ReDoS 基准与 Fail-Closed 安全审计后推送，你在手机上直接更新生效。

---

## 四、未来 / 偶尔开 Mac 或电脑时：一键打通完整原生 MCP（支持双端 Surge）

如果你以后有 Mac / Mac mini / 任意同局域网电脑，可以一键打通**真正的全自动 MCP 闭环**，并且依然主要在 **iPhone Duo** 上通过 **Antigravity Mobile → Remote Control** 操作（展开双栏，左边对话审批、右边看代码 Diff）：

### 1. 在 Mac / 电脑端运行仓库自带一键配置脚本

脚本 [tools/setup_antigravity_mcp.py](../tools/setup_antigravity_mcp.py) 会自动生成 32 位高熵随机密钥，安全合并写入 Antigravity 全局配置 `~/.gemini/config/mcp_config.json`（保留你原有的其他 MCP Server，自动备份 `.bak` 且权限锁为 `0600`），绝不触碰或污染 Git 仓库：

```bash
# 场景 A：只连接局域网里的 iPhone Duo（先把 IP 换成你手机 设置->Wi-Fi 里的局域网 IP）
python3 tools/setup_antigravity_mcp.py \
  --target iphone \
  --iphone-ip 192.168.1.25

# 场景 B：同时接入 iPhone Duo（局域网） + 本机 Mac 上的 Surge 6（127.0.0.1），双端独立密钥
python3 tools/setup_antigravity_mcp.py \
  --target both \
  --iphone-ip 192.168.1.25 \
  --write-private-modules-dir ~/Desktop
```

> 也支持直接用 Antigravity CLI 注册单条服务器：
> ```bash
> agy mcp add --type http -H "X-Key: <你的强密码>" surge-iphone http://192.168.1.25:6171/v1/mcp
> agy mcp add --type http -H "X-Key: <Mac强密码>" surge-mac http://127.0.0.1:6171/v1/mcp
> ```

脚本生成的 `~/.gemini/config/mcp_config.json` 结构符合 Antigravity 官方 Streamable HTTP 规范：

```json
{
  "mcpServers": {
    "surge-iphone": {
      "serverUrl": "http://192.168.1.25:6171/v1/mcp",
      "headers": {
        "X-Key": "<32位随机强密钥>"
      },
      "timeoutSeconds": 180
    },
    "surge-mac": {
      "serverUrl": "http://127.0.0.1:6171/v1/mcp",
      "headers": {
        "X-Key": "<另一个32位随机强密钥>"
      },
      "timeoutSeconds": 180
    }
  }
}
```

### 2. 在 Surge 6 填入密钥并验证连通
1. 在 iPhone Duo 的 Surge → 模块 → `Surge 6 MCP Server` 参数里填入脚本输出的 `api_key`，将 `listen_ip` 设为 `0.0.0.0` 并开启开关（如果加了 `--write-private-modules-dir ~/Desktop`，也可把生成的 `SurgeMCP-iPhoneDuo.sgmodule` AirDrop 到手机导入；Mac 端同理导入 `SurgeMCP-Mac.sgmodule`）。
2. 在电脑端验证：
   - **Antigravity CLI**：运行 `agy mcp list` 或在交互面板输入 `/mcp`，看到 `surge-iphone`（和 `surge-mac`）显示 `✓ connected` 即可。
   - **Antigravity App**：确保 `Settings -> General -> Interface Layout` 为 **Software Engineering**，打开左侧 **Plugins -> Installed -> MCP Servers** 查看绿点在线状态。
3. **在 iPhone Duo 上随时操控**：
   - 在电脑端 Antigravity App 打开 `Settings -> Environments -> Remote Control`（或终端跑 `agy remote-control start`）。
   - 在 iPhone Duo 的 Antigravity Mobile 扫码配对后，直接用手机发指令：
     > *「用 surge-mcp-debug 帮我开启手机端过滤抓包，只抓 `xiaohongshu`，关掉全局 mitmOverride，我马上复现一个漏网广告卡片。」*

### 3. Mac 端加分项：挂载 Surge Mac 官方自带 Skill
如果电脑装了 Surge Mac 6.5+，还可以把官方随包自带的 CLI Skill 软链进 Antigravity 全局技能目录（随 Surge 更新自动同步）：
```bash
mkdir -p ~/.gemini/config/skills
ln -s /Applications/Surge.app/Contents/Resources/Skills/surge ~/.gemini/config/skills/surge-official
```

---

## 五、安全红线与排错清单

1. **收到 HTTP `403 Forbidden`？**
   - 检查 Surge iOS 6 是否已登录有效特性订阅（未订阅时 `/v1/mcp` 会返回 `403`，普通 HTTP API 仍可用）；
   - 检查 `Surge 6 MCP Server` 模块开关是否已打开（`http-api-mcp = true`）；
   - 检查手机和电脑是否连在**同一个 Wi-Fi 局域网**且路由器未开启 AP 隔离。
2. **连接超时 / 手机换了 IP？**
   - 建议在家里路由器 DHCP 设置里给 iPhone Duo 绑定静态局域网 IP，或直接用 iPhone 的局域网 `.local` 主机名（如 `iPhone-Duo.local`）。
3. **权限审批怎么设最安全？**
   - Antigravity 对未配置权限的 MCP 工具默认采用 **Ask（每次审批）** 模式。你可以在确认稳定后仅对只读诊断类工具放行，**始终保持破坏性工具（停止引擎、修改配置段、执行脚本）需要人工审批**。
4. **绝不提交私钥**：
   - `.gitignore` 已屏蔽 `SurgeMCP-*.sgmodule`、`*surge-mcp*private*.sgmodule` 和 `.agents/mcp_config.json`；
   - `tools/security_audit.py` 已强制校验公开模块 [SurgeMCPServer.sgmodule](../modules/debug/SurgeMCPServer.sgmodule) 中的 `http-api` 必须使用 `{{{placeholder}}}` 占位符，任何硬编码密码都会触发 Fail-Closed 拦截。
