# Surge iOS 6 手机端调试指南：快速定位 App 内没去掉的广告与冗余模块

本指南面向使用 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 托管配置的 **Surge iOS 6** 用户，提供一套**纯手机端即可完成**的标准化排障与定位流程，用来快速揪出：

- 为什么某个 App 里的开屏/信息流广告、商城/短剧入口、弹窗或悬浮挂件没有被去掉？
- 它到底来自**哪个 API 接口**、**哪一层 JSON 字段**，还是被 **缓存 / QUIC / SSL Pinning / Protobuf** 绕过了？
- 如何在**不修改只读托管主配置**的前提下，直接在手机上 30 秒热验证修复规则？

---

## 一、快速分诊流程图（先定位卡在哪一层）

```mermaid
flowchart TD
    A["App 里看到没去掉的广告 / 冗余 UI 模块"] --> B["步骤 0：清 App 后台 + 清缓存重进"]
    B --> C{"消失了吗？"}
    C -- "是" --> C1["旧磁盘缓存残留（模块本身已生效）"]
    C -- "否" --> D["步骤 1：开 Surge 过滤抓包并复现"]
    D --> E{"请求列表里能看到 HTTPS 明文响应吗？"}
    E -- "全是 UDP:443 / QUIC" --> E1["QUIC 绕过 MITM → 需补 UDP/443 REJECT-NO-DROP"]
    E -- "TLS 握手失败 / App 报断网" --> E2["SSL Pinning 证书锁定 → 不可解密，只能走 Rule 或 Web/PWA"]
    E -- "仍是加密 CONNECT 未解密" --> E3["新子域名不在 [MITM] → 补入目标域名再测"]
    E -- "能看到 200 明文响应" --> F{"响应备注 Notes 是否命中了现有脚本？"}
    F -- "未命中任何脚本" --> F1["App 换了新接口路径/新域名 → 用抓包或 ad_locator.js 锁定 URL"]
    F -- "已命中脚本但广告仍在" --> F2{"响应体是 JSON 还是 Protobuf/gRPC？"}
    F2 -- "JSON" --> G1["在抓包体搜界面文案，找到 card_type / biz_type → 用本地沙盒 http-response-jq 秒测"]
    F2 -- "Protobuf / gRPC 二进制" --> G2["先检查模块参数开关；再记录接口路径交给仓库更新 Protobuf 过滤逻辑"]
```

---

## 二、步骤 0：30 秒前置排雷（90% 的“没去掉”都在这里）

在开始抓包之前，先做这 4 项检查，避免白抓：

1. **核对 Surge 四个总开关**：
   - 出站模式必须为 **规则判定 (Rule-Based)**（不能是直接连接）；
   - **MitM（HTTPS 解密）**、**重写 (Rewrite)**、**脚本 (Scripting)** 全部开启；
   - iOS 系统「设置 → 通用 → 关于本机 → 证书信任设置」里 Surge 根证书为开启状态。
2. **先检查模块原生参数开关**：
   - 不少“冗余模块”（例如 B 站的竖屏/活动大图/最常访问/交互弹幕、小红书/抖音的直播与同款、YouTube 的 Shorts、X 的推荐关注、知乎的 60 项细分开关）**默认是关闭的**，避免误伤正常用户。
   - 在 Surge iOS「模块 → 点进对应模块 → 参数」里先确认相关开关是否已设为 `true`。
3. **清后台 + 清 App 缓存（极其关键）**：
   - 几乎所有大厂 App（小红书、B 站、抖音、知乎、微博、百度网盘）都会把**开屏素材、底栏 Tab 配置、首页前几条信息流**缓存在本地磁盘。
   - 刚开模块或刚改完开关后，务必**上滑彻底杀掉 App 进程**；如果开屏/底栏仍旧不变，进 App 设置清一次缓存再冷启动。
4. **注意 Surge 的单脚本执行限制**：
   - Surge 官方机制规定：**同一条请求最多只能执行 1 个 `http-request` 和 1 个 `http-response` 脚本**（按配置顺序命中第一个后即停止）。
   - 如果你同时开了两个针对同一个 App 的第三方去广告模块（例如同时开两个小红书或两个 YouTube 模块），它们会互相抢占导致部分功能失效！请确保同一 App 只启用本仓库对应的一套模块（B 站 `ADBlock` 与 `Enhanced` 已做过接口零重叠审计，可放心共存）。

---

## 三、步骤 1：手机端零噪音精准抓包（Surge iOS 6 HTTP Capture）

直接看「最近请求 (Recent Requests)」很容易被其他 App 刷屏且内存条数有限；Surge iOS 6 内置了**落盘抓包会话 (HTTP Capture Sessions)**，可以把单次复现的完整响应体保存下来慢慢搜：

1. **配置抓包过滤器（只录这 1 个 App，彻底去噪）**：
   - 打开 Surge iOS → **工具 (Tools) → HTTP 抓包 (HTTP Capture) → 过滤设置 (Capture Filter)**；
   - 打开 **仅 HTTP/HTTPS (`HTTP Only`)**，勾选 **隐藏 Apple**、**隐藏崩溃/统计**、**隐藏 UDP**；
   - 过滤方式选 **包含关键词 (With Keywords)**，填入当前要排查的 App 域名关键词（只填 1 个）：
     - 小红书：`xiaohongshu`（或海外版 `rnote`）
     - B 站：`bili`
     - 知乎：`zhihu`
     - 抖音：`amemv` 或 `snssdk`
     - Reddit：`reddit`
     - 微博：`weibo`
     - 百度网盘：`baidu`
     - X 网页版：`x.com`
2. **关闭危险的全局 MITM 覆盖（保护 SSL Pinning 与隐私）**：
   - 点进 **HTTP 抓包设置 / 选项**；
   - **如果你排查的是已安装本仓库模块的 App**：把 **「抓包时使用 MITM 覆盖列表」关闭**，让抓包**仅解密当前 `[MITM]` 里的业务域名**——这样绝不会误解密银行 App，也不会因为解密 `api.x.com` / 抖音 `api*` 导致证书锁定断网！
   - **如果你排查的是全新、尚未有模块的 App**：可改用下文「本地调试沙盒模块」手动只把这 1 个 App 的域名加入 `[MITM]`，不要开全域名 MITM 覆盖。
3. **10 秒最小化复现**：
   - 先把目标 App **彻底划掉后台**；
   - 打开 Surge 的 **HTTP 抓包**开关（Surge 6 会自动断开现有长连接，保证从首包开始完整记录）；
   - 打开目标 App，滑到那个**没去掉的广告/卡片/标签页**，**记下屏幕上 2–4 个最显眼的文字**（例如 `赞助`、`助TA必火`、`短剧`、`限时特惠`、`精选商城`）；
   - **立刻回到 Surge 关闭 HTTP 抓包**（抓包开启会增加耗电与延迟，用完即关）。

---

## 四、步骤 2：揪出「具体接口 + 过滤字段」的 3 种武器

### 武器 A：在「已保存的抓包会话」里直接搜（推荐，0 冲突）

进入 Surge iOS → **工具 → 已保存的抓包会话 (Saved HTTP Capture Sessions)** → 点开刚才那条会话：

1. **先看请求列表的图标/状态与体积**：
   - 跳过图片（`.jpg`/`.webp`/`.png`）、视频分片、以及已经被 `REJECT` 的请求；
   - 重点点开 **状态 `200`、类型为 `JSON`、体积较大（几 KB ~ 几百 KB）** 或路径里带 `feed` / `tab` / `splash` / `mine` / `config` / `home` / `detail` / `comment` / `graphql` 的接口。
2. **先看请求详情页的 `Notes（备注）`**：
   - 如果备注里**压根没有 `MITM`** → 说明这个子域名不在 `[MITM]`，或者走了 `QUIC (UDP/443)`；
   - 如果备注里有 `MITM`，但**没有显示命中 `[Script]` / `[Body Rewrite]` / `[Map Local]`** → **大概率是 App 启用了新接口路径或新版本路径**（比如从 `/v2/` 升级到 `/v3/`），直接记下这个 URL Path；
   - 如果备注里**明确显示命中了脚本** → 说明脚本跑了，但没匹配到这个新卡片的结构！
3. **在 `Response Body（响应体）` 里搜索刚才记下的文字**：
   - 打开响应体预览（Surge iOS 支持 JSON 格式化与正文关键词搜索），直接搜你刚才看到的词（如 `短剧`、`赞助`、`好物`）；
   - 顺着命中的节点往上看一层，记下这个对象的**特征识别字段**（通常长这样）：
     - `card_type` / `biz_type` / `module_type` / `item_type` / `type` / `__typename`
     - `is_ad` / `ad_info` / `ad_type` / `ads_info` / `promoted`
     - `tab_id` / `id` / `style` / `goto` / `uri`
4. **先看已内置调试日志的模块**：
   - **X 网页版**、**URLCleaner**：在模块参数中把 `debugLog` 改为 `true`，直接在 **工具 → 脚本日志** 看到每次过滤统计；
   - **BiliBili (ADBlock / Enhanced)**、**DualSubs**：在模块参数中把 `LogLevel` 改为 `INFO` 或 `DEBUG`，可在脚本日志确认脚本是否触发、走到了哪一条分支（排完改回 `WARN`）。

### 武器 B：用自托管「只读 JSON 关键词定位器」专治超大 JSON

如果某个新接口响应体高达几百 KB~1 MB、在手机上翻 JSON 眼花，可以用本仓库自带的只读定位脚本 [scripts/debug/ad_locator.js](../scripts/debug/ad_locator.js)：

- **原理**：只读不改包（永远返回 `$done({})`），自动递归扫描 JSON，直接把**脱敏后的 URL + 精确 JSONPath + 同级特征字段**打印到 **脚本日志** 和 **请求 Notes**（`debug=1`），示例输出：
  ```text
  [AdLocator] HIT https://api.demo.test/v2/feed?[keys:sign] (2 hit(s))
    1. [key:ad_info] $.data.items[1].ad_info = Object {id=202, card_type=ad_feed_v3, biz_type=99, title=限时特惠·好物推荐}
    2. [value:短剧] $.data.items[2].name = 热门短剧 {id=303, tab_id=shortplay, style=bottom_tab, name=热门短剧}
  ```
- **安全特性**：0 外部网络请求、0 存储读写、自动剥离 URL 查询参数值、自动脱敏手机号/UID/签名/Token 等字段。
- **使用前提（务必注意）**：因为 Surge 同一条响应最多只运行 1 个 `http-response` 脚本，**`ad_locator.js` 适合排查“尚未被现有模块匹配的新接口 / 新 App”**，或在排查已接管接口时临时关闭原模块 10 秒钟抓完立即恢复。

### 武器 C：遇到 Protobuf / gRPC 二进制响应怎么办？

如果抓到的响应头是 `application/grpc`、`application/x-protobuf` 或 `application/octet-stream`（常见于 **B 站 App、抖音推荐流、YouTube**），响应体在手机上会显示二进制乱码，无法直接文本搜索：

1. 先核对对应模块的 `#!arguments` 参数，确认是不是某个默认关闭的选项（如 `Feed.Activity`、`Dynamic.MostVisited`、`block_shorts`）；
2. 在抓包列表里记下**完整请求 URL 路径**（例如 `https://grpc.biliapi.net/bilibili.app.viewunite.v1.View/RelatesFeed`）以及该模块在 App 里的具体位置/文案；
3. 如果手边有 Mac，可以用文末的 **Mac Remote Dashboard / `surge-cli --remote`** 导出响应体或抓包摘要，或直接把接口路径与场景描述发给我定位。

---

## 五、步骤 3：在手机上 30 秒热验证修复方案（不改托管主配置！）

由于 [Surge-AdBlock-US.conf](../Surge-AdBlock-US.conf) 启用了 `#!MANAGED-CONFIG`（只读），**不要去改主配置**——在 Surge iOS 里建一个**永久备用的本地可编辑模块**即可：

1. 在 Surge iOS 进入 **模块 (Module) → 新建本地模块**（或复制 [modules/debug/AppDebugSandbox.sgmodule](../modules/debug/AppDebugSandbox.sgmodule) 的全文粘贴进去），命名为 `本地调试沙盒`；
2. **平时保持关闭**，只在调试时开启，按下面三种方式现场“试药”：

| 你发现的原因 | 在「本地调试沙盒」里加哪一行来秒测 |
| :--- | :--- |
| **整条接口纯属广告/开屏/营销** | 在 `[Map Local]` 加一条返回 `{}`：`^https?:\/\/目标域名\/广告路径(?:\?\|$) data-type=text data="{}" status-code=200 header="Content-Type:application/json; charset=utf-8\|Cache-Control:no-store"` |
| **广告混在正常 JSON 列表里**（即使原 JS 模块已接管同一 URL 也能叠加！） | 利用 Surge 6 管线特性（`[Body Rewrite]` 永远先于 `[Script]` 执行且支持叠加），在 `[Body Rewrite]` 写一条 `http-response-jq` 过滤掉该 `card_type` 或删掉该字段，保存后清后台重启 App 秒看效果！ |
| **想只抓这 1 个 App、不全局开抓包** | 在 `[Rule]` 加一行：`DOMAIN-SUFFIX,目标域名,DIRECT,extended-matching,always-capture=debug-app`（同时把目标域名加到 `[MITM] hostname = %APPEND% ...`） |
| **新接口大 JSON 找字段** | 把 `[Script]` 里 `app-ad-locator` 的域名改为目标域名，并在模块参数 `keywords` 里填屏幕看到的 2–4 个字，刷新一次看脚本日志 |

> **调试收尾习惯**：验证完立刻**关闭「本地调试沙盒」**并**关闭 HTTP 抓包**，保持日常零额外开销与最小 MITM 暴露面。

---

## 六、步骤 4：把定位结果发给我（隐私安全反馈模板）

如果你在手机上确认了漏网接口，把下面这 5 项脱敏后发给我，我可以直接合入本仓库对应模块、补上安全审计与单元测试并自动推送（你在 Surge 点一下「更新」就能同步）：

```text
1. App 名称与版本号：例如 小红书 v9.xx / B 站 v8.xx
2. 没去掉的模块位置与界面文案：例如 首页推荐流第 4 张「好物推荐」卡片 / 底部「短剧」Tab
3. 请求 URL（去掉 ? 后的个人签名/token）：例如 https://edith.xiaohongshu.com/api/sns/v6/homefeed
4. 抓包备注 Notes：是否显示 MITM？是否命中已有脚本？响应类型是 JSON 还是 Protobuf？
5. 脱敏后的命中 JSON 片段（或 ad_locator.js 日志输出）：只保留那 1 个广告卡片对象的结构（删除手机号/UID/Cookie/Authorization/位置信息）
```

> **隐私红线提醒**：分享抓包内容前，**切勿包含** `Cookie`、`Authorization`、`x-bili-metadata-bin`、`session`、`access_key`、`phone`、`uid` 等个人凭据或设备标识。

---

## 七、进阶省事方案：iOS 快捷指令一键导出 & Mac/MCP 联机接管（Surge 6 杀手锏）

### 1. 纯手机端最省事：苹果「快捷指令（Shortcuts）」一键导出最近请求

遇到网页视频无法播放、误杀或连接报错时，不需要反复切换 Surge 截多张图——Surge iOS 6 在系统 **快捷指令** 中内置了免密钥动作 **`Call HTTP API`**（无需开启 `http-api`）：

1. 在 iPhone **快捷指令** 新建一个指令（可命名为 `Surge 诊断` 并放到控制中心 / 操作按钮 / 轻点背面），只添加 2 个动作：
   - **动作 1**：Surge → **`Call HTTP API`**，方法选 `GET`，路径填 `/v1/requests/recent`；
   - **动作 2**：**`Copy to Clipboard`（拷贝到剪贴板）**，输入选上一步的 `Call HTTP API` 输出。
2. 复现问题后点一下该快捷指令，即可把最近全部请求的 URL、策略、规则、远端 IP、失败原因与耗时以 JSON 复制出来直接分析（分享前注意避开刚登录过的敏感站点，剔除含 `Cookie` / `Authorization` / `token` / `uid` 的条目）。

### 2. 手机 + Mac 联机大屏与 AI 自动化调试

如果你在家里同时有 **Surge Mac** 或本地 AI 客户端，排查大 JSON 或复杂 Protobuf 时比在手机小屏上快 10 倍：

1. **Surge 6 原生 MCP Server（本地 AI 全程接管，需功能更新订阅）**：
   - 在手机端建一个**私有本地模块**（切勿提交公开仓库，用完即关），配置 `http-api = <强随机密码>@0.0.0.0:6171` 与 `http-api-mcp = true`；
   - 本地 MCP 客户端连接 `http://<iPhone局域网IP>:6171/v1/mcp`（Header 带 `Authorization: Bearer <密码>`），即可直接由 AI 自动开关抓包、拉取请求与响应体、验证修改并触发重载。
2. **图形化远程控制台（最直观）**：
   - 在 Surge iOS 开启 **远程控制器 (Remote Controller)**（仅限家庭可信 Wi-Fi，或直接用 USB 线连 Mac）；
   - 打开 Surge Mac → 切换到 **Remote Dashboard（远程连接 iPhone）**，即可直接在 Mac 大屏上实时看 iPhone 的全部请求、点开 JSON 格式化高亮树、搜索正文与查看脚本日志。
3. **命令行极速检索抓包会话（Surge Mac `surge-cli --remote`）**：
   ```bash
   # 查看手机上刚刚保存的抓包会话列表
   surge-cli --remote <iPhone局域网IP>:<端口> capture-session list

   # 按域名关键词过滤该会话里的请求
   surge-cli --remote <iPhone局域网IP>:<端口> capture-session dump <会话名> filter=xiaohongshu

   # 直接拉取某条请求的响应体并本地用 jq 检索
   surge-cli --remote <iPhone局域网IP>:<端口> capture-session data <会话名> '<request-key>' response | jq '.. | objects | select(.is_ad == true or .card_type? == "ad")'
   ```
   *(安全提示：仅在自家受信任 Wi-Fi 临时开启 `external-controller-access` / `http-api`，并设置强密码；平时不需要时关闭。)*
