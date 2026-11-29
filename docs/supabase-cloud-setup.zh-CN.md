# OpenGame 连接 Supabase 云端数据库与账号系统（图文指引 & Computer Use 协作指南）

更新：2026-11-29。[English Guide](supabase-cloud-setup.md) · [OpenGame 启动文档](opengame-setup.md)

本文档对照 **最新版（2026）Supabase 控制台界面** 编写，帮你在 1 分钟内把 OpenGame 全栈游戏连上真实线上 Supabase 云服务，也供内置 **Browser** 或 **Computer Use** 自动化辅助时按界面地标精准操作。

---

## 1. 最快 60 秒接入路径（绿色 `Connect` 按钮 + 一键智能粘贴）

无需去翻找 Supabase 的 API 文档页面。直接打开 [Supabase 控制台](https://supabase.com/dashboard/projects) 进入你的项目首页：

![Supabase 项目首页地标图](images/supabase-cloud/01-supabase-project-home.svg)

1. **点击顶部绿色 `Connect` 按钮（图 ①）** — 或直接访问 `https://supabase.com/dashboard/project/<project-ref>?showConnect=true`。
   - 你的 **Project URL**（`https://<project-ref>.supabase.co`）也直接展示在项目标题正下方（**图 ②**，右侧自带 **Copy** 按钮）。
2. 在右侧弹出的 **Connect to your project** 抽屉中，保持 **Framework** 选中状态，往下看到 **Step 2 · Add files**，切换到 **`.env.local`** 标签：

![Supabase Connect 抽屉 .env.local 截图指引](images/supabase-cloud/02-supabase-connect-drawer.svg)

3. 点击右上角 **Copy**，整段复制 `.env.local`（包含两行）：
   ```env
   NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
   ```
4. 回到 OpenDesign 右侧 **Cloud → 设置（Settings）→ 后端引擎选择 `Supabase (Remote BYOK)`**：

![OpenDesign Cloud Settings 智能粘贴引导](images/supabase-cloud/03-opendesign-cloud-setup.svg)

   - 把复制的两行内容直接贴进 **快速粘贴 `.env.local`** 框中（系统会自动拆出 URL 和公开 Key；若你复制误选了私密 Key 会自动拦截提醒）。
   - 点击下方 **保存连接（Save Connection）**。

---

## 2. 最新版 Supabase 控制台各项入口速查表

如果界面默认收起左侧文字菜单，请按图标位置寻找（特别是 **Project Settings 在左下角齿轮 `⚙️`**）：

| 你需要的内容 | 在新版 Supabase 控制台里的准确位置 | 直达 URL（将 `_` 换为你的 Project Ref） |
| --- | --- | --- |
| 登录 / 选择或新建项目 | 项目列表控制台 | https://supabase.com/dashboard/projects |
| **Project URL + Publishable Key（最推荐）** | 顶部绿色 **`Connect`** → **`Framework`** → **`.env.local`** | `https://supabase.com/dashboard/project/<ref>?showConnect=true` |
| **Project URL（备选）** | 项目标题下方直接 **Copy**，或左下角 **⚙️ 齿轮 → Data API** | `https://supabase.com/dashboard/project/<ref>/settings/api` |
| **Publishable Key / Legacy `anon`（备选）** | 左下角 **⚙️ 齿轮（Project Settings）→ API Keys** | `https://supabase.com/dashboard/project/<ref>/settings/api-keys` |
| **SQL Editor（运行建表 SQL）** | 左侧图标栏 **从上数第 3 个 `>_` 图标** | `https://supabase.com/dashboard/project/<ref>/sql/new` |
| **Personal Access Token（`sbp_...`）** | 右上角 **个人头像 → Account Preferences → Access Tokens** | https://supabase.com/dashboard/account/tokens |
| **邮箱验证开关（联调测试用）** | 左侧栏 **Authentication → Sign In / Providers → Email** | `https://supabase.com/dashboard/project/<ref>/auth/providers` |

---

## 3. 几种 Key 的区别与使用规范

| 凭证名称 | 常见前缀 | 填在哪里 | 说明 |
| --- | --- | --- | --- |
| **Publishable Key（新版默认）** | `sb_publishable_...` | Cloud → Settings → **Publishable / Anon 公开 Key** | OpenGame 与 `sdk/game-bridge.js` 已原生兼容 |
| **Legacy `anon` public key（旧版）** | `eyJ...` | Cloud → Settings → **Publishable / Anon 公开 Key** | 同样完全兼容 |
| **Personal Access Token (PAT)** | `sbp_...` | Cloud → Settings → **Personal Access Token** | 推荐填写：解锁 **一键 Push to Supabase**、面板内置 **SQL editor** 和实时 **RLS 策略检查** |
| **Secret Key / `service_role`** | `sb_secret_...` 或 `service_role` JWT | **切勿**填入 Game Studio 或客户端代码 | 拥有最高权限，系统会自动拦截提示 |

---

## 4. 初始化数据库表与权限（RLS）

OpenGame 自动生成的 `backend/supabase/migrations/001_om_game_core.sql` **已经内置**全部核心表（`player_profiles`、`game_saves`、`game_runs`、`leaderboard_scores`）、行级安全策略（RLS）及 `anon` / `authenticated` 所需的 `GRANT` 权限，**不需要你再手工补任何 SQL**。

二选一完成建表：

- **方式 A（最省心 · 填了 `sbp_...` PAT）**：
  1. 点击 [Access Tokens](https://supabase.com/dashboard/account/tokens) 生成 `sbp_...` 填入 **Cloud → Settings** 并保存。
  2. 点击 **Push to Supabase** 一键自动推送表结构和 Edge Functions。
  3. 切到 **Cloud → Database** 点击右上角 **刷新（↻）** 即可看到真实表数据与策略。
- **方式 B（不填 PAT · 手动贴 SQL）**：
  1. 在 **Cloud → Settings** 第 3 步（或 **Cloud → Database → Manage → SQL editor → Load schema SQL**）点击 **复制建表 SQL（Copy Schema SQL）**。
  2. 点击 **打开 Supabase SQL Editor**（或点 Supabase 左侧栏第 3 个 `>_` 图标），粘贴后点击 **Run**。
  3. 回到 OpenDesign **Cloud → Database** 点击右上角 **刷新（↻）** 验证。

---

## 5. 通过内置浏览器或 Computer Use 人机协同操作

当你让 Super Agent 或带有 Computer Use 能力的客户端协助完成配置时，标准闭环流程如下：

1. **先查状态再引导**：Agent 先通过 Cloud CLI/MCP 检查本地配置（`npm run cloud -- status --game <id>`），确认当前使用的是本地库还是远程 Supabase。
2. **并排打开真实控制台 / Computer Use 地标**：
   - Agent 可调用内置网页展示工具直接把 `https://supabase.com/dashboard/projects` 打开到右侧浏览器标签页，方便你直接登录。
   - **人工确认边界**：账号登录、二次验证与付费/创建 Token 由你亲自操作，保障账号安全。
   - **Computer Use 可定位的稳定控件地标**：
     - 顶部绿色按钮 **`Connect`**（`?showConnect=true`）→ **`Framework`** → **`.env.local`** → **`Copy`**；
     - 左侧栏 **`>_` SQL Editor** → 粘贴 SQL → 点击 **`Run`**；
     - OpenDesign 右侧 **`Cloud → Settings`** → 选择 **`Supabase (Remote BYOK)`** → 贴入 **快速粘贴 `.env.local`** → **`Auto-fill`** → **`Save Connection`** → **`Push to Supabase`**（或回 **`Cloud → Database`** 点 **`Refresh`**）。
3. **通过 CLI/MCP 复核成果**：
   ```sh
   npm run cloud -- db tables --game <game-id>
   npm run cloud -- db policies --game <game-id>
   ```

---

## 6. 联调验证与常见问题排查

| 现象 | 排查与解决方法 |
| --- | --- |
| 运行 SQL 后 OpenDesign **Database** 仍显示未连接 | 请先确认你在 `Cloud → Settings` 点过 **Save Connection**，且 SQL Editor 提示 `Success`，随后在 **Cloud → Database** 右上角点击 **刷新（↻）**。 |
| 注册新邮箱账号后提示要验证邮件才登录 | 在 Supabase 控制台左侧 **Authentication → Sign In / Providers → Email** 可在测试阶段临时关闭 **Confirm email**，或去邮箱点确认链接后，再回到原浏览器点同步游客存档。 |
| 复制后提示拒绝 Secret Key | 你复制了 `sb_secret_...` 或 `service_role`。请改为从 **`Connect` → `.env.local`** 复制 `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`（`sb_publishable_...`）或 `API Keys` 中的 `anon` 公开 key。 |
