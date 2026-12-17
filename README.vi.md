<p align="center"><img src="docs/readme/opengame-logo.svg" width="400" alt="OpenGame"></p>

<p align="center"><strong>Super Game Agent đầu tiên — Phát hành game $100K đầu tiên của bạn</strong></p>

<p align="center">
  <img src="docs/readme/opengame-hero.webp" width="100%" alt="OpenGame — Super Game Agent đầu tiên. Phối lại, đổi phong cách, kiểm thử và phát hành các game 3D, anime, pixel và minigame 9:16 chơi được từ 25 mẫu chơi được tích hợp sẵn trên 22 AI agent cục bộ.">
</p>

<p align="center">
  <a href="https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=b6cs46dc-acb2-48ed-941d-c45642ead841"><img src="docs/readme/badges/feishu.svg" alt="Tham gia nhóm Feishu của OpenGame" /></a>
  <a href="package.json"><img src="docs/readme/badges/node.svg" alt="Node.js 22.18+"></a>
  <a href="LICENSE"><img src="docs/readme/badges/license.svg" alt="Giấy phép Apache 2.0"></a>
  <a href="https://github.com/nexu-io/open-design"><img src="docs/readme/badges/built-by-opendesign.svg" alt="Được xây dựng bởi OpenDesign"></a>
</p>

<p align="center">
  <a href="https://go.open-design.ai/?utm_source=github&amp;utm_medium=referral&amp;utm_campaign=opengame&amp;utm_content=readme_vi"><img src="docs/readme/badges/opendesign-go.svg" alt="Gói đăng ký mô hình OpenDesign Go" /></a>
  <a href="https://discord.com/invite/M7NnHS9gNa"><img src="docs/readme/badges/discord.svg" alt="Tham gia Discord của OpenGame" /></a>
  <a href="https://x.com/OpenDesignHQ"><img src="docs/readme/badges/x-opendesignhq.svg" alt="OpenDesign trên X (@OpenDesignHQ)" /></a>
  <a href="https://x.com/OpenDesignDevs"><img src="docs/readme/badges/x-opendesigndevs.svg" alt="OpenDesign Developers trên X (@OpenDesignDevs)" /></a>
  <a href="https://www.youtube.com/channel/UChtshixMhvtgBWzoD9R_Qfg"><img src="docs/readme/badges/youtube.svg" alt="OpenDesign trên YouTube" /></a>
</p>

<p align="center"><a href="#quick-start">Bắt đầu nhanh</a> · <a href="#agent-wall">Các Agent</a> · <a href="#showcase">Mẫu chơi được</a> · <a href="#features">Vì sao chọn OpenGame</a> · <a href="#publish-monetize">Phát hành &amp; Kiếm tiền</a> · <a href="#technical-guide">Cài đặt &amp; MCP</a> · <a href="#community">Cộng đồng</a></p>

<div align="center">

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · **Tiếng Việt**

</div>

# Giới thiệu OpenGame

OpenGame là **Super Game Agent mã nguồn mở đầu tiên** — biến **DeepSeek (DSH)**, **Claude Code**, **Codex**, hoặc bất kỳ coding agent cục bộ nào của bạn thành một studio game full-stack và AI Unreal Engine / Unity. Đi từ một ý tưởng duy nhất đến **thế giới 3D đẳng cấp AAA** hoặc **minigame viral sẵn sàng kiếm tiền** trong một quy trình trọn gói từ đầu đến cuối.

- 🚀 **Xây dựng game 3D đẳng cấp AAA bằng Agent của bạn.** Điều khiển lối chơi 3D, hình ảnh, âm nhạc và giọng nói full-stack trực tiếp từ **DeepSeek (DSH)**, **Claude**, **Codex**, hoặc **Gemini** — từ một prompt đến game hành động, đua xe và thế giới mở 3D chơi được.
- 🎮 **Remix & Đổi phong cách mọi game trong một cú nhấp.** Bắt đầu từ **25 mẫu chơi được tích hợp sẵn** (3D, voxel, anime, pixel & các hit 9:16) với mã nguồn đầy đủ có thể chỉnh sửa — giữ nguyên cơ chế đã được kiểm chứng trong khi hoán đổi nhân vật, thế giới và phong cách nghệ thuật chỉ trong vài phút.
- 💰 **Phát hành game $100K đầu tiên của bạn: Tạo → Kiểm chứng → Kiếm tiền.** Kiểm tra logic tự động, mô phỏng cân bằng, chơi thử không giao diện (headless), ảnh bìa và trailer lối chơi — phát hành lên **9 nền tảng game** (bao gồm **TapTap** được Agent hướng dẫn qua CLI chính thức, **CrazyGames** Basic & SDK v3 Full Launch, **WeChat / Douyin / QQ Mini Games**, **Xiaohongshu**, **Telegram** và **itch.io**) hoặc xuất **Quảng cáo chơi được 9:16** cho **9 mạng quảng cáo** (AppLovin, Google Ads, Unity, Meta, TikTok / Pangle, Mintegral, Moloco, Liftoff & MRAID).
- ☁️ **Bắt đầu ngay trên đám mây — Không cần cài đặt cục bộ.** Mở **[OpenDesign Cloud](https://apps.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opengame&utm_content=readme_vi)** để chạy Super Agent được lưu trữ (Game, Motion, Design, Image, Video & Audio) ngay trong trình duyệt của bạn — hoặc cắm [agent cục bộ](#agent-wall) yêu thích của bạn và kết nối [OpenDesign Go](https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opengame&utm_content=readme_vi).

<a id="quick-start"></a> <a id="bắt-đầu-nhanh"></a>

## ⚡ Bắt đầu nhanh

### 1. Bắt đầu ngay trong OpenDesign Cloud (Khuyến nghị)

Không cần cài đặt Node.js, Playwright hay khóa API cục bộ — mở **[https://apps.open-design.ai](https://apps.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opengame&utm_content=readme_vi)** để tạo, phối lại, chơi thử và phát hành game cùng media trực tiếp với **Super Agent** được lưu trữ trong trình duyệt của bạn.

### 2. Phát triển cục bộ & Thiết lập Agent lập trình (Người đóng góp / Tự lưu trữ)

Nếu bạn muốn đóng góp hoặc chạy Studio cục bộ trên mã nguồn tương đương đám mây, hãy khởi động máy chủ phát triển cục bộ thống nhất bằng `npm run dev`, hoặc dán hướng dẫn này vào **DeepSeek TUI / Harness**, **Claude Code**, **Codex**, **WorkBuddy**, **Cursor**, **Gemini CLI**, hoặc bất kỳ agent nào trong số [22 agent cục bộ được hỗ trợ](#agent-wall):

```text
Follow https://github.com/nexu-io/opengame/blob/main/docs/opengame-setup.md to connect OpenGame to this agent and open the Game Studio template gallery.
```

### 3. Cài đặt Skill OpenGame chính bằng Skills CLI

Cài đặt Skill đầu vào chính `opengame` (hướng dẫn cài đặt cục bộ và điều hướng vào `openmotion-game` + 18 sổ tay về chế tác game, 3C, hoạt họa, quảng cáo chơi được và QA) bằng [Skills CLI](https://github.com/vercel-labs/skills):

```sh
npx skills add https://github.com/nexu-io/opengame/tree/skills --skill opengame
```

> Cài đặt Skill sẽ sao chép các hướng dẫn đầu vào của OpenGame vào agent của bạn (bạn cũng có thể cài đặt trực tiếp `--skill openmotion-game`). Hoàn thành phần cài đặt Studio & MCP cục bộ bên dưới để agent của bạn có thể gọi 12 công cụ `openmotion_game_*` và mở Game Studio.

### 4. Chạy OpenGame Studio cục bộ từ mã nguồn

Yêu cầu **Git**, **Git LFS**, **npm** và **Node.js 22.18+** (CI cố định Node.js 26.11.1). Duyệt danh mục ngay sau khi khởi động. Chơi hoặc phối lại một mẫu sẽ tải tài nguyên của nó ở lần sử dụng đầu tiên. Tidebreaker hoạt động ngoại tuyến.

```sh
git -c filter.lfs.process= -c filter.lfs.smudge= -c filter.lfs.required=false clone --depth 1 --single-branch --branch main https://github.com/nexu-io/opengame.git
cd opengame
git lfs install --local --skip-smudge
npm ci
npm run build:studio
npm start
```

<a id="agent-wall"></a>

**Hoạt động với 22 agent cục bộ (BYOA)** · [Chọn agent của bạn](#choose-agent)

<p align="center"><a href="#choose-agent"><picture><source media="(max-width: 600px)" srcset="docs/readme/agents/local-agents.mobile.png"><img src="docs/readme/agents/local-agents.png" width="100%" alt="WorkBuddy, Codex CLI, Claude Code, OpenCode, Hermes, Antigravity, Gemini CLI, Grok Build, Kimi CLI, Cursor Agent, Qwen Code, Qoder CLI, GitHub Copilot, Pi, Kiro CLI, Kilo, Mistral Vibe, DeepSeek TUI, Reasonix, Aider, Devin, Trae CLI"></picture></a></p>

<a id="showcase"></a>

## 🕹️ Mẫu game chơi được & Trưng bày

OpenGame đi kèm **25 game sẵn sàng để chơi** ngay bên trong [`templates/games/`](templates/games/) — đầy đủ mã nguồn HTML5 / Three.js chơi được, hình ảnh, điều khiển và bản địa hóa. Chơi chúng cục bộ trong Game Studio, **Remix** bất kỳ tựa game nào trong một cú nhấp, hoặc **Đổi phong cách** thành IP, chủ đề hoặc thương hiệu của riêng bạn.

### Game 3D, Voxel & Hành động (16:9)

<table width="100%">
<tr>
<td width="50%" valign="top">
<img src="templates/games/tidebreaker/cover.webp" width="100%" alt="Tidebreaker — Đua ca nô tốc độ 3D qua quần đảo bão tố"><br>
<strong>Tidebreaker</strong> · <code>3D · Racing · Three.js</code><br>
Đua ca nô tốc độ qua một quần đảo bão tố, nhảy qua đỉnh sóng, né rạn san hô và đánh bại thủy triều qua tám trạm kiểm soát.<br>
<a href="templates/games/tidebreaker/">Xem mã nguồn &amp; DESIGN.md →</a>
</td>
<td width="50%" valign="top">
<img src="templates/games/starlight-bastion/cover.webp" width="100%" alt="Starlight Bastion — Game bắn súng sóng voxel bảo vệ tinh thể không gian"><br>
<strong>Starlight Bastion</strong> · <code>Voxel · Shooter · Upgrades</code><br>
Bảo vệ một tinh thể phát sáng trước năm đợt tấn công leo thang của quân xâm lược voxel, chọn nâng cấp roguelite giữa các đợt.<br>
<a href="templates/games/starlight-bastion/">Xem mã nguồn &amp; DESIGN.md →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="templates/games/skyline-courier/cover.webp" width="100%" alt="Skyline Courier — Game platformer parkour trên mái nhà cyberpunk 3D"><br>
<strong>Skyline Courier</strong> · <code>3D · Platformer · Cyberpunk</code><br>
Chạy, nhảy và đá tường qua những tòa nhà chọc trời cyberpunk đẫm mưa để giao ba bưu kiện cuối cùng trong 90 giây.<br>
<a href="templates/games/skyline-courier/">Xem mã nguồn &amp; DESIGN.md →</a>
</td>
<td width="50%" valign="top">
<img src="templates/games/neon-drift/cover.webp" width="100%" alt="Neon Drift — Game đua xe đường cao tốc đêm synthwave 3D"><br>
<strong>Neon Drift</strong> · <code>3D · Racing · Cyberpunk</code><br>
Luồn lách qua dòng xe trên đường cao tốc neon trơn mưa, nối chuỗi những pha suýt va chạm để nạp lại tăng tốc và săn kỷ lục quãng đường mới.<br>
<a href="templates/games/neon-drift/">Xem mã nguồn →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="templates/games/comet-guard/cover.webp" width="100%" alt="Comet Guard — Game bắn súng không gian phòng thủ quỹ đạo"><br>
<strong>Comet Guard</strong> · <code>Shooter · Space</code><br>
Lái một tàu đánh chặn quỹ đạo trong bầu trời sao vẽ tay, phá vỡ các sao chổi nóng chảy và bảo vệ trạm qua các đợt tấn công leo thang.<br>
<a href="templates/games/comet-guard/">Xem mã nguồn →</a>
</td>
<td width="50%" valign="top">
<img src="templates/games/harbor-skirmish/cover.webp" width="100%" alt="Harbor Skirmish — Game bắn súng góc nhìn thứ nhất 3D trên đảo"><br>
<strong>Harbor Skirmish</strong> · <code>3D FPS · Grapple &amp; Slide</code><br>
Một game bắn súng góc nhìn thứ nhất 3D phong cách hóa trên một hòn đảo cong với khả năng di chuyển nhảy đôi, trượt, lướt nhanh và móc kéo.<br>
<a href="templates/games/harbor-skirmish/">Xem mã nguồn →</a>
</td>
</tr>
</table>

### Game phong cách, cốt truyện & không khí (16:9)

<table width="100%">
<tr>
<td width="50%" valign="top">
<img src="templates/games/glyph-garden/cover.webp" width="100%" alt="Glyph Garden — Game xếp hình match-3 giả tưởng anime"><br>
<strong>Glyph Garden</strong> · <code>Anime · Puzzle · Fantasy</code><br>
Hoán đổi những cánh hoa dưới ánh trăng và kích hoạt chuỗi hoa nở combo để đạt 2,200 điểm trong 24 nước đi.<br>
<a href="templates/games/glyph-garden/">Xem mã nguồn →</a>
</td>
<td width="50%" valign="top">
<img src="templates/games/lantern-hop/cover.webp" width="100%" alt="Lantern Hop — Game platformer trên mái nhà giả tưởng pixel"><br>
<strong>Lantern Hop</strong> · <code>Pixel · Platformer · Fantasy</code><br>
Dẫn một chú cáo pixel quàng khăn qua những mái nhà nhiều lớp dưới ánh trăng, nhảy đôi qua các khoảng trống và thu thập đèn lồng giấy phát sáng.<br>
<a href="templates/games/lantern-hop/">Xem mã nguồn →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="templates/games/lighthouse-log/cover.webp" width="100%" alt="Lighthouse Log — Game sinh tồn cốt truyện đêm bão anime"><br>
<strong>Lighthouse Log</strong> · <code>Anime · Visual novel · Survival</code><br>
Giữ cho ngọn hải đăng ven biển cháy sáng qua bảy đêm bão tố, chia khẩu phần nhiên liệu và đưa ra những lựa chọn vô tuyến bất khả thi.<br>
<a href="templates/games/lighthouse-log/">Xem mã nguồn →</a>
</td>
<td width="50%" valign="top">
<img src="templates/games/last-light/cover.webp" width="100%" alt="Last Light — Game trốn thoát kinh dị với chùm đèn pin"><br>
<strong>Last Light</strong> · <code>Horror · Atmospheric</code><br>
Tìm kiếm trong một ngôi trường bỏ hoang để lấy ba chiếc chìa khóa trước khi đèn pin tắt, đồng thời giữ cái bóng truy đuổi bị ghim trong chùm sáng của bạn.<br>
<a href="templates/games/last-light/">Xem mã nguồn →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="templates/games/night-train/cover.webp" width="100%" alt="Night Train Letters — Câu chuyện tương tác phân nhánh"><br>
<strong>Night Train Letters</strong> · <code>Visual novel · Branching Narrative</code><br>
Ba lá thư chưa gửi trên chuyến tàu đêm đẫm mưa ra biển — một câu chuyện phân nhánh thân mật được xây dựng bằng HTML thuần.<br>
<a href="templates/games/night-train/">Xem mã nguồn →</a>
</td>
<td width="50%" valign="top">
<img src="templates/games/stack-the-moon/cover.webp" width="100%" alt="Stack the Moon — Game xếp tháp dưới ánh trăng chỉ với một chạm"><br>
<strong>Stack the Moon</strong> · <code>Casual · One-Tap Arcade</code><br>
Xây một đài thiên văn dưới ánh trăng phía trên những đám mây, từng viên đá đúng lúc một; nối chuỗi những cú hạ cánh hoàn hảo để mở rộng tháp của bạn.<br>
<a href="templates/games/stack-the-moon/">Xem mã nguồn →</a>
</td>
</tr>
</table>

### Minigame dọc viral & Quảng cáo chơi được (9:16)

Được xây dựng cho ngón tay trên di động, thu hút ngay từ khung hình đầu tiên, vòng lặp ngắn giữ chân cao, và **kiếm tiền từ minigame / quảng cáo chơi được**:

<table width="100%">
<tr>
<td width="50%" valign="top">
<img src="templates/games/gate-legion/cover.webp" width="100%" alt="Gate Legion — Game chạy qua cổng số học quân đoàn 9:16"><br>
<strong>Gate Legion</strong> · <code>9:16 · Gate Runner</code><br>
Dẫn đội quân của bạn qua các cổng số học <code>+10</code> / <code>×2</code> và đụng độ đội quân trùm cuối.<br>
<a href="templates/games/gate-legion/">Xem mã nguồn →</a>
</td>
<td width="50%" valign="top">
<img src="templates/games/pin-rescue/cover.webp" width="100%" alt="Pin Rescue — Game xếp hình rút chốt 9:16"><br>
<strong>Pin Rescue</strong> · <code>9:16 · Pull-the-Pin Puzzle</code><br>
Rút chốt để trộn nước và dung nham thành đá, dọn sạch chướng ngại và đưa vàng qua năm màn.<br>
<a href="templates/games/pin-rescue/">Xem mã nguồn →</a>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="templates/games/sky-runner/cover.webp" width="100%" alt="Sky Runner — Game chạy làn ván bay neon 3D 9:16"><br>
<strong>Sky Runner</strong> · <code>9:16 · 3D Lane Runner</code><br>
Vuốt đổi làn, thu thập xu, né drone và tăng tốc qua đường bay neon ngày càng nhanh.<br>
<a href="templates/games/sky-runner/">Xem mã nguồn →</a>
</td>
<td width="50%" valign="top">
<img src="templates/games/slime-swell/cover.webp" width="100%" alt="Slime Swell — Đấu trường arcade nuốt thành phố 9:16"><br>
<strong>Slime Swell</strong> · <code>9:16 · Grow &amp; Devour .io</code><br>
Nuốt các vật thể trên phố, lớn hơn cả tòa nhà, và vượt hạng ba slime đối thủ trong 60 giây.<br>
<a href="templates/games/slime-swell/">Xem mã nguồn →</a>
</td>
</tr>
</table>

<details>
<summary><strong>Duyệt tất cả 25 mẫu game chơi được tích hợp sẵn</strong></summary>

| Game | Thể loại | Phong cách | Định dạng | Tóm tắt | Mã nguồn |
| --- | --- | --- | --- | --- | --- |
| **Castle Crush** | Thường | Anime | 9:16 Dọc | Công thành bằng vật lý súng cao su qua bốn màn gỗ và đá | [castle-crush](templates/games/castle-crush/) |
| **Comet Guard** | Bắn súng | Tối giản | 16:9 Ngang | Tàu đánh chặn quỹ đạo bảo vệ trạm giữa trời sao khỏi sao chổi nóng chảy | [comet-guard](templates/games/comet-guard/) |
| **Drift Dash** | Đua xe | Voxel | 9:16 Dọc | Drift trên đường đua retro bằng một ngón tay trước ba đối thủ AI | [drift-dash](templates/games/drift-dash/) |
| **Gate Legion** | Thường | Pixel | 9:16 Dọc | Nhân quân qua cổng số học viral & đụng độ trùm | [gate-legion](templates/games/gate-legion/) |
| **Glyph Garden** | Thường | Anime | 16:9 Ngang | Game xếp hình match-3 hoa nở giả tưởng theo chuỗi | [glyph-garden](templates/games/glyph-garden/) |
| **Harbor Skirmish** | Bắn súng | 3D | 16:9 Ngang | FPS 3D phong cách hóa với nhảy đôi, trượt, lướt nhanh và móc kéo | [harbor-skirmish](templates/games/harbor-skirmish/) |
| **Jingyang Ridge** | Thường | Anime | 16:9 Ngang | Đấu trùm võ thuật thủy mặc — đọc dấu hiệu, né làn, trừng phạt | [jingyang-ridge](templates/games/jingyang-ridge/) |
| **Lane Turret** | Bắn súng | Pixel | 9:16 Dọc | Phòng thủ sóng bằng tháp pháo tự động với thẻ nâng cấp | [lane-turret](templates/games/lane-turret/) |
| **Lantern Hop** | Platformer | Pixel | 16:9 Ngang | Game chạy vô tận nhảy đôi của cáo trên mái nhà dưới ánh trăng | [lantern-hop](templates/games/lantern-hop/) |
| **Last Light** | Kinh dị | Tối giản | 16:9 Ngang | Trốn thoát sinh tồn bằng đèn pin qua một ngôi trường bỏ hoang | [last-light](templates/games/last-light/) |
| **Lighthouse Log** | Visual novel | Anime | 16:9 Ngang | Bảy đêm bão tố chia khẩu phần nhiên liệu & lựa chọn vô tuyến phân nhánh | [lighthouse-log](templates/games/lighthouse-log/) |
| **Merge Bakery** | Thường | Anime | 9:16 Dọc | Nướng, hợp nhất bánh ngọt và hoàn thành đơn hàng khách đúng giờ | [merge-bakery](templates/games/merge-bakery/) |
| **Neon Drift** | Đua xe | 3D | 16:9 Ngang | Luồn lách trên đường cao tốc synthwave trơn mưa & tăng tốc | [neon-drift](templates/games/neon-drift/) |
| **Night Train Letters** | Visual novel | Tối giản | 16:9 Ngang | Câu chuyện phân nhánh thân mật về ba lá thư chưa gửi trên chuyến tàu đêm | [night-train](templates/games/night-train/) |
| **Periscope Depth** | Bắn súng | Tối giản | 16:9 Ngang | Tuần tra tàu ngầm: phóng ngư lôi vào tàu sân bay qua kính tiềm vọng, né bom sâu sonar | [periscope-depth](templates/games/periscope-depth/) |
| **Pin Rescue** | Thường | Tối giản | 9:16 Dọc | Game xếp hình vật lý rút chốt với dung nham, nước và vàng | [pin-rescue](templates/games/pin-rescue/) |
| **Rooftop Roast** | Thường | Tối giản | 16:9 Ngang | Game drone quảng bá quán cà phê có thể gắn thương hiệu — chỉnh một đối tượng `SHOP` để đổi thương hiệu | [rooftop-roast](templates/games/rooftop-roast/) |
| **Sky Runner** | Đua xe | 3D | 9:16 Dọc | Game chạy làn ván bay 3D cyberpunk với xu & tăng tốc | [sky-runner](templates/games/sky-runner/) |
| **Skyline Courier** | Platformer | 3D | 16:9 Ngang | Parkour trên mái nhà 3D & đá tường trước đồng hồ 90 giây | [skyline-courier](templates/games/skyline-courier/) |
| **Slime Swell** | Thường | Tối giản | 9:16 Dọc | Đấu trường tăng trưởng nuốt thành phố trước ba slime đối thủ | [slime-swell](templates/games/slime-swell/) |
| **Sort Stack** | Thường | Tối giản | 9:16 Dọc | Game xếp hình logic phân loại vòng năm màn có hoàn tác | [sort-stack](templates/games/sort-stack/) |
| **Stack the Moon** | Thường | Tối giản | 16:9 Ngang | Game xếp tháp đài thiên văn dưới ánh trăng chỉ với một chạm | [stack-the-moon](templates/games/stack-the-moon/) |
| **Starlight Bastion** | Bắn súng | Voxel | 16:9 Ngang | Bảo vệ tinh thể năm đợt với nâng cấp roguelite | [starlight-bastion](templates/games/starlight-bastion/) |
| **Tidebreaker** | Đua xe | 3D | 16:9 Ngang | Đua ca nô tốc độ 3D qua quần đảo bão tố & nhảy sóng | [tidebreaker](templates/games/tidebreaker/) |
| **Tilt Temple** | Thường | 3D | 9:16 Dọc | Mê cung nổi 3D — nghiêng, thu thập chìa khóa, đến cổng dịch chuyển | [tilt-temple](templates/games/tilt-temple/) |

</details>

<a id="features"></a>

## ✨ Vì sao chọn OpenGame

### 1. Remix & Đổi phong cách trong một cú nhấp — Sức mạnh từ Game-as-Code

Xây dựng một game trau chuốt từ một prompt trống là điều khó với bất kỳ mô hình nào. OpenGame giải quyết việc này bằng cách tách **kỹ thuật game đã được kiểm chứng** khỏi **chủ đề, định hướng nghệ thuật và nội dung**:

- **Mọi game đều là mã nguồn sạch, có thể kiểm tra**: `index.html`, `logic.js` xác định, Three.js được đóng gói sẵn cho các tựa game 3D, cùng tài liệu thiết kế có cấu trúc (`design/plan.md`, `design/style.md`, `design/assets.csv`, `design/verification.md`).
- **Remix trong một cú nhấp**: Nhấp **Remix** trên bất kỳ mẫu nào trong số 25 mẫu trong Game Studio (hoặc yêu cầu agent của bạn phối lại) để fork một bản nháp thuộc sở hữu của bạn, có thể chỉnh sửa, với đầy đủ điều khiển, núm tinh chỉnh và hook kiểm thử tự động đã được nối sẵn.
- **Đổi phong cách thành bất kỳ vũ trụ nào**: Hoán đổi lớp trang trí thể loại, nhân vật, bảng màu, sprite, texture và âm nhạc mà không phá vỡ vật lý hay quy tắc thắng/thua — lý tưởng để lặp lại nhanh với các mô hình giá rẻ như **DeepSeek**, hoặc đẩy tham vọng 3D & shader đẳng cấp AAA với **Claude Fable 5.2**, **Opus**, **Codex** và **Gemini**.

**Thử các prompt này trong Agent đã kết nối của bạn:**

```text
# 1. Remix & Đổi phong cách trong một cú nhấp (tuyệt vời cho DeepSeek / các mô hình nhanh)
Use openmotion-game to remix the "Lantern Hop" template into a cyberpunk rain-city cat runner. Keep the double-jump physics and endless scoring loop, replace the fox and lanterns with a neon cyber-cat and holo-batteries, generate new key art and synthwave BGM, then validate, playtest, and capture a fresh cover.
```

```text
# 2. Xây dựng Quảng cáo chơi được 9:16 sẵn sàng cho chiến dịch di động
Use openmotion-game to create a portrait 9:16 playable ad (playableAd: true) for a medieval tower-defense mobile game: instant first-frame interaction with a hand tutorial, a 25-second escalating wave battle, and an end card with an App Store / Google Play CTA. Validate, simulate, playtest at 390x844, and bundle as a single-file HTML.
```

```text
# 3. Game 3D nguyên bản từ đầu (tuyệt vời cho Claude Fable 5.2 / Opus / Codex / Gemini)
Use openmotion-game to create a 3D wuxia boss-duel game (style: "3d") set on a misty bamboo cliff at dusk. Include parry timing, dodge i-frames, stamina management, and two boss phases. Run 3-tier simulation, headless Chromium playtest, capture a 1280x720 cover, and record a gameplay trailer.
```

<a id="model-wall"></a>

### 2. Tạo game đa phương thức full-stack (BYOK)

Một game thật cần nhiều hơn code — nó cần key art, sprite nhân vật, texture 3D liền mạch, vòng lặp âm nhạc, lời thoại và hiệu ứng âm thanh sắc nét. **Model Gateway** của OpenGame nối việc tạo nội dung đa phương thức trực tiếp vào dự án game, đồng thời giữ API key của bạn ở cục bộ và tách biệt khỏi mã nguồn game.

<p>
  <img src="docs/readme/opengame/models/gpt-image.svg" width="148" alt="GPT Image">
  <img src="docs/readme/opengame/models/seedream.svg" width="148" alt="Seedream">
  <img src="docs/readme/models/nano-banana.svg" width="148" alt="Nano Banana 2">
  <img src="docs/readme/models/flux.svg" width="148" alt="FLUX">
  <img src="docs/readme/models/codex.svg" width="148" alt="Codex Image"><br>
  <img src="docs/readme/models/seedance.svg" width="148" alt="Seedance">
  <img src="docs/readme/models/wan.svg" width="148" alt="Wan">
  <img src="docs/readme/models/suno.svg" width="148" alt="Suno">
  <img src="docs/readme/models/elevenlabs.svg" width="148" alt="ElevenLabs">
  <img src="docs/readme/opengame/models/byteplus.svg" width="148" alt="BytePlus Voice">
</p>

| Lớp tài nguyên game | Mô hình được khuyến nghị (khi được cấu hình trong Model Gateway) | Dự phòng không cần key / tích hợp sẵn |
| --- | --- | --- |
| **🖼️ Key art, chân dung, sprite & texture** | `GPT Image 2.6` (chỉnh sửa & PNG trong suốt), `Seedream 5.5` / `5.0 Flash`, `Nano Banana 2`, `FLUX`, `Codex Image` | Sprite Canvas/SVG theo thủ tục sắc nét & texture theo thủ tục |
| **🎵 Nhạc nền (menu, màn, trùm)** | `ElevenLabs Music v2` (vòng lặp `no vocals`), `Suno v4` | Nhạc nền tổng hợp bằng Web Audio theo thủ tục |
| **🎙️ Giọng nhân vật & lời dẫn** | `ElevenLabs v3` (tiếng Anh & đa ngôn ngữ), `BytePlus TTS 2` (tiếng Trung), `Kokoro` | Chú thích hội thoại phong cách & giao diện phụ đề |
| **🎬 Đoạn cắt cảnh mở đầu & clip chuyển động** | `Wan 2.7`, `Seedance 2.5` (clip I2V ngắn) | Camera mở đầu hoạt họa trong engine & chuỗi tiêu đề |
| **🔊 SFX tác động (đánh, nhảy, xu, giao diện)** | Tổng hợp trực tiếp trong code game qua Web Audio API | Tương tự (độ trễ bằng không, không tệp bên ngoài) |
| **🧊 Cảnh & mô hình 3D** | **Three.js** đóng gói sẵn + bộ kit CC0 đi kèm + khe gateway 3D dự trữ (tự động phát hiện khi kết nối) | Hình học, ánh sáng & shader Three.js theo thủ tục |

> OpenGame không thu phí đăng ký phần mềm cho ngăn xếp mã nguồn mở cục bộ. Dùng key nhà cung cấp của riêng bạn trong **Model Settings**, kết nối [OpenDesign Go](https://go.open-design.ai/?utm_source=github&utm_medium=referral&utm_campaign=opengame&utm_content=readme_vi) để truy cập đa mô hình hợp nhất, hoặc xây dựng game 100% tạo bằng code với chi phí API bằng không. [Danh mục mô hình](gateway/catalog.ts) · [Cài đặt nhà cung cấp](docs/model-gateway.md)

### 3. QA game tự động, Mô phỏng cân bằng & Trailer tự động

Agent không nên chỉ xuất code rồi hy vọng nó chạy. OpenGame thực thi một vòng lặp kiểm chứng kỹ thuật tự động trước khi đánh dấu bất kỳ game nào là **sẵn sàng**:

1. **Kiểm chứng logic tĩnh & 50 tick (`openmotion_game_validate`)** — Kiểm chứng `index.html`, chính sách tài nguyên/CDN được phép, các export xác định bắt buộc, và chạy kiểm thử khói 50 tick (`< 5 ms` mỗi tick).
2. **Mô phỏng cân bằng xác định 3 tầng (`openmotion_game_simulate`)** — Thực thi các tuyến headless có giới hạn mà không cần trình duyệt để kiểm chứng rằng một tuyến `reference` khéo léo đạt được cột mốc thắng thật, một tuyến yếu suy giảm gặp khó khăn, và một người chơi `idle` thua một cách sạch sẽ (`< 2500` tick).
3. **Chơi thử bằng Chromium headless (`openmotion_game_playtest`)** — Điều khiển điều khiển bàn phím/chuột/cảm ứng thật trên 1–4 client, kiểm tra độ phản hồi 3C, tính toàn vẹn bố cục di động `390×844`, tải URL phương tiện, và không có lỗi console/mạng.
4. **Chụp ảnh bìa chỉ từ game (`openmotion_game_capture_cover`)** — Chụp một PNG `1280×720` sạch trực tiếp từ canvas game trong Chrome headless cô lập.
5. **Trailer lối chơi tự động (`openmotion_game_trailer`)** — Ghi ba clip lối chơi headless thật dài 5 giây ở `1280×720`, dựng thành trailer có thể chỉnh sửa dài ~19 giây gồm tiêu đề + điểm nhấn + Play Now, và kết xuất một MP4 sẵn sàng cho ra mắt trên mạng xã hội.

<a id="publish-monetize"></a>

## 🚀 Phân phối & Kiếm tiền trọn gói từ đầu đến cuối

Biến nguyên mẫu chơi được thành doanh thu thật — dù qua **TapTap**, **CrazyGames**, **WeChat / Douyin / QQ Mini Games**, **Xiaohongshu**, **Telegram**, **itch.io**, hay **9 mạng quảng cáo chơi được trên di động** để thu hút người dùng. OpenGame được xây dựng để đưa nhà sáng tạo độc lập từ một prompt đến **game $100K** đầu tiên của họ.

| Giai đoạn | Có sẵn hôm nay | Lộ trình (Đang tiến hành) |
| --- | --- | --- |
| **Chơi & Danh mục cục bộ** | Phát hành thẳng vào chợ OpenGame Studio cục bộ của bạn (`opendesign_publish target="local_market"`) với theo dõi lượt chơi, yêu thích và Remix 1 cú nhấp | **Top 100 mẫu minigame sinh lời** được tuyển chọn theo thể loại & cơ chế doanh thu để phối lại tức thì |
| **Chia sẻ web tức thì** | Gói tĩnh một cú nhấp & liên kết chia sẻ web trực tiếp qua OpenDesign Cloud (`opendesign_publish target="cloud_web"`), viết lại URL phương tiện cục bộ và nén tài nguyên tự động | Tên miền tùy chỉnh & thẻ widget game có thể nhúng |
| **Quảng cáo chơi được trên di động (9 mạng)** | **Chế độ Quảng cáo chơi được 9:16** tích hợp sẵn (`playableAd: true`) + **9 ô mạng quảng cáo** ngay trong bảng Phát hành (**MRAID**, **AppLovin**, **Google Ads**, **Unity**, **Meta**, **TikTok / Pangle**, **Mintegral**, **Moloco**, **Liftoff**): chọn một mạng, nhập liên kết cửa hàng, xuất gói HTML hoặc Zip một tệp tuân thủ thông số với CTA cửa hàng & kiểm tra kích thước đúng, cùng liên kết bảng điều khiển trực tiếp cho cả 8 mạng quảng cáo được nêu tên (và thông số MRAID cho các bảng điều khiển MRAID chung) | Xuất hàng loạt đa mạng & biến thể sáng tạo A/B tự động |
| **TapTap (CLI do Agent hướng dẫn)** | Nhấp **TapTap** trong bảng Phát hành để bàn giao cho Agent của bạn qua **`@taptap/cli`** chính thức ([hướng dẫn](skills/openmotion-game/references/taptap-h5-publish.md)): tự cài CLI nếu thiếu → gửi liên kết đăng nhập để người dùng cấp quyền → tạo game → dựng & kiểm tra trước zip H5 (tạm dừng để tư vấn nén tài nguyên nếu bản xuất vượt 64 MiB) → tải lên & gắn gói chính → tải biểu tượng 512×512, hình quảng bá 1920×1080 & siêu dữ liệu cửa hàng → tự chụp 3 ảnh chụp màn hình lối chơi đúng hướng gốc qua một lần chơi thử không giao diện (`1280×720` ngang hoặc `720×1280` dọc) và đề nghị biến chúng thành ảnh chụp cửa hàng có chú thích và hình ảnh chính 16:9 bằng Agent của chính người dùng hoặc tạo hình ảnh OpenDesign. Thỏa thuận, điều kiện & gửi xét duyệt cuối cùng thuộc về người dùng | Kiểm tra sẵn sàng xét duyệt mở rộng |
| **Nền tảng game & Minigame (9 mục tiêu)** | Bảng Phát hành game thống nhất với **9 nền tảng game** — đóng gói & kiểm tra trước tự động cho **WeChat Mini Games** (trình hướng dẫn 3 bước với xem trước QR & tải lên), **TapTap** (zip H5 + Agent hướng dẫn qua CLI chính thức), **CrazyGames** (đóng gói Basic Launch & SDK v3 Full Launch, kiểm tra trước & tự động hóa Developer Portal do Agent hướng dẫn; [hướng dẫn](skills/openmotion-game/references/crazygames-publish.md)), **Xiaohongshu**, **Douyin Interactive Space** và **itch.io**; luồng DevTools/bảng điều khiển có hướng dẫn cho **Douyin Mini Games** và **QQ Mini Games**; và **Telegram** (phát hành liên kết web OpenDesign và gắn qua BotFather) — cùng trailer lối chơi MP4 được ghi | Đóng gói tự động & phát hành do Agent hướng dẫn sâu hơn cho Douyin Mini Games, QQ Mini Games, WeChat & các cổng web toàn cầu bổ sung (Poki) |
| **Sân chơi game AI** | Chơi thử đơn cục bộ & theo phòng hiện có | **Đấu trường game trực tiếp đa mô hình** — cho nhiều LLM tiên tiến đối đầu nhau bên trong game trực tiếp theo thời gian thực |

<a id="technical-guide"></a>

## 🛠️ Cài đặt & Công cụ MCP

<a id="agent-setup"></a> <a id="choose-agent"></a>

### Kết nối Agent cục bộ của bạn

Chọn agent của bạn để kết nối máy chủ MCP OpenGame cục bộ và các Skill:

<p>
  <a href="#deepseek-setup"><img src="docs/readme/agents/deepseek-badge.svg" width="144" height="34" alt="DeepSeek TUI / Harness" /></a>
  <a href="#claude-setup"><img src="docs/readme/agents/claude-code-badge.svg" width="144" height="34" alt="Claude Code" /></a>
  <a href="#codex-setup"><img src="docs/readme/agents/codex-badge.svg" width="144" height="34" alt="Codex CLI" /></a>
  <a href="#workbuddy-setup"><img src="docs/readme/agents/workbuddy-badge.svg" width="144" height="34" alt="WorkBuddy" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/opencode-badge.svg" width="144" height="34" alt="OpenCode" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/hermes-badge.svg" width="144" height="34" alt="Hermes" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/antigravity-badge.svg" width="144" height="34" alt="Antigravity" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/gemini-badge.svg" width="144" height="34" alt="Gemini CLI" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/grok-build-badge.svg" width="144" height="34" alt="Grok Build" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/kimi-badge.svg" width="144" height="34" alt="Kimi CLI" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/cursor-badge.svg" width="144" height="34" alt="Cursor Agent" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/qwen-badge.svg" width="144" height="34" alt="Qwen Code" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/qoder-badge.svg" width="144" height="34" alt="Qoder CLI" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/copilot-badge.svg" width="144" height="34" alt="GitHub Copilot" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/pi-badge.svg" width="144" height="34" alt="Pi" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/kiro-badge.svg" width="144" height="34" alt="Kiro CLI" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/kilo-badge.svg" width="144" height="34" alt="Kilo" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/vibe-badge.svg" width="144" height="34" alt="Mistral Vibe" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/reasonix-badge.svg" width="144" height="34" alt="Reasonix" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/aider-badge.svg" width="144" height="34" alt="Aider" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/devin-badge.svg" width="144" height="34" alt="Devin" /></a>
  <a href="#manual-mcp"><img src="docs/readme/agents/trae-badge.svg" width="144" height="34" alt="Trae CLI" /></a>
</p>

- <a id="deepseek-setup"></a>**DeepSeek TUI / Harness** · Cài đặt skill `openmotion-game` và kết nối các công cụ MCP cục bộ qua cấu hình Cordis, hoặc chạy `node integrations/dsh/install.ts` từ bản checkout. [Hướng dẫn DeepSeek Harness](docs/agent-adapters.md#deepseek-harness)
- <a id="claude-setup"></a>**Claude Code** · Thêm mục MCP stdio bên dưới, cài đặt skill `openmotion-game`, và chạy `/mcp` để kiểm chứng các công cụ đang hoạt động.
- <a id="codex-setup"></a>**Codex CLI** · Chạy `bash scripts/install-motion.command` từ bản checkout để đăng ký plugin và máy chủ MCP cục bộ tự động.
- <a id="workbuddy-setup"></a>**WorkBuddy** · Nhập connector hoặc dán cấu hình `mcp.json` bên dưới. [Hướng dẫn WorkBuddy](docs/agent-adapters.md#workbuddy)

<a id="manual-mcp"></a>

#### Cấu hình MCP stdio thủ công (hoạt động trong mọi MCP client)

```json
{
  "mcpServers": {
    "openmotion": {
      "command": "/absolute/path/to/node",
      "args": ["--experimental-strip-types", "/absolute/path/to/opengame/mcp.ts"],
      "env": {
        "APP_DATA_DIR": "/absolute/path/to/opengame-data"
      }
    }
  }
}
```

> Giữ `APP_DATA_DIR` bên ngoài bản checkout git để game, tài nguyên được tạo và key nhà cung cấp của bạn luôn tách biệt sạch sẽ khỏi các bản cập nhật kho chứa. Bản checkout mã nguồn mặc định dùng **OpenDesign Kernel v2** 15 công cụ thống nhất (`opendesign_*`, khớp `/mcp` và `openmotion setup`), đồng thời vẫn chấp nhận các lệnh gọi `openmotion_*` cũ phía máy chủ; chỉ đặt `"OPENDESIGN_MCP_KERNEL": "legacy"` trong `env` nếu một ứng dụng khách cũ yêu cầu tên công cụ cũ trong `tools/list`. Xem [hướng dẫn cài đặt đầy đủ](docs/opengame-setup.md) và [tài liệu tham khảo kiến trúc](docs/opengame-architecture.md).

### 12 công cụ MCP chuyên dụng cho game

OpenGame cung cấp một bề mặt công cụ kỹ thuật game hoàn chỉnh qua MCP stdio cục bộ (dùng namespace chung `openmotion_game_*` để các host và adapter hiện có luôn tương thích 100%):

| Công cụ MCP | Mục đích |
| --- | --- |
| `openmotion_game_create` | Tạo bản nháp game mới (2D, 3D với Three.js đóng gói sẵn, hoặc `playableAd` 9:16) và trả về bản brief agent hoàn chỉnh |
| `openmotion_game_get` | Đọc thẻ game, trạng thái vòng đời và danh mục tệp đầy đủ |
| `openmotion_game_read_file` | Đọc bất kỳ tệp mã nguồn hoặc thiết kế nào bên trong dự án game |
| `openmotion_game_write_files` | Ghi hàng loạt mã nguồn và tệp thiết kế game mạch lạc (tối đa 100 tệp văn bản / 8 MiB cho mỗi game thuộc sở hữu) |
| `openmotion_game_update_meta` | Hợp nhất tiêu đề, mô tả, điều khiển, đường dẫn ảnh bìa và siêu dữ liệu bản địa hóa (`zh-CN`, v.v.) |
| `openmotion_game_validate` | Kiểm tra `index.html`, chính sách CDN, export logic xác định, và chạy kiểm thử khói 50 tick |
| `openmotion_game_simulate` | Chạy mô phỏng headless xác định 3 tầng có giới hạn (`reference` thắng / yếu / `idle` thua) |
| `openmotion_game_playtest` | Khởi chạy Chrome headless cô lập (1–4 client) để kiểm thử điều khiển nhập thật, bố cục `390×844`, và độ sạch của console |
| `openmotion_game_capture_cover` | Chụp một PNG `1280×720` sạch trực tiếp từ canvas game vào `assets/cover.png` |
| `openmotion_game_trailer` | Ghi clip lối chơi headless thật và kết xuất trailer MP4 có thể chỉnh sửa dài ~19 giây |
| `openmotion_game_set_status` | Chuyển trạng thái vòng đời (`building`, `ready`, `failed`) |
| `openmotion_game_publish` | Kiểm chứng lại và phát hành game vào danh mục Game Studio cục bộ |

Cùng với **`openmotion_media_use`** (khám phá & kiểm tra các mô hình đa phương thức BYOK đã cấu hình) và **`openmotion_assets_use`** (tạo hình ảnh/âm nhạc/giọng nói/video và chạy `action: "web_publish"` cho liên kết chia sẻ đám mây một cú nhấp). [Hợp đồng MCP đầy đủ](docs/mcp-phase1-tools.md)

### Skill kỹ thuật game & 18 sổ tay tham khảo

Mọi agent đã kết nối đều có thể đọc [`skills/openmotion-game/SKILL.md`](skills/openmotion-game/SKILL.md) (hoặc `openmotion://workflow/game/start` qua MCP resources) cùng với 18 sổ tay kỹ thuật chuyên sâu:

| Lĩnh vực | Hướng dẫn tham khảo |
| --- | --- |
| **Thiết kế & Cấu trúc game** | [Brief Standard](skills/openmotion-game/references/game-brief.md) · [Genres & Core Loops](skills/openmotion-game/references/game-genres.md) · [Design System](skills/openmotion-game/references/game-design-system.md) · [Reference Lookup](skills/openmotion-game/references/game-lookup.md) |
| **3C, Điều khiển & Cảm giác game** | [3C Modules](skills/openmotion-game/references/game-3c-modules.md) · [Game Feel & Craft](skills/openmotion-game/references/game-feel-craft.md) · [Production Flow](skills/openmotion-game/references/game-flow.md) |
| **Hình ảnh, 2D/3D & Âm thanh** | [Stylization](skills/openmotion-game/references/game-stylization.md) · [Textures](skills/openmotion-game/references/game-textures.md) · [2D Animation](skills/openmotion-game/references/game-2d-animation.md) · [3D Animation](skills/openmotion-game/references/game-3d-animation.md) · [Procedural Motion](skills/openmotion-game/references/game-procedural-animation.md) · [Audio & Web Audio](skills/openmotion-game/references/game-audio.md) |
| **Quảng cáo chơi được & Cổng chất lượng** | [Playable Ad Spec](skills/openmotion-game/references/game-playable-ad.md) · [Quality Gates](skills/openmotion-game/references/game-gates.md) · [Review Rubric](skills/openmotion-game/references/review-rubric.md) |

### Ngăn xếp công nghệ & Bản đồ mã nguồn

| Lớp | Công nghệ | Điểm đầu vào |
| --- | --- | --- |
| **Giao diện OpenGame Studio** | React 19, TypeScript 5.9, Vite 6, Tailwind CSS 4, Zustand | [GameStudio.tsx](studio/src/motion/game/GameStudio.tsx) · [gameCatalog.ts](studio/src/motion/game/gameCatalog.ts) |
| **Runtime game & QA** | Node.js, native HTTP, Puppeteer Core / Chrome, trình mô phỏng xác định | [game-projects.ts](game-projects.ts) · [shared/game-contract.ts](shared/game-contract.ts) · [server.ts](server.ts) |
| **MCP & Skill Agent** | Máy chủ MCP stdio cục bộ, Skill đầu vào `opengame`, quy trình `openmotion-game` & 18 sổ tay | [mcp.ts](mcp.ts) · [skills/opengame/SKILL.md](skills/opengame/SKILL.md) · [skills/openmotion-game/](skills/openmotion-game/) |
| **Gateway đa phương thức** | Khám phá mô hình BYOK, thăm dò công việc, thư viện tài nguyên & phát hành web | [gateway/service.ts](gateway/service.ts) · [gateway/catalog.ts](gateway/catalog.ts) · [docs/assets.md](docs/assets.md) |
| **Mẫu chơi được** | 25 game HTML5 / Canvas / Three.js độc lập với ảnh bìa & siêu dữ liệu | [templates/games/](templates/games/) |
| **Quy trình trailer** | Chụp lối chơi headless + dựng HTML + export MP4 bằng FFmpeg | [docs/usage.md](docs/usage.md) · [scripts/verify-export.ts](scripts/verify-export.ts) |

<a id="community"></a>

## 🤝 Cùng nhau xây dựng game

Chia sẻ một mẫu game chơi được, một bộ kit thể loại minigame có thể phối lại, một hướng dẫn phong cách nghệ thuật, một script phát hành nền tảng (WeChat / Douyin / TikTok / itch.io), hoặc một cải tiến cho Game Studio.

| Đóng góp | Cần bao gồm những gì |
| --- | --- |
| **Một mẫu game chơi được** | Thư mục độc lập dưới `templates/games/<id>/` với `index.html`, `game.json`, `cover.webp`, và `DESIGN.md` tùy chọn |
| **Một công thức thể loại hoặc quảng cáo chơi được** | Quy tắc 3C rõ ràng, bất biến cân bằng, và ghi chú kiểm chứng tham khảo |
| **Adapter phát hành nền tảng** | Script đóng gói, trình tạo manifest, hoặc danh sách kiểm tra nộp bài cho minigame & cổng web |
| **Tích hợp Agent & mô hình** | Adapter cài đặt host hoặc hỗ trợ nhà cung cấp đa phương thức BYOK |

[Đóng góp](CONTRIBUTING.vi.md) · [Hướng dẫn kho chứa](AGENTS.md) · [Báo cáo vấn đề](https://github.com/nexu-io/opengame/issues)

<a id="acknowledgements"></a>

## 🙏 Lời cảm ơn & Ghi nhận mã nguồn mở

OpenGame được xây dựng trên và lấy cảm hứng từ cộng đồng game mã nguồn mở, công cụ sáng tạo và AI agent.

### Nền tảng cốt lõi & Nguồn cảm hứng lớn

| Dự án | Giấy phép | Cách OpenGame xây dựng trên / tham khảo nó |
| --- | --- | --- |
| **[Higgsfield AI Skills](https://github.com/higgsfield-ai/skills)** | MIT | Nguồn của một số sổ tay chế tác game được chuyển đổi và điều chỉnh dưới [skills/openmotion-game/](skills/openmotion-game/) ([PROVENANCE.md](skills/openmotion-game/PROVENANCE.md) · [LICENSE-HIGGSFIELD](skills/openmotion-game/LICENSE-HIGGSFIELD)) |
| **[HeyGen Hyperframes](https://github.com/heygen-com/hyperframes)** | Apache-2.0 | Nền tảng trình chỉnh sửa Studio thượng nguồn ([studio/LICENSE](studio/LICENSE)) và engine dựng trailer lối chơi tự động & kết xuất MP4 |
| **[DSH Game Studio](https://github.com/ZSeven-W/dsh-game-studio)** & **[dsh-games](https://github.com/finiking/dsh-games)** (bởi [@FiniYang](https://x.com/FiniYang)) | Mã nguồn mở | Nguồn cảm hứng và tham khảo mã nguồn mở ban đầu cho quy trình tạo game gốc AI của DeepSeek Harness (DSH), chơi thử tự động và tường game chơi được |
| **[OpenDesign](https://github.com/nexu-io/open-design)** & **[OpenMotion](https://github.com/nexu-io/openmotion)** | Apache-2.0 | Hệ thống thiết kế mã nguồn mở dùng chung, Model Gateway đa phương thức, kiến trúc không gian làm việc và hợp đồng công cụ MCP |
| **[Three.js](https://github.com/mrdoob/three.js)** | MIT | Engine kết xuất 3D ngoại tuyến được đóng gói sẵn và trình tải mô hình/bộ xương, sức mạnh cho các mẫu 3D và game 3D do agent xây dựng ([LICENSE-three.txt](templates/game-kits/vendor/LICENSE-three.txt)) |
| **[KayKit Adventurers Character Pack](https://www.kaylousberg.com/)** (bởi Kay Lousberg) | CC0 | Nhân vật 3D đã gắn xương ngoại tuyến đi kèm (Mage & Knight) dưới [templates/game-kits/characters/](templates/game-kits/characters/) ([LICENSE-KayKit.txt](templates/game-kits/characters/LICENSE-KayKit.txt)) |
| **[Cocos Creator / Cocos Engine](https://github.com/cocos/cocos-engine)** | MIT | Runtime engine game mã nguồn mở, sức mạnh cho các mẫu minigame chơi được ngoại tuyến |
| **[Model Context Protocol (MCP) SDK](https://github.com/modelcontextprotocol/typescript-sdk)** & **[Vercel Skills CLI](https://github.com/vercel-labs/skills)** | MIT / Apache-2.0 | Giao thức chuẩn để kết nối 22 AI agent cục bộ và phân phối Skill nhẹ |

Chúng tôi cũng cảm ơn hệ sinh thái mã nguồn mở rộng lớn hơn đang vận hành ngăn xếp của chúng tôi: **Puppeteer & Chrome for Testing**, **FFmpeg**, **Dockview**, **CodeMirror 6**, **Lexical**, **React**, **Vite**, **Tailwind CSS**, **Zustand**, **Electron**, **GSAP**, **DiceBear** (phong cách avatar Micah, CC BY 4.0, [ghi nhận](studio/skill-cover-attribution.md)), và các phông chữ mã nguồn mở (**Albert Sans**, **IBM Plex Mono**, **Instrument Serif**, SIL OFL 1.1).

### Ghi nhận trưng bày game cộng đồng

Đặc biệt cảm ơn các nhà sáng tạo có game trình duyệt AI được chia sẻ công khai được giới thiệu dưới dạng liên kết cảm hứng trong Game Studio (nhấp vào bất kỳ ô nào để thăm bài đăng gốc của nhà sáng tạo):

<p>
  <a href="https://x.com/felixrieseberg/status/2119925633564463609" title="Saltline by @felixrieseberg"><img src="studio/src/motion/game/community/saltline.webp" width="56" height="56" alt="Saltline (@felixrieseberg)" /></a>
  <a href="https://x.com/Saccc_c/status/2109962425512734739" title="The Little Prince: Star Journey by @Saccc_c"><img src="studio/src/motion/game/community/little-prince.webp" width="56" height="56" alt="The Little Prince: Star Journey (@Saccc_c)" /></a>
  <a href="https://x.com/Rubzem/status/2104253584737230926" title="Sky Reach by @jonesiller"><img src="studio/src/motion/game/community/sky-reach.webp" width="56" height="56" alt="Sky Reach (@jonesiller)" /></a>
  <a href="https://x.com/edwinarbus/status/2102463453176979794" title="Antikythera Dive by @edwinarbus"><img src="studio/src/motion/game/community/shipwreck.webp" width="56" height="56" alt="Antikythera Dive (@edwinarbus)" /></a>
  <a href="https://x.com/bridgemindai/status/2102451997395866021" title="Turbo Kart Rally by @bridgemindai"><img src="studio/src/motion/game/community/turbo-kart.webp" width="56" height="56" alt="Turbo Kart Rally (@bridgemindai)" /></a>
  <a href="https://x.com/BubuStd/status/2102991290568954264" title="Voxel Musou by @BubuStd"><img src="studio/src/motion/game/community/voxel-musou.webp" width="56" height="56" alt="Voxel Musou (@BubuStd)" /></a>
  <a href="https://x.com/ebbyamir/status/2120284261089673376" title="Starry Nightrider by @ebbyamir"><img src="studio/src/motion/game/community/starry-nightrider.webp" width="56" height="56" alt="Starry Nightrider (@ebbyamir)" /></a>
  <a href="https://x.com/ViktorKav/status/2122647483281015155" title="Uno com Escada by @ViktorKav"><img src="studio/src/motion/game/community/uno-com-escada.webp" width="56" height="56" alt="Uno com Escada (@ViktorKav)" /></a>
  <a href="https://x.com/kevin_t_ngo/status/2119868968307695818" title="What the Water Keeps by @kevin_t_ngo"><img src="studio/src/motion/game/community/what-the-water-keeps.webp" width="56" height="56" alt="What the Water Keeps (@kevin_t_ngo)" /></a>
  <a href="https://x.com/kevin_t_ngo/status/2120238844754923874" title="Evensong by @kevin_t_ngo"><img src="studio/src/motion/game/community/evensong.webp" width="56" height="56" alt="Evensong (@kevin_t_ngo)" /></a>
  <a href="https://x.com/mattshumer_/status/2119877065701036047" title="Mirror Earth by @mattshumer_"><img src="studio/src/motion/game/community/mirror-earth.webp" width="56" height="56" alt="Mirror Earth (@mattshumer_)" /></a>
  <a href="https://x.com/photonstorm/status/2120330010112434313" title="Tennis (Go Wild) by @photonstorm"><img src="studio/src/motion/game/community/tennis-go-wild.webp" width="56" height="56" alt="Tennis (Go Wild) (@photonstorm)" /></a>
  <a href="https://x.com/op7418/status/2120694045299327187" title="Mist-Locked Mountain Gate by @op7418"><img src="studio/src/motion/game/community/mist-locked-mountain-gate.webp" width="56" height="56" alt="Mist-Locked Mountain Gate (@op7418)" /></a>
  <a href="https://x.com/__morse/status/2122013410309153042" title="omw: Castle Valley by @__morse"><img src="studio/src/motion/game/community/omw-castle-valley.webp" width="56" height="56" alt="omw: Castle Valley (@__morse)" /></a>
  <a href="https://x.com/loktar00/status/2120192761542615271" title="LANTERNFALL by @loktar00"><img src="studio/src/motion/game/community/lanternfall.webp" width="56" height="56" alt="LANTERNFALL (@loktar00)" /></a>
  <a href="https://x.com/Andrew_Blumson/status/2120599812512833557" title="MAAD MAXXING by @Andrew_Blumson"><img src="studio/src/motion/game/community/maad-maxxing.webp" width="56" height="56" alt="MAAD MAXXING (@Andrew_Blumson)" /></a>
  <a href="https://x.com/kevin_t_ngo/status/2119900487688622171" title="Gilt &amp; Gutter by @kevin_t_ngo"><img src="studio/src/motion/game/community/gilt-and-gutter.webp" width="56" height="56" alt="Gilt &amp; Gutter (@kevin_t_ngo)" /></a>
  <a href="https://x.com/xikhar/status/2122682962647122403" title="Papertrails by @xikhar"><img src="studio/src/motion/game/community/papertrails.webp" width="56" height="56" alt="Papertrails (@xikhar)" /></a>
  <a href="https://x.com/AravSrinivas/status/2122338465648103676" title="VICE '86 by @AravSrinivas"><img src="studio/src/motion/game/community/vice-86.webp" width="56" height="56" alt="VICE '86 (@AravSrinivas)" /></a>
  <a href="https://x.com/FuSheng_0306/status/2121237878097207583" title="Starfall by @FuSheng_0306"><img src="studio/src/motion/game/community/starfall-moba.webp" width="56" height="56" alt="Starfall (@FuSheng_0306)" /></a>
  <a href="https://x.com/aniketjart/status/2121793239175119279" title="Goku: Four-Star Road by @aniketjart"><img src="studio/src/motion/game/community/goku-four-star-road.webp" width="56" height="56" alt="Goku: Four-Star Road (@aniketjart)" /></a>
  <a href="https://x.com/noclipepe/status/2119728047754547326" title="Rug Racers by @noclipepe"><img src="studio/src/motion/game/community/rug-racers.webp" width="56" height="56" alt="Rug Racers (@noclipepe)" /></a>
  <a href="https://x.com/noclipepe/status/2119927838321328577" title="Dino Run: Locked In by @noclipepe"><img src="studio/src/motion/game/community/rambo-dino.webp" width="56" height="56" alt="Dino Run: Locked In (@noclipepe)" /></a>
  <a href="https://x.com/AravSrinivas/status/2122713692324384793" title="HADAL by @AravSrinivas"><img src="studio/src/motion/game/community/hadal.webp" width="56" height="56" alt="HADAL (@AravSrinivas)" /></a>
  <a href="https://x.com/emollick/status/2119876449494540554" title="I Would Have Gotten Away With It by @emollick"><img src="studio/src/motion/game/community/i-would-have-gotten-away.webp" width="56" height="56" alt="I Would Have Gotten Away With It (@emollick)" /></a>
  <a href="https://x.com/petergyang/status/2119901658394358005" title="Turbo Tails by @petergyang"><img src="studio/src/motion/game/community/turbo-tails.webp" width="56" height="56" alt="Turbo Tails (@petergyang)" /></a>
</p>

> **Lưu ý:** Các game cộng đồng liên kết trực tiếp đến trang gốc của nhà sáng tạo và vẫn là tài sản duy nhất của tác giả tương ứng — không có mã nguồn bên thứ ba nào bị sao chép. Nếu bạn là nhà sáng tạo và muốn tác phẩm của mình được cập nhật, ghi nhận khác đi, hoặc gỡ bỏ, vui lòng [mở một issue](https://github.com/nexu-io/opengame/issues) và chúng tôi sẽ xử lý kịp thời.

## Những người đóng góp

Cảm ơn tất cả mọi người đã tham gia — code, mẫu game, kỹ năng, tài liệu, phản hồi và issue.

<a href="https://github.com/nexu-io/opengame/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=nexu-io/opengame&amp;max=500&amp;columns=20&amp;anon=1" alt="Những người đóng góp cho OpenGame" />
</a>

## Lịch sử Star

<a href="https://www.star-history.com/#nexu-io/opengame&amp;Date">
  <picture>
    <source srcset="https://raw.githubusercontent.com/nexu-io/opengame/readme-charts/star-history.svg" />
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=nexu-io%2Fopengame&amp;type=Date&amp;theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=nexu-io%2Fopengame&amp;type=Date" />
    <img alt="Lịch sử Star của OpenGame" src="https://api.star-history.com/svg?repos=nexu-io%2Fopengame&amp;type=Date" />
  </picture>
</a>
