# Connect Supabase Cloud to OpenGame (Visual Setup & Computer-Use Guide)

Updated: 2026-11-29. [中文版文档](supabase-cloud-setup.zh-CN.md) · [OpenGame Setup](opengame-setup.md)

This guide matches the **current 2026 Supabase Dashboard** layout and explains how to connect a remote Supabase project to any full-stack OpenGame project — either manually in 60 seconds or side-by-side with **Super Agent / Browser / Computer Use**.

---

## 1. Fastest 60-Second Setup (Green `Connect` Button + Smart Paste)

You do **not** need to search API documentation pages to find your URL and key. Start directly from your project's home page in the [Supabase Console](https://supabase.com/dashboard/projects):

![Supabase Project Home UI Map](images/supabase-cloud/01-supabase-project-home.svg)

1. **Click ① `Connect` (green button in the top bar)** — or open `https://supabase.com/dashboard/project/<project-ref>?showConnect=true`.
   - You can also copy your **Project URL** (`https://<project-ref>.supabase.co`) directly under your project name (**Callout ②**).
2. Inside the **Connect to your project** drawer, keep **Framework** selected and open **Step 2 · Add files → `.env.local`**:

![Supabase Connect Drawer .env.local](images/supabase-cloud/02-supabase-connect-drawer.svg)

3. Click **Copy** on the `.env.local` block containing:
   ```env
   NEXT_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
   ```
4. Back in OpenDesign **Game Studio → Cloud → Settings → Backend Engine → `Supabase (Remote BYOK)`**:

![OpenDesign Cloud Settings Smart Paste](images/supabase-cloud/03-opendesign-cloud-setup.svg)

   - Paste the entire `.env.local` block into **Quick paste `.env.local`** and click **Auto-fill** (or paste directly into the URL box). OpenDesign parses both URL and public key automatically and rejects any accidental secret keys.
   - Click **Save Connection**.

---

## 2. Exact 2026 Supabase Dashboard Locations

If you prefer opening pages manually, here is where each setting lives on the current Supabase Dashboard (note: **Project Settings** is the bottom-left **Gear** icon `⚙️`, not an always-expanded text menu):

| What you need | Exact location in 2026 Supabase UI | Direct URL pattern (`_` = project ref) |
| --- | --- | --- |
| Sign in / select / create project | Projects Console | https://supabase.com/dashboard/projects |
| **Project URL** + **Publishable Key** (fastest) | Top bar green **Connect** → **Framework** → **`.env.local`** | `https://supabase.com/dashboard/project/<ref>?showConnect=true` |
| **Project URL** (alt) | Under project title (**Copy**) or left sidebar bottom **⚙️ Gear → Data API** | `https://supabase.com/dashboard/project/<ref>/settings/api` |
| **Publishable Key** / **Legacy `anon` Key** (alt) | Left sidebar bottom **⚙️ Gear → API Keys** | `https://supabase.com/dashboard/project/<ref>/settings/api-keys` |
| **SQL Editor** | Left sidebar **3rd icon (`>_`)** | `https://supabase.com/dashboard/project/<ref>/sql/new` |
| **Personal Access Token (`sbp_...`)** | Top-right **Account Avatar → Account Preferences → Access Tokens** | https://supabase.com/dashboard/account/tokens |
| **Email Auth Confirmation** | Left sidebar **Authentication → Sign In / Providers → Email** | `https://supabase.com/dashboard/project/<ref>/auth/providers` |

---

## 3. Public Keys vs. Secret Keys vs. Personal Access Tokens

| Credential | Example prefix | Where to paste | Status in OpenGame |
| --- | --- | --- | --- |
| **Publishable Key** (2026 default) | `sb_publishable_...` | Cloud → Settings → **Supabase Publishable / Anon Key** | Supported natively (`apikey` header) |
| **Legacy `anon` public key** | `eyJ...` | Cloud → Settings → **Supabase Publishable / Anon Key** | Supported natively |
| **Personal Access Token (PAT)** | `sbp_...` | Cloud → Settings → **Personal Access Token** | Optional & recommended — enables **Push to Supabase**, built-in **SQL editor**, and live **RLS policies** |
| **Secret / `service_role` key** | `sb_secret_...` or JWT `service_role` | **Never** paste into Game Studio or game code | Blocked automatically for player safety |

---

## 4. Initialize Database Tables & Row-Level Security

OpenGame's core migration (`backend/supabase/migrations/001_om_game_core.sql`) already contains all tables (`player_profiles`, `game_saves`, `game_runs`, `leaderboard_scores`), RLS policies, and `GRANT` permissions for `anon` and `authenticated`. You do **not** need to append manual `grant` lines.

Choose **either** method:

- **Option A — 1-Click Automated Push (with PAT `sbp_...`)**:
  1. Generate a token at https://supabase.com/dashboard/account/tokens and save it in **Cloud → Settings**.
  2. Click **Push to Supabase**.
  3. Open **Cloud → Database** and click **Refresh (`↻`)** — live tables and **Cloud → Database → Manage → Policies** appear immediately.
- **Option B — Without PAT (via SQL Editor)**:
  1. In **Cloud → Settings** Step 3 (or **Cloud → Database → Manage → SQL editor → Load schema SQL**), click **Copy Schema SQL**.
  2. Click **Open Supabase SQL Editor** (or click the **3rd icon `>_`** in Supabase's left rail), paste, and click **Run**.
  3. Return to OpenDesign **Cloud → Database** and click **Refresh (`↻`)**.

---

## 5. Browser & Computer-Use Co-Pilot Workflow (Human-in-the-Loop)

When Super Agent or an external computer-use agent assists with Cloud setup:

1. **Inspection first**: Read the game's backend status and migrations via Cloud CLI or MCP (`npm run cloud -- status --game <id>` / `cloud_status`).
2. **Side-by-side Browser / Computer Use**:
   - Open `https://supabase.com/dashboard/projects` in Studio's built-in **Browser** tab (or let computer-use navigate Chrome).
   - **Human boundary**: The user handles Supabase login / 2FA and confirms any billing or token creation prompt directly.
   - **Computer-Use target landmarks** (stable accessible labels):
     - Green button named **`Connect`** (`?showConnect=true`) → tab **`Framework`** → tab **`.env.local`** → **`Copy`**.
     - Left navigation link **`SQL Editor`** (`>_`) → editor textarea → **`Run`**.
     - OpenDesign **Cloud → Settings**: switch engine to **`Supabase (Remote BYOK)`**, paste `.env.local` into **Quick paste `.env.local`**, click **`Auto-fill`**, click **`Save Connection`**, then **`Push to Supabase`** or **`Refresh & Verify`**.
3. **CLI / MCP verification after connecting**:
   ```sh
   npm run cloud -- db tables --game <game-id>
   npm run cloud -- db policies --game <game-id>
   ```

---

## 6. Verification & Troubleshooting

| Issue | Fix |
| --- | --- |
| Live tables still empty or connection notice after running SQL | Ensure SQL succeeded in Supabase SQL Editor, then click **Refresh (`↻`)** in **Cloud → Database**. Verify RLS allows read on `player_profiles` and `leaderboard_scores`. |
| New player sign-up stays "pending email confirmation" during testing | In Supabase **Authentication → Sign In / Providers → Email**, temporarily toggle off **Confirm email** while testing, or confirm the verification email before clicking **Merge Guest Progress** in the second browser. |
| `401 Unauthorized` with `sb_publishable_...` | Fixed automatically in OpenDesign and `sdk/game-bridge.js` (`sb_publishable_...` is sent only in `apikey`, never as `Authorization: Bearer`). Ensure your project files have the updated `sdk/game-bridge.js`. |
| Rejected `SECRET_KEY_NOT_ALLOWED` | You copied `sb_secret_...` or `service_role`. Switch to `.env.local` (`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`) or **Settings → API Keys → Publishable key**. |
