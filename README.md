# sprite-atlas-forge

[![CI](https://github.com/AI-GrandFather/sprite-atlas-forge/actions/workflows/ci.yml/badge.svg)](https://github.com/AI-GrandFather/sprite-atlas-forge/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-blue)](./package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](./LICENSE)

Zero-dependency 2D game sprite sheet & texture atlas packer for Node.js 20+.

A free, open-source, scriptable alternative to TexturePacker with a pure-Node PNG codec, transparent border auto-trimming, MaxRects bin-packing, edge-pixel extrusion, multi-page overflow, 6 game-engine exporters, and a zero-CDN local Atlas & Animation Studio.

![Terminal demo of sprite-atlas-forge](docs/demo.svg)

Run it without cloning or installing (Node.js 20 or newer):

```bash
npx github:AI-GrandFather/sprite-atlas-forge demo
```

[What changed in the latest version](CHANGELOG.md)

## Why sprite-atlas-forge?

- **Zero external dependencies**: Uses only Node.js built-ins (`node:zlib`, `node:http`, `node:fs`). No native C++ addons, no `sharp`, no `canvas`, no paid license keys.
- **Pure-Node PNG Codec (`src/png.mjs`)**: Decodes 8-bit Grayscale, RGB, Indexed (`PLTE` + `tRNS`), Grayscale+Alpha, and RGBA PNGs across all 5 PNG scanline filters (`None`, `Sub`, `Up`, `Average`, `Paeth`) with CRC32 verification. Encodes RGBA PNGs with adaptive per-row filter selection.
- **Game-Ready Packing (`src/maxrects.mjs`)**: Real MaxRects Best-Short-Side-Fit (BSSF) and Best-Area-Fit (BAF) 2D bin-packing with configurable padding, **edge-pixel extrusion** (eliminates WebGL/Unity/Godot bilinear texture bleeding), 90° clockwise rotation, power-of-two (`--pot`) page sizing, and automatic multi-page overflow (`atlas-0.png`, `atlas-1.png`, ...).
- **6 Engine Exporters (`src/exporters.mjs`)**:
  - `json-hash` — PixiJS / TexturePacker JSON Hash (with `related_multi_packs`)
  - `phaser3` — Phaser 3 MultiAtlas JSON
  - `unity` — Unity `SpriteMetaData` JSON (bottom-left Y-flipped) + drop-in C# `AssetPostprocessor` Editor script
  - `godot` — Godot 4 `AtlasTexture` `.tres` resource files with `region` and `margin`
  - `css` — CSS sprite utility classes
  - `manifest` — Normalized summary JSON with packing efficiency, RGBA8888 VRAM metrics, and auto-detected animation sequences (`hero_run_01..06`)
- **Zero-CDN Local Studio (`src/preview-server.mjs`)**: Inspect packed atlas pages, toggle bounding-box/trim/extrude overlays, switch multi-page atlases, and play auto-detected sprite animations at adjustable FPS.

## Quick Start

```bash
# Clone & test (Node 20+, no npm install required)
git clone https://github.com/AI-GrandFather/sprite-atlas-forge.git
cd sprite-atlas-forge
npm test

# Generate sample sprites, pack an atlas, and preview it locally
node bin/sprite-atlas.mjs demo --out ./demo-atlas
node bin/sprite-atlas.mjs preview ./demo-atlas --port 3896
```

## CLI Reference

### `pack`

```bash
sprite-atlas pack <inputDir> --out <outDir> [options]
```

| Flag | Default | Description |
| --- | --- | --- |
| `--out <dir>` | *(required)* | Output directory for packed PNGs and metadata |
| `--name <name>` | `atlas` | Base filename for atlas pages and metadata |
| `--max-size <px>` | `2048` | Maximum page width and height |
| `--max-width <px>` | `2048` | Override maximum page width |
| `--max-height <px>` | `2048` | Override maximum page height |
| `--padding <px>` | `2` | Empty pixel gap between sprites |
| `--extrude <px>` | `0` | Edge-pixel extrusion around each sprite |
| `--pot` | `false` | Force power-of-two page dimensions |
| `--rotate` | `false` | Allow 90° clockwise rotation for tighter packing |
| `--trim` / `--no-trim` | `true` | Auto-trim transparent borders and record offsets |
| `--heuristic <bssf\|baf>` | `bssf` | MaxRects placement heuristic |
| `--format <fmt>` | `all` | `json-hash`, `phaser3`, `unity`, `godot`, `css`, `manifest`, or `all` |
| `--json` | `false` | Print machine-readable JSON summary |

### `inspect`

Inspect any PNG's header, color type, chunks, compression ratio, transparency percentage, and uncompressed RGBA8888 VRAM footprint:

```bash
sprite-atlas inspect ./demo-atlas/demo.png
```

### `preview`

Launch the zero-CDN local Atlas & Animation Studio on `http://127.0.0.1:3896`:

```bash
sprite-atlas preview ./demo-atlas --port 3896
```

## Programmatic API

```js
import { packDirectory, decodePng, inspectPng } from "sprite-atlas-forge";

const { atlas, manifest, writtenFiles } = await packDirectory("./sprites", "./dist/atlas", {
  name: "characters",
  maxSize: 2048,
  padding: 2,
  extrude: 1,
  powerOfTwo: true,
  allowRotation: true,
  trim: true,
  format: "all"
});

console.log(atlas.stats);
// { pageCount: 1, spriteCount: 16, efficiency: 84.6, vramBytes: 262144, ... }
```

## Project Structure

```
sprite-atlas-forge/
├── bin/
│   └── sprite-atlas.mjs      # CLI entry point (pack, inspect, preview, demo)
├── src/
│   ├── index.mjs             # Public ESM exports
│   ├── png.mjs               # Pure-Node PNG decoder/encoder, CRC32, trim, blit + extrude
│   ├── maxrects.mjs          # MaxRects BSSF/BAF bin-packer + POT + multi-page overflow
│   ├── exporters.mjs         # PixiJS, Phaser 3, Unity, Godot 4, CSS, Manifest + anim detector
│   ├── packer.mjs            # High-level buffer/directory packer + demo sprite generator
│   └── preview-server.mjs    # Zero-CDN local Atlas & Animation Studio HTTP server
├── test/
│   └── run.mjs               # Full verification suite (PNG filters, overlaps, pixel accuracy, CLI, HTTP)
├── .github/workflows/ci.yml  # GitHub Actions CI (Node 20 & 22)
├── CONTRIBUTING.md
├── LICENSE
└── package.json
```

## License

MIT © 2026 [Mian Muhammad Athar](https://atharbuilds.com) ([@AI-GrandFather](https://github.com/AI-GrandFather))
