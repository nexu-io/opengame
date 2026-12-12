# WeChat official Mini Game developer helper

WeChat publishes its own Agent Skill and CLI for building, debugging and launching Mini Games. OpenGame does not bundle either one. This guide says when to use them next to OpenGame's own WeChat path ([wechat-minigame.md](wechat-minigame.md)), how the user installs them, what to do when they cannot be installed, and which tool owns each step.

## When to read this

Read it when the user wants to make, preview, debug or upload a WeChat Mini Game and mentions any of: the official helper or `minigame-helper`, previewing or debugging the WeChat port in a browser, reading its console logs or screenshots, the WeChat developer tools, VS Code preview, or WeChat's guided filing, qualification or review forms, in any language (for example "make a WeChat mini game", "publish to WeChat", "preview it in WeChat", "upload to WeChat", "WeChat Mini Game developer helper", "debug with the official tool"). For a plain publish request, follow [wechat-minigame.md](wechat-minigame.md) first; this guide only adds the official tools on top.

## What it is

| Part | Identifier | Source |
| --- | --- | --- |
| CLI | npm `@weadmin/minigame-helper`, command `minigame-helper` (Node.js 20+) | https://www.npmjs.com/package/@weadmin/minigame-helper |
| Agent Skill | SkillHub `@tencent-adm/weixin-minigame-helper` (publisher: WeChat Mini Game team; installs as `minigame-dev-helper`) | https://skillhub.cn/skills/@tencent-adm/weixin-minigame-helper |

The CLI runs a Mini Game directory (`game.json` + `game.js`) in a local browser preview with a `wx` compatibility layer, reads the game's console logs, takes screenshots and timed frame bursts, makes the real-device preview QR code, uploads a development version, and opens a guided onboarding panel for account binding, filing, qualification and version review. The Skill tells an Agent how to drive the CLI and the WeChat console for those steps.

Both are proprietary. The CLI's license forbids copying or redistribution, so OpenGame only links to them. The CLI updates itself from npm in the background; `minigame-helper --version` shows the version actually running, and `MINIGAME_HELPER_DISABLE_AUTO_UPDATE=1` pins it in CI.

## Install (only when the user asks for it)

Installing global packages and Skills changes the user's machine: ask first, then run, then report the version.

```sh
npm install --global @weadmin/minigame-helper
minigame-helper --version
```

The Skill installs through the SkillHub CLI into the host's own Skills directory, following https://skillhub.cn/install/skillhub.md. For Claude Code, for example:

```sh
skillhub install @tencent-adm/weixin-minigame-helper --dir ~/.claude/skills
```

Use the host's directory for other Agents (Codex `~/.codex/skills/`, Cursor `~/.cursor/skills/`, Gemini CLI `~/.gemini/skills/`).

## When the CLI cannot be installed

In OpenDesign Cloud, a hosted sandbox, or any environment without global npm installs or a local browser, do not try to install it. Continue with the OpenGame path, which needs no extra tools: port with the node smoke test, then preview QR code and upload through the WeChat publish action. Tell the user in one line that the official browser preview and guided filing forms are available on their own computer with the two commands above, and that the game folder they download from OpenGame can be opened there. The same applies when the install fails or `minigame-helper` does not start.

## Who owns which step

OpenGame stays the default inside Studio and for games made with OpenGame. Use the official helper to add what OpenGame does not do, never to repeat an OpenGame step with a second tool.

| Need | Use | Why |
| --- | --- | --- |
| Port a web game to `wechat-minigame/` and pass the node smoke test | OpenGame ([port rules](wechat-minigame.md)) | Same game rules, numbers and copy as the web game; the publish status reads `port-report.json`. |
| See the ported game running before a device test: browser preview, console logs, screenshots, frame bursts | Official CLI, read-only: `minigame-helper preview start --project "<game>/wechat-minigame"`, then `preview logs --lines 100`, `preview screenshot`, `preview stop` | The smoke test only checks logic in node. The preview shows layout, the capsule safe area and runtime errors. Fix issues in the OpenGame port and rerun its smoke test. |
| AppID, upload key, IP allowlist, preview QR code and development upload | OpenGame WeChat channel publish actions (`status`, `set_appid`, `ip_check`, `preview`, `upload`) | The key stays in `~/.config/opendesign-wechat/` and the Studio panel tracks steps from the same status. |
| Service category, review copy, filing, qualification and release | OpenGame steps, plus the official onboarding panel (`minigame-helper onboarding open`) when the user wants WeChat's guided forms | The official panel walks WeChat's own forms; the account owner still submits them. |
| A Mini Game not made with OpenGame, or a host without OpenGame | Official Skill and CLI on their own | OpenGame has no project status to read there. |

## Rules

- **One upload path per game.** Do not run `minigame-helper device configure`, `device preview` or `release upload` for a game that uses OpenGame's WeChat publish action. They store the upload key in the official tool's own settings and create versions the OpenGame status does not know about. Use them only when the user explicitly chooses the official path for that game, and say that OpenGame's WeChat panel will no longer reflect those uploads.
- **Never ask for, read or print the upload key**, whichever tool is used. The official CLI takes only a file path the user chose.
- **Uploading still needs the user's confirmation** of version and description. A preview never implies an upload.
- **Report what the CLI returned.** Its commands print JSON: quote `success`, `appId`, `version`, `url`, `qrPath`, `message` and `hint` as returned.
- **Console steps stay with the user** on mp.weixin.qq.com: registration, key download, IP allowlist, filing with the owner's ID and face check, submitting for review, release.
- `preview logs` and `preview screenshot` read from an open preview page. If they return `No connected preview clients`, open the `url` from `preview start` in a browser first (headless Chrome works). Screenshots land in `wechat-minigame/.weixin-minigame-helper/`; OpenGame's WeChat upload skips that folder, and it should not be committed with the game.
