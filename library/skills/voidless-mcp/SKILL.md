---
name: voidless-mcp
description: >-
  Connect coding and game agents to the Voidless hosted MCP server (`https://mcp.voidless.dev/mcp`) or local stdio package (`voidless-mcp`) to generate pixel-art and painted sprites, 8-way rotations, animation sets, tilesets, SFX, music, and 3D GLB assets, plus 19 free zero-credit sprite-sheet and procedural Monarch tools.
---

# Voidless MCP · Game Assets & Free Sprite Tools

This library Skill documents how to connect an MCP-capable agent to [Voidless](https://voidless.dev) for game asset creation and sprite processing. It adds agent workflow guidance only; it registers no runtime code or built-in gateway adapter in OpenGame.

## Connection

- **Hosted Streamable HTTP (recommended, free accounts supported via OAuth):**
  - Endpoint: `https://mcp.voidless.dev/mcp`
  - Setup guide: `https://voidless.dev/mcp`
  - Claude Code CLI:
    ```bash
    claude mcp add --transport http voidless https://mcp.voidless.dev/mcp
    ```
  - Or paste `https://mcp.voidless.dev/mcp` as a custom remote MCP connector in Cursor, VS Code, or ChatGPT developer mode.
- **Local stdio (npm package, requires a Voidless+ `VOIDLESS_API_KEY`):**
  ```json
  {
    "mcpServers": {
      "voidless": {
        "command": "npx",
        "args": ["-y", "voidless-mcp"],
        "env": { "VOIDLESS_API_KEY": "void_..." }
      }
    }
  }
  ```

Source: https://github.com/voidless-03/voidless-mcp

## Available Tool Surface (52 Hosted Tools)

- **19 free zero-credit tools:** sprite-sheet slicing and packing, pixel-art rotation (`rotate_pixel_art`), palette extraction (`extract_palette`), color reduction (`reduce_colors`), pixel-art downscaling (`downscale_pixel_art`), VFX generation (`generate_vfx`), Voidless Monarch procedural sound effects (`generate_sound`, 114 WAV presets), Voidless Monarch music loops/stingers (`compose_music`, WAV and MIDI), and `free` procedural pixel/3D assets via `generate_image` (`model: "free"`).
- **33 account tools:** character and prop sprites, 8-way rotations, animation sets, tilesets, audio/SFX/music, 3D GLB generation, rigging, UV reskinning, `upload_3d_model`, `list_styles`, and library access.

## Cost & Consent Guardrails

- Start with the 19 free zero-credit tools and `model: "free"` (Voidless Monarch procedural assets) when blocking out scenes or testing layouts.
- Always ask the user for explicit approval before calling credit-spending generation tools.
- Never embed or commit a `VOIDLESS_API_KEY` (`void_...`) in repository files.

## Links

- Website: https://voidless.dev
- MCP setup: https://voidless.dev/mcp
- Source repo: https://github.com/voidless-03/voidless-mcp
- Terms: https://voidless.dev/terms-of-service
- Privacy: https://voidless.dev/privacy-policy
