import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import {
  decodePng,
  encodePng,
  createImage,
  trimTransparent,
  blit
} from "./png.mjs";
import { packSprites } from "./maxrects.mjs";
import { exportAtlas, exportManifest } from "./exporters.mjs";

export async function findPngFiles(dir, baseDir = dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const results = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await findPngFiles(fullPath, baseDir);
      results.push(...nested);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".png")) {
      const rel = path.relative(baseDir, fullPath).split(path.sep).join("/");
      results.push({ name: rel, fullPath });
    }
  }
  return results;
}

/**
 * Pack in-memory PNG buffers ({ name, buffer }) into atlas pages & metadata.
 */
export function packBuffers(items, options = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("No input PNG sprites provided");
  }

  const name = options.name ?? "atlas";
  const trim = options.trim ?? true;
  const alphaThreshold = options.alphaThreshold ?? 0;
  const extrude = options.extrude ?? 0;
  const padding = options.padding ?? 2;
  const maxWidth = options.maxWidth ?? options.maxSize ?? 2048;
  const maxHeight = options.maxHeight ?? options.maxSize ?? 2048;
  const powerOfTwo = Boolean(options.powerOfTwo);
  const allowRotation = Boolean(options.allowRotation);
  const heuristic = options.heuristic ?? "bssf";
  const compressionLevel = options.compressionLevel ?? 6;
  const filter = options.filter ?? "auto";

  const prepared = items.map((item) => {
    const decoded = item.image ? item.image : decodePng(item.buffer);
    let processed;
    if (trim) {
      processed = trimTransparent(decoded, { alphaThreshold });
    } else {
      processed = {
        width: decoded.width,
        height: decoded.height,
        data: decoded.data,
        trimmed: false,
        empty: false,
        sourceSize: { w: decoded.width, h: decoded.height },
        spriteSourceSize: { x: 0, y: 0, w: decoded.width, h: decoded.height }
      };
    }

    return {
      name: item.name,
      w: processed.width,
      h: processed.height,
      image: { width: processed.width, height: processed.height, data: processed.data },
      trimmed: processed.trimmed,
      empty: processed.empty,
      sourceSize: processed.sourceSize,
      spriteSourceSize: processed.spriteSourceSize
    };
  });

  const packed = packSprites(prepared, {
    maxWidth,
    maxHeight,
    padding,
    extrude,
    powerOfTwo,
    allowRotation,
    heuristic
  });

  const multiPage = packed.pages.length > 1;
  const atlasPages = packed.pages.map((page) => {
    const canvas = createImage(page.width, page.height, [0, 0, 0, 0]);
    const frames = [];

    for (const placement of page.placements) {
      const sprite = placement.payload;
      blit(canvas, sprite.image, placement.x, placement.y, {
        rotate90: placement.rotated,
        extrude: placement.extrude
      });

      frames.push({
        name: sprite.name,
        x: placement.x,
        y: placement.y,
        packedW: placement.w,
        packedH: placement.h,
        sourceW: placement.sourceW,
        sourceH: placement.sourceH,
        outerX: placement.outerX,
        outerY: placement.outerY,
        outerW: placement.outerW,
        outerH: placement.outerH,
        rotated: placement.rotated,
        trimmed: sprite.trimmed,
        extrude: placement.extrude,
        sourceSize: sprite.sourceSize,
        spriteSourceSize: sprite.spriteSourceSize
      });
    }

    const pngBuffer = encodePng(canvas, { filter, compressionLevel });
    const imageFile = multiPage ? `${name}-${page.pageIndex}.png` : `${name}.png`;

    return {
      pageIndex: page.pageIndex,
      imageFile,
      width: page.width,
      height: page.height,
      spriteCount: page.spriteCount,
      rotatedCount: page.rotatedCount,
      usedArea: page.usedArea,
      totalArea: page.totalArea,
      wastedPixels: page.wastedPixels,
      efficiency: page.efficiency,
      vramBytes: page.vramBytes,
      pngBytes: pngBuffer.length,
      image: canvas,
      pngBuffer,
      frames
    };
  });

  const totalPngBytes = atlasPages.reduce((sum, p) => sum + p.pngBytes, 0);
  const atlas = {
    name,
    generatedAt: new Date().toISOString(),
    options: {
      ...packed.options,
      trim,
      alphaThreshold
    },
    stats: {
      ...packed.stats,
      totalPngBytes
    },
    pages: atlasPages
  };

  return atlas;
}

/**
 * Pack a directory of PNG sprites and write atlas PNGs + exported metadata files to outDir.
 */
export async function packDirectory(inputDir, outDir, options = {}) {
  const pngFiles = await findPngFiles(inputDir);
  if (pngFiles.length === 0) {
    throw new Error(`No .png files found in "${inputDir}"`);
  }

  const items = await Promise.all(
    pngFiles.map(async (f) => ({
      name: f.name,
      buffer: await readFile(f.fullPath)
    }))
  );

  const atlas = packBuffers(items, options);
  const format = options.format ?? "all";
  const exportsList = exportAtlas(atlas, format);

  // Ensure manifest is always available for the preview studio unless explicitly disabled
  const hasManifest = exportsList.some((e) => e.format === "manifest");
  if (!hasManifest && options.includeManifest !== false) {
    exportsList.push(exportManifest(atlas));
  }

  await mkdir(outDir, { recursive: true });

  const writtenFiles = [];
  for (const page of atlas.pages) {
    const dest = path.join(outDir, page.imageFile);
    await writeFile(dest, page.pngBuffer);
    writtenFiles.push(page.imageFile);
  }

  for (const exp of exportsList) {
    for (const file of exp.files) {
      const dest = path.join(outDir, file.filename);
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, file.content, "utf8");
      writtenFiles.push(file.filename);
    }
  }

  const manifestExport = exportsList.find((e) => e.format === "manifest");
  return {
    atlas,
    manifest: manifestExport ? manifestExport.manifest : exportManifest(atlas).manifest,
    outDir,
    writtenFiles
  };
}

/**
 * Generate a rich set of procedural demo sprites (including hero run animation,
 * coin spin animation, UI badges, and tiles) for quick evaluation or testing.
 */
export function generateDemoSprites() {
  const sprites = [];

  function drawSprite(w, h, drawPixel) {
    const img = createImage(w, h, [0, 0, 0, 0]);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const rgba = drawPixel(x, y, w, h);
        if (rgba) {
          const i = (y * w + x) * 4;
          img.data[i] = rgba[0];
          img.data[i + 1] = rgba[1];
          img.data[i + 2] = rgba[2];
          img.data[i + 3] = rgba[3];
        }
      }
    }
    return encodePng(img);
  }

  // 6-frame hero_run animation (48x48 with transparent margins)
  for (let frame = 1; frame <= 6; frame++) {
    const phase = ((frame - 1) / 6) * Math.PI * 2;
    const bob = Math.round(Math.sin(phase * 2) * 2);
    const legSwing = Math.round(Math.sin(phase) * 5);
    const buffer = drawSprite(48, 48, (x, y) => {
      // Head
      const dx = x - 24;
      const dy = y - (14 + bob);
      if (dx * dx + dy * dy <= 36) return [255, 214, 170, 255];
      // Helmet / headband
      if (x >= 18 && x <= 30 && y >= 8 + bob && y <= 11 + bob) return [230, 62, 78, 255];
      // Torso
      if (x >= 19 && x <= 29 && y >= 21 + bob && y <= 32 + bob) return [46, 134, 222, 255];
      // Left leg
      if (x >= 19 + legSwing && x <= 22 + legSwing && y >= 33 + bob && y <= 41) return [44, 62, 80, 255];
      // Right leg
      if (x >= 26 - legSwing && x <= 29 - legSwing && y >= 33 + bob && y <= 41) return [52, 73, 94, 255];
      return null;
    });
    sprites.push({ name: `hero_run_0${frame}.png`, buffer });
  }

  // 4-frame coin_spin animation (32x32)
  const coinWidths = [10, 6, 2, 6];
  for (let i = 0; i < 4; i++) {
    const halfW = coinWidths[i];
    const buffer = drawSprite(32, 32, (x, y) => {
      const dx = (x - 16) / halfW;
      const dy = (y - 16) / 10;
      const d = dx * dx + dy * dy;
      if (d <= 1) {
        if (d >= 0.72) return [214, 158, 20, 255];
        return [255, 215, 64, 255];
      }
      return null;
    });
    sprites.push({ name: `coin_spin_0${i + 1}.png`, buffer });
  }

  // Assorted game props & UI panels
  const props = [
    { name: "ui_panel_wide.png", w: 120, h: 40, color: [38, 50, 72, 255], border: [96, 165, 250, 255] },
    { name: "ui_button_play.png", w: 80, h: 32, color: [34, 197, 94, 255], border: [187, 247, 208, 255] },
    { name: "tile_grass.png", w: 32, h: 32, color: [74, 222, 128, 255], border: [22, 163, 74, 255] },
    { name: "tile_stone.png", w: 32, h: 32, color: [148, 163, 184, 255], border: [71, 85, 105, 255] },
    { name: "potion_red.png", w: 28, h: 36, color: [239, 68, 68, 255], border: [254, 202, 202, 255] },
    { name: "shield_iron.png", w: 40, h: 44, color: [100, 116, 139, 255], border: [226, 232, 240, 255] }
  ];

  for (const p of props) {
    const buffer = drawSprite(p.w, p.h, (x, y, w, h) => {
      if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) return null; // 2px transparent margin
      if (x === 2 || y === 2 || x === w - 3 || y === h - 3) return p.border;
      return p.color;
    });
    sprites.push({ name: p.name, buffer });
  }

  return sprites;
}
