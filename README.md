# dsh-zhihu-summary (v0.4.10)

基于本机知乎登录态的 DSH（DeepSeek Harness）个人非官方知乎助手与工具箱：支持在手机原生界面（ccch1mneyyy/dsh-Go）、网页端设置页以及 Windows / macOS / Linux 桌面环境使用，可让 AI 辅助完成信息流总结、单篇与盐选评估、正文与评论区看图、搜索、查答主、管理收藏夹与起草回答/文章草稿。

> ## ⚠️ 重要声明与使用警告（请务必阅读）
>
> 1. **完全由 AI 许愿式编程（Vibe Coding）生成**：本项目全部代码均通过自然语言向大模型（Gemini-4-Neon）提出需求并生成/拼接完成，**作者本人没有任何专业软件工程开发与长期维护能力**，因此不保证代码质量、架构合理性、安全性或未来接口变更后的持续可用性。本项目最初目的仅为实现首页内容和长文章的总结，因此得名，但随后在开发过程中不断添加功能，感谢基米氖大人的点拨和不懈付出。
> 2. **使用前请务必严格审核源码**：本插件会直接读取、保存你本机的知乎登录 Cookie（`accounts.json`），会在本地挂载 `/zhihu/api/*` 后端接口（不再同源反代或内嵌任何第三方网页），并包含知乎请求签名相关代码（如 `lib/zse96-core.cjs`）。**强烈建议你在安装或运行前逐行审计所有源码**，切勿在未确认代码安全性的情况下盲目运行或在不信任的环境中暴露端口。
> 3. **平台风控与账号风险自负**：本插件基于知乎网页/客户端非公开接口逆向与模拟请求实现，并非知乎官方提供或授权的 SDK/API。频繁调用或异常行为可能触发知乎安全验证（403 / 人机校验）、限流，甚至导致账号被限制功能或封禁。**由此产生的一切账号、数据或使用风险均由使用者自行承担。**
> 4. **合规与无担保声明**：本项目按“现状”（AS IS）基于 MIT 协议开源，不提供任何明示或暗示的担保。仅限个人学习、技术研究与个人效率辅助，严禁用于恶意爬虫、批量刷量、自动化营销、绕过付费墙或任何违反知乎《服务协议》及适用法律法规的用途。本项目与知乎（Zhihu）及 DeepSeek / DSH 官方均无任何隶属、合作或背书关系。

---

## 能力一览

### 对话工具（9 个，可在聊天里直接使唤）
| 工具 | 作用 |
| --- | --- |
| `zhihu_account` | 查看当前登录状态、已保存账号列表、风控状态与抓取设置 |
| `zhihu_feed` | 读取信息流、浏览历史、热搜词与通知收件箱：`source="home"`（主页推荐）/ `"hot"`（热榜与高赞回答）/ `"follow"`（关注动态）/ `"notifications"`（通知收件箱，默认跨页过滤评论与回复）/ `"history"`（云端浏览历史）/ `"hot_search"`（热搜词）/ `"recent_followees"`（最近有动态的关注用户） |
| `zhihu_search` | 按关键词搜索回答、文章、问题、用户或盐言故事（`type="general" \| "people" \| "salt"`，签名 v4 `search_v3`） |
| `zhihu_read` | 读取单个知乎链接正文、配图索引（`[图N]`，最多 300 张）与热评，支持超长文分段续读；`mode="evaluate"` 评估收藏夹 / 专栏 / 盐言作品；`mode="catalog"` 分页读取盐言章节目录（不绕付费墙） |
| `zhihu_discussion` | 分页读取问题下的回答列表（`mode="answers"`，支持热度/最新与游标翻页），或读取回答/文章/想法/问题/盐言故事章节（`type="salt_section"`）的评论区及楼中楼回复（`mode="comments"`，主评每页 9 条，传主评 ID + `type="comment"` 每页 20 条展开完整楼中楼） |
| `zhihu_member` | 读取指定用户主页简介、关注/拉黑状态、统计、动态流与代表作，或通过 `listType` 分页读取想法/关注/粉丝/关注专栏问题收藏夹/收录文章/本人已发文章（含互动统计） |
| `zhihu_collection` | 列出收藏夹（`list`，支持分页）、读取条目（`items`）、新建/编辑/删除收藏夹（`create` / `update` / `delete`）、关注的收藏夹（`following`）、查询条目所属收藏夹（`contains`），或批量添加/取消收藏（`add` / `remove`，内置 2.4–3.8 秒随机间隔） |
| `zhihu_draft` | 管理回答与专栏文章草稿箱（均支持 `list` / `get` / `save` / `delete`）及查看本人已发布专栏文章与互动数据（`status="published"`）：自动 Markdown 转富文本、默认 `create_only` 防覆盖、**绝不自动公开发布** |
| `zhihu_download_images` | 按需下载知乎正文/评论区配图（仅放行 `*.zhimg.com`）到本机临时缓存，供 `read_image` 视觉读图 |

### 正文与评论读图 & 数学公式
- **数学公式自动还原**：知乎正文里的 LaTeX 公式图片（`ztext-math` / `equation?tex=`）会自动还原为 `$公式$` 纯文本，不浪费图片额度。
- **支持正文与评论区配图**：按正文顺序提取 `<figure>` / `<img>` 以及评论区的 `comment_img` / `comment_sticker` 链接。
- **三种读图模式**（可在「设置 → 知乎总结」随时切换，或调用 `zhihu_read` 时用 `withImages` 单次覆盖）：
  - `index`（默认·按需读图）：正文原位保留 `[图1]` / `[图1: 图注]` 锚点并返回图片清单，需要看图时再调用 `zhihu_download_images` 拉图后视觉查看。
  - `auto`（自动拉图）：读取单个链接时自动把正文前 N 张配图（默认 4 张，可调 1–15）下载到本地临时缓存供直接看图。
  - `off`（关闭读图）：纯文字模式，只还原数学公式，不附图片清单。
- **缓存与安全**：下载仅放行知乎图床（`*.zhimg.com`，逐跳校验重定向与 10MB 限制），原子写入缓存在 `~/.dsh/dsh-zhihu-summary/img-cache/`（Windows 为 `%USERPROFILE%\.dsh\dsh-zhihu-summary\img-cache\`），超过 24 小时或超出 80 张自动清理。

---

## 安装步骤（请在审阅源码后安装）

> 环境要求：Node.js `>=22.0.0`，DSH `>=0.2.1-rc.2`（已验证兼容 `0.3.0-rc.1`，不再锁死上限）。

### 方式 A：Linux / DSH 手机端（Ubuntu proot）
1. 克隆仓库到 `~/.dsh/dsh-go/plugins/dsh-zhihu-summary`：
   ```bash
   mkdir -p ~/.dsh/dsh-go/plugins
   git clone https://github.com/zy24xz31/dsh-zhihu-summary.git ~/.dsh/dsh-go/plugins/dsh-zhihu-summary
   ```
2. 安装依赖并添加到 DSH `web` profile：
   ```bash
   cd ~/.dsh/dsh-go/plugins/dsh-zhihu-summary
   npm install
   dsh plugin --profile web add ~/.dsh/dsh-go/plugins/dsh-zhihu-summary
   ```
3. 在 DSH App 的 **「引擎」** 页面重启本地引擎。

### 方式 B：Windows 电脑（DSH Web / Desktop）
1. 打开 PowerShell，克隆仓库到本机插件目录（例如 `%USERPROFILE%\.dsh\plugins\dsh-zhihu-summary`）：
   ```powershell
   New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.dsh\plugins" | Out-Null
   git clone https://github.com/zy24xz31/dsh-zhihu-summary.git "$env:USERPROFILE\.dsh\plugins\dsh-zhihu-summary"
   ```
2. 安装依赖并加入 `web` profile（或你在用的 profile）：
   ```powershell
   cd "$env:USERPROFILE\.dsh\plugins\dsh-zhihu-summary"
   npm install
   dsh plugin --profile web add "$PWD"
   ```
   > Windows 下原生手机端面板 (`dshGo`) 会自动跳过，9 个对话工具与网页端「设置 → 知乎总结」均可正常使用；插件会自动查找本机 Chrome / Edge，支持直接弹出真实浏览器窗口登录或过安全验证并自动同步 Cookie。
3. 重启 `dsh web`（或 DSH 服务端）即可。

---

## 界面入口

- **手机端（dsh-go 原生界面）**：输入框 `+` 号 →「知乎总结」快捷面板（覆盖信息流、搜索、收藏夹、评论/回答、答主、通知、草稿、链接读取与评估）；账号面板在插件菜单 →「知乎账号」。
- **网页端 / 桌面端**：
  - **一键提示词**：点击输入框左下角 **`+` 号**（或直接输入 **`/zhihu`**），在「指令」里选择 **「知乎」**，即可搜索并一键填入热榜、主页、关注、通知、搜索、链接总结、盐选评估、讨论评论、答主主页、收藏夹、草稿等 12 条常用提示词到输入框（若框里已粘贴知乎链接或关键词会自动拼进去）。
  - **账号与参数设置**：统一放在 **「设置 → 知乎总结」**（账号管理、扫码登录、桌面端真实浏览器弹窗登录/过验证、Cookie 导入、抓取上限与读图模式设置），所有配置实时写入本机 `config.json` 并立即生效。

---

## 登录与风控说明

- **登录方式**：在网页端「设置 → 知乎总结」或手机端「知乎账号与设置」面板中，支持**知乎 App 扫码登录**、**粘贴浏览器 Cookie（含 `z_c0`）导入**；在 Windows / macOS / 桌面 Linux 上还可直接点 **「浏览器弹窗登录」**，通过真实 Chrome/Edge 窗口登录并由 CDP 自动吸回 Cookie。
- **隐私与权限说明**：账号凭证只保存在本机 `~/.dsh/dsh-zhihu-summary/accounts.json`（Windows 为 `%USERPROFILE%\.dsh\dsh-zhihu-summary\accounts.json`），不会写入插件源码目录或随仓库分发。Linux/macOS 下文件权限设为 `0600`；**Windows NTFS 不强制执行 POSIX `0600` 权限**，共用电脑时请注意操作系统的用户账户隔离。
- **风控处理**：本插件彻底移除了不安全的同源反代验证框。在桌面端可点 **「浏览器过验证」**，在真实 Chrome/Edge 窗口直连知乎官方域名完成验证并自动回写最新 Cookie；在手机端或无图形界面环境下会自动降级为 **「复制验证链接」**（外置浏览器打开）与 **粘贴最新 Cookie** 刷新登录态。建议将 `zhihu.com` 设为直连以减少触发频率。
- **参数调节**：抓取上限与读图模式统一在「设置 → 知乎总结」中调整，以本机 `config.json` 为唯一数据源，保存后立即生效。
