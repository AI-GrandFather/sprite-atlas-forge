#!/usr/bin/env node
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { inspectPng } from "../src/png.mjs";
import { packDirectory, generateDemoSprites } from "../src/packer.mjs";
import { startPreviewServer } from "../src/preview-server.mjs";

const VERSION = "1.0.0";

const HELP = `sprite-atlas-forge v${VERSION}
Zero-dependency 2D game sprite sheet & texture atlas packer

Usage:
  sprite-atlas pack <inputDir> --out <outDir> [options]
  sprite-atlas inspect <atlas.png>
  sprite-atlas preview <outDir> [--port 3896]
  sprite-atlas demo [--out <outDir>]

Pack options:
  --out <dir>            Output directory (required for pack)
  --name <name>          Base atlas filename (default: atlas)
  --max-size <px>        Max page width & height (default: 2048)
  --max-width <px>       Max page width
  --max-height <px>      Max page height
  --padding <px>         Gap between sprites in pixels (default: 2)
  --extrude <px>         Edge-pixel extrusion to prevent bleeding (default: 0)
  --pot                  Force power-of-two atlas dimensions
  --rotate               Allow 90-degree clockwise sprite rotation
  --trim                 Trim transparent borders (default: enabled)
  --no-trim              Disable transparent border trimming
  --heuristic <bssf|baf> MaxRects heuristic (default: bssf)
  --format <fmt>         json-hash|phaser3|unity|godot|css|manifest|all (default: all)
  --json                 Print machine-readable JSON summary
`;

function parseArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      flags.help = true;
    } else if (arg === "--version" || arg === "-v") {
      flags.version = true;
    } else if (arg === "--no-trim") {
      flags.trim = false;
    } else if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));

  if (flags.version) {
    console.log(VERSION);
    return;
  }

  const command = positionals[0];
  if (!command || flags.help) {
    console.log(HELP);
    return;
  }

  if (command === "pack") {
    const inputDir = positionals[1];
    const outDir = flags.out;
    if (!inputDir || !outDir) {
      console.error("Usage: sprite-atlas pack <inputDir> --out <outDir>");
      process.exitCode = 1;
      return;
    }

    const maxSize = flags["max-size"] ? Number(flags["max-size"]) : 2048;
    const result = await packDirectory(path.resolve(inputDir), path.resolve(outDir), {
      name: flags.name ?? "atlas",
      maxWidth: flags["max-width"] ? Number(flags["max-width"]) : maxSize,
      maxHeight: flags["max-height"] ? Number(flags["max-height"]) : maxSize,
      padding: flags.padding !== undefined ? Number(flags.padding) : 2,
      extrude: flags.extrude !== undefined ? Number(flags.extrude) : 0,
      powerOfTwo: Boolean(flags.pot),
      allowRotation: Boolean(flags.rotate),
      trim: flags.trim !== false,
      heuristic: flags.heuristic ?? "bssf",
      format: flags.format ?? "all"
    });

    if (flags.json) {
      console.log(
        JSON.stringify(
          {
            outDir: result.outDir,
            stats: result.atlas.stats,
            pages: result.manifest.pages,
            animations: result.manifest.animations,
            writtenFiles: result.writtenFiles
          },
          null,
          2
        )
      );
      return;
    }

    const s = result.atlas.stats;
    console.log(`Packed ${s.spriteCount} sprites into ${s.pageCount} page(s) -> ${result.outDir}`);
    for (const p of result.manifest.pages) {
      console.log(
        `  • ${p.imageFile}: ${p.width}x${p.height} (${p.spriteCount} sprites, ${p.efficiency}% efficiency, ${fmtBytes(p.vramBytes)} VRAM, ${fmtBytes(p.pngBytes)} PNG)`
      );
    }
    if (result.manifest.animations.length > 0) {
      console.log(
        `  • Animations detected: ${result.manifest.animations.map((a) => `${a.name}(${a.frameCount})`).join(", ")}`
      );
    }
    console.log(`  • Wrote ${result.writtenFiles.length} files.`);
    return;
  }

  if (command === "inspect") {
    const filePath = positionals[1];
    if (!filePath) {
      console.error("Usage: sprite-atlas inspect <atlas.png>");
      process.exitCode = 1;
      return;
    }
    const buf = await readFile(path.resolve(filePath));
    const info = inspectPng(buf);
    if (flags.json) {
      console.log(JSON.stringify(info, null, 2));
      return;
    }
    console.log(`PNG Inspection: ${filePath}`);
    console.log(`  Dimensions   : ${info.width} x ${info.height} px`);
    console.log(`  Color Type   : ${info.colorTypeName} (type ${info.colorType}, ${info.bitDepth}-bit)`);
    console.log(`  File Size    : ${fmtBytes(info.fileBytes)} (ratio ${(info.compressionRatio * 100).toFixed(1)}% of raw RGBA)`);
    console.log(`  VRAM (RGBA8) : ${fmtBytes(info.vramBytes)}`);
    console.log(`  Transparency : ${info.transparentPercent}% transparent (${info.transparentPixels.toLocaleString()} / ${info.totalPixels.toLocaleString()} px)`);
    console.log(`  Chunks       : ${info.chunks.map((c) => `${c.type}(${c.length}B)`).join(", ")}`);
    return;
  }

  if (command === "preview") {
    const outDir = positionals[1];
    if (!outDir) {
      console.error("Usage: sprite-atlas preview <outDir> [--port 3896]");
      process.exitCode = 1;
      return;
    }
    const port = flags.port ? Number(flags.port) : 3896;
    const { url } = await startPreviewServer(path.resolve(outDir), { port });
    console.log(`sprite-atlas-forge preview studio running at ${url}`);
    console.log("Press Ctrl+C to stop.");
    return;
  }

  if (command === "demo") {
    const outDir = path.resolve(flags.out ?? "./demo-atlas");
    const spritesDir = path.join(outDir, "input-sprites");
    await mkdir(spritesDir, { recursive: true });
    const demoSprites = generateDemoSprites();
    await Promise.all(
      demoSprites.map((s) => writeFile(path.join(spritesDir, s.name), s.buffer))
    );
    const result = await packDirectory(spritesDir, outDir, {
      name: "demo",
      maxSize: 512,
      padding: 2,
      extrude: 1,
      powerOfTwo: true,
      allowRotation: true,
      trim: true,
      format: "all"
    });
    const s = result.atlas.stats;
    console.log(`Generated ${demoSprites.length} sample sprites and packed into ${outDir}`);
    console.log(`  • Pages: ${s.pageCount}, Efficiency: ${s.efficiency}%, VRAM: ${fmtBytes(s.vramBytes)}`);
    console.log(`  • Animations: ${result.manifest.animations.map((a) => `${a.name}(${a.frameCount})`).join(", ")}`);
    console.log(`  • Preview locally with: sprite-atlas preview "${outDir}"`);
    return;
  }

  console.error(`Unknown command "${command}". Run "sprite-atlas --help" for usage.`);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
});
