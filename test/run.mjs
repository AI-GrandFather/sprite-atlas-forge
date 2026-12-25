import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import {
  decodePng,
  encodePng,
  createImage,
  trimTransparent,
  blit,
  inspectPng,
  FILTER_NAMES
} from "../src/png.mjs";
import { packSprites, nextPowerOfTwo } from "../src/maxrects.mjs";
import { detectAnimations, exportAtlas } from "../src/exporters.mjs";
import { packBuffers, packDirectory } from "../src/packer.mjs";
import { startPreviewServer, PREVIEW_CLIENT_SCRIPT } from "../src/preview-server.mjs";

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function makePatternImage(w, h, seed = 1, margin = 0) {
  const img = createImage(w, h, [0, 0, 0, 0]);
  for (let y = margin; y < h - margin; y++) {
    for (let x = margin; x < w - margin; x++) {
      const i = (y * w + x) * 4;
      img.data[i] = (x * 17 + seed * 31) & 0xff;
      img.data[i + 1] = (y * 23 + seed * 13) & 0xff;
      img.data[i + 2] = ((x ^ y) * 11 + seed * 7) & 0xff;
      img.data[i + 3] = 255;
    }
  }
  return img;
}

function getPixel(img, x, y) {
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}

function assertNoOverlaps(page, padding = 0) {
  const rects = page.placements ?? page.frames;
  for (let i = 0; i < rects.length; i++) {
    const a = rects[i];
    assert.ok(a.outerX >= 0 && a.outerY >= 0, `Rect ${i} out of negative bounds`);
    assert.ok(
      a.outerX + a.outerW <= page.width && a.outerY + a.outerH <= page.height,
      `Rect ${i} exceeds page bounds ${page.width}x${page.height}`
    );
    for (let j = i + 1; j < rects.length; j++) {
      const b = rects[j];
      const separated =
        a.outerX + a.outerW + padding <= b.outerX ||
        b.outerX + b.outerW + padding <= a.outerX ||
        a.outerY + a.outerH + padding <= b.outerY ||
        b.outerY + b.outerH + padding <= a.outerY;
      assert.ok(
        separated,
        `Overlap or padding violation between rect ${i} (${a.outerX},${a.outerY},${a.outerW}x${a.outerH}) and rect ${j} (${b.outerX},${b.outerY},${b.outerW}x${b.outerH})`
      );
    }
  }
}

test("1. PNG encode/decode round-trip across all 5 scanline filters + auto", () => {
  const src = makePatternImage(37, 29, 42, 0);
  // Add semi-transparent pixels too
  for (let x = 0; x < 37; x++) {
    src.data[(5 * 37 + x) * 4 + 3] = (x * 7) & 0xff;
  }

  for (const filter of [...FILTER_NAMES, "auto"]) {
    const png = encodePng(src, { filter });
    const decoded = decodePng(png);
    assert.equal(decoded.width, src.width);
    assert.equal(decoded.height, src.height);
    assert.equal(decoded.colorType, 6);
    assert.deepEqual(decoded.data, src.data, `Mismatch for filter=${filter}`);
  }
});

test("2. PNG decode supports Grayscale, RGB, Indexed (PLTE+tRNS), Grayscale+Alpha, RGBA, and detects CRC errors", () => {
  // Grayscale (type 0) with tRNS
  const grayImg = createImage(8, 6, [120, 120, 120, 255]);
  grayImg.data[0] = 50; // pixel (0,0) gray=50 -> transparent via tRNS
  const grayPng = encodePng(grayImg, { colorType: 0, trns: new Uint8Array([0, 50]) });
  const grayDec = decodePng(grayPng);
  assert.equal(grayDec.colorType, 0);
  assert.deepEqual(getPixel(grayDec, 0, 0), [50, 50, 50, 0]);
  assert.deepEqual(getPixel(grayDec, 1, 0), [120, 120, 120, 255]);

  // RGB (type 2) with tRNS
  const rgbImg = createImage(6, 5, [10, 20, 30, 255]);
  rgbImg.data[4] = 255; rgbImg.data[5] = 0; rgbImg.data[6] = 255; // magenta key
  const rgbPng = encodePng(rgbImg, { colorType: 2, trns: new Uint8Array([0, 255, 0, 0, 0, 255]) });
  const rgbDec = decodePng(rgbPng);
  assert.equal(rgbDec.colorType, 2);
  assert.deepEqual(getPixel(rgbDec, 1, 0), [255, 0, 255, 0]);
  assert.deepEqual(getPixel(rgbDec, 0, 0), [10, 20, 30, 255]);

  // Indexed (type 3) with PLTE + tRNS
  const palette = new Uint8Array([
    255, 0, 0,   // idx 0: red (alpha 0)
    0, 255, 0,   // idx 1: green (alpha 128)
    0, 0, 255    // idx 2: blue (alpha 255)
  ]);
  const trns = new Uint8Array([0, 128]);
  const indices = new Uint8Array([0, 1, 2, 2, 1, 0]);
  const idxPng = encodePng(
    { width: 3, height: 2, data: new Uint8Array(3 * 2 * 4) },
    { colorType: 3, palette, trns, indices }
  );
  const idxDec = decodePng(idxPng);
  assert.equal(idxDec.colorType, 3);
  assert.deepEqual(getPixel(idxDec, 0, 0), [255, 0, 0, 0]);
  assert.deepEqual(getPixel(idxDec, 1, 0), [0, 255, 0, 128]);
  assert.deepEqual(getPixel(idxDec, 2, 0), [0, 0, 255, 255]);

  // Grayscale + Alpha (type 4)
  const gaImg = createImage(4, 4, [200, 200, 200, 99]);
  const gaPng = encodePng(gaImg, { colorType: 4 });
  const gaDec = decodePng(gaPng);
  assert.equal(gaDec.colorType, 4);
  assert.deepEqual(getPixel(gaDec, 2, 2), [200, 200, 200, 99]);

  // Corrupt byte should trigger CRC error
  const corrupted = new Uint8Array(gaPng);
  corrupted[corrupted.length - 15] ^= 0xff;
  assert.throws(() => decodePng(corrupted), /CRC mismatch/);
});

test("3. trimTransparent computes tight bounding box, offsets, and handles fully transparent sprites", () => {
  const img = createImage(32, 24, [0, 0, 0, 0]);
  // Draw opaque rect at x=[5..14] (w=10), y=[3..10] (h=8)
  for (let y = 3; y <= 10; y++) {
    for (let x = 5; x <= 14; x++) {
      const i = (y * 32 + x) * 4;
      img.data[i] = 100;
      img.data[i + 1] = 150;
      img.data[i + 2] = 200;
      img.data[i + 3] = 255;
    }
  }
  const trimmed = trimTransparent(img);
  assert.equal(trimmed.trimmed, true);
  assert.equal(trimmed.empty, false);
  assert.equal(trimmed.width, 10);
  assert.equal(trimmed.height, 8);
  assert.deepEqual(trimmed.sourceSize, { w: 32, h: 24 });
  assert.deepEqual(trimmed.spriteSourceSize, { x: 5, y: 3, w: 10, h: 8 });
  assert.deepEqual(getPixel(trimmed, 0, 0), [100, 150, 200, 255]);

  // Fully transparent image
  const empty = trimTransparent(createImage(16, 16, [0, 0, 0, 0]));
  assert.equal(empty.empty, true);
  assert.equal(empty.width, 1);
  assert.equal(empty.height, 1);
  assert.deepEqual(empty.sourceSize, { w: 16, h: 16 });
});

test("4. blit pixel-exact normal, 90deg clockwise rotation, and edge extrusion", () => {
  // 4x2 source sprite with distinct pixel values
  const src = createImage(4, 2);
  const colors = [
    [10, 0, 0, 255], [20, 0, 0, 255], [30, 0, 0, 255], [40, 0, 0, 255],
    [50, 0, 0, 255], [60, 0, 0, 255], [70, 0, 0, 255], [80, 0, 0, 255]
  ];
  colors.forEach((c, idx) => {
    src.data.set(c, idx * 4);
  });

  // Unrotated with extrude=2 at (4, 4)
  const dst1 = createImage(16, 16);
  blit(dst1, src, 4, 4, { rotate90: false, extrude: 2 });
  assert.deepEqual(getPixel(dst1, 4, 4), [10, 0, 0, 255]);
  assert.deepEqual(getPixel(dst1, 7, 5), [80, 0, 0, 255]);
  // Check top, bottom, left, right, and corner extrusion
  assert.deepEqual(getPixel(dst1, 4, 2), [10, 0, 0, 255]); // top extrude
  assert.deepEqual(getPixel(dst1, 7, 7), [80, 0, 0, 255]); // bottom extrude
  assert.deepEqual(getPixel(dst1, 2, 4), [10, 0, 0, 255]); // left extrude
  assert.deepEqual(getPixel(dst1, 9, 5), [80, 0, 0, 255]); // right extrude
  assert.deepEqual(getPixel(dst1, 2, 2), [10, 0, 0, 255]); // top-left corner
  assert.deepEqual(getPixel(dst1, 9, 7), [80, 0, 0, 255]); // bottom-right corner

  // Rotated 90deg CW: 4x2 becomes 2x4 at (3, 3) with extrude=1
  const dst2 = createImage(12, 12);
  const res = blit(dst2, src, 3, 3, { rotate90: true, extrude: 1 });
  assert.equal(res.w, 2);
  assert.equal(res.h, 4);
  // (sx=0, sy=0) -> (dx = sh-1-0 = 1, dy = 0) => (4, 3) = [10,0,0,255]
  assert.deepEqual(getPixel(dst2, 4, 3), [10, 0, 0, 255]);
  // (sx=0, sy=1) -> (dx = 0, dy = 0) => (3, 3) = [50,0,0,255]
  assert.deepEqual(getPixel(dst2, 3, 3), [50, 0, 0, 255]);
  // (sx=3, sy=0) -> (dx = 1, dy = 3) => (4, 6) = [40,0,0,255]
  assert.deepEqual(getPixel(dst2, 4, 6), [40, 0, 0, 255]);
  // (sx=3, sy=1) -> (dx = 0, dy = 3) => (3, 6) = [80,0,0,255]
  assert.deepEqual(getPixel(dst2, 3, 6), [80, 0, 0, 255]);
  // Corner extrude of rotated sprite
  assert.deepEqual(getPixel(dst2, 2, 2), [50, 0, 0, 255]);
  assert.deepEqual(getPixel(dst2, 5, 7), [40, 0, 0, 255]);
});

test("5. MaxRects packing: zero overlaps, BSSF & BAF, POT sizing, rotation, and multi-page overflow", () => {
  const sprites = [];
  for (let i = 0; i < 24; i++) {
    sprites.push({
      name: `sprite_${i}.png`,
      w: 16 + ((i * 19) % 52),
      h: 12 + ((i * 23) % 44)
    });
  }

  // BSSF + Power of Two + Rotation
  const potPack = packSprites(sprites, {
    maxSize: 512,
    padding: 2,
    extrude: 1,
    powerOfTwo: true,
    allowRotation: true,
    heuristic: "bssf"
  });
  assert.equal(potPack.stats.spriteCount, 24);
  for (const page of potPack.pages) {
    assert.equal(page.width, nextPowerOfTwo(page.width), "Width must be power of two");
    assert.equal(page.height, nextPowerOfTwo(page.height), "Height must be power of two");
    assertNoOverlaps(page, 2);
  }

  // BAF heuristic
  const bafPack = packSprites(sprites, {
    maxSize: 512,
    padding: 2,
    heuristic: "baf"
  });
  assert.equal(bafPack.stats.spriteCount, 24);
  for (const page of bafPack.pages) assertNoOverlaps(page, 2);

  // Forced multi-page overflow with tight 128x128 page cap
  const multi = packSprites(sprites, {
    maxSize: 128,
    padding: 2,
    extrude: 1,
    allowRotation: true
  });
  assert.ok(multi.pages.length >= 3, `Expected >= 3 overflow pages, got ${multi.pages.length}`);
  const totalPlaced = multi.pages.reduce((s, p) => s + p.placements.length, 0);
  assert.equal(totalPlaced, 24);
  for (const page of multi.pages) assertNoOverlaps(page, 2);

  // Rotation specifically enables fitting a 96x20 banner into a 64x128 page
  const rotPack = packSprites([{ name: "banner.png", w: 96, h: 20 }], {
    maxWidth: 64,
    maxHeight: 128,
    allowRotation: true
  });
  assert.equal(rotPack.pages[0].placements[0].rotated, true);
  assert.equal(rotPack.pages[0].placements[0].w, 20);
  assert.equal(rotPack.pages[0].placements[0].h, 96);
});

test("6. End-to-end packBuffers pixel-exact verification (with trim, rotation, extrude) across 22 sprites", () => {
  const items = [];
  for (let i = 1; i <= 4; i++) {
    items.push({
      name: `hero_run_0${i}.png`,
      buffer: encodePng(makePatternImage(36, 40, i, 4))
    });
  }
  for (let i = 1; i <= 4; i++) {
    items.push({
      name: `coin_spin_0${i}.png`,
      buffer: encodePng(makePatternImage(24, 24, 20 + i, 3))
    });
  }
  for (let i = 0; i < 14; i++) {
    const w = 18 + ((i * 13) % 40);
    const h = 14 + ((i * 17) % 36);
    items.push({
      name: `prop_${i}.png`,
      buffer: encodePng(makePatternImage(w, h, 50 + i, 2))
    });
  }

  const atlas = packBuffers(items, {
    name: "game",
    maxSize: 512,
    padding: 2,
    extrude: 1,
    powerOfTwo: true,
    allowRotation: true,
    trim: true
  });

  assert.equal(atlas.stats.spriteCount, 22);
  const srcMap = new Map(items.map((it) => [it.name, trimTransparent(decodePng(it.buffer))]));

  for (const page of atlas.pages) {
    assertNoOverlaps(page, 2);
    const decodedAtlas = decodePng(page.pngBuffer);
    assert.equal(decodedAtlas.width, page.width);
    assert.equal(decodedAtlas.height, page.height);

    for (const f of page.frames) {
      const trimmedSrc = srcMap.get(f.name);
      assert.ok(trimmedSrc);
      for (let sy = 0; sy < trimmedSrc.height; sy++) {
        for (let sx = 0; sx < trimmedSrc.width; sx++) {
          const expected = getPixel(trimmedSrc, sx, sy);
          const ax = f.rotated ? f.x + (trimmedSrc.height - 1 - sy) : f.x + sx;
          const ay = f.rotated ? f.y + sx : f.y + sy;
          const actual = getPixel(decodedAtlas, ax, ay);
          assert.deepEqual(actual, expected, `Pixel mismatch in ${f.name} at (${sx},${sy})`);
        }
      }
      // Verify top-left extruded pixel matches sprite top-left pixel in atlas
      assert.deepEqual(
        getPixel(decodedAtlas, f.x - 1, f.y - 1),
        getPixel(decodedAtlas, f.x, f.y),
        `Extrude mismatch on ${f.name}`
      );
    }
  }
});

test("7. All 6 exporters produce valid output & detect animations accurately", () => {
  const items = [
    { name: "hero_run_01.png", buffer: encodePng(makePatternImage(32, 32, 1, 4)) },
    { name: "hero_run_02.png", buffer: encodePng(makePatternImage(32, 32, 2, 4)) },
    { name: "hero_run_03.png", buffer: encodePng(makePatternImage(32, 32, 3, 4)) },
    { name: "hero_run_04.png", buffer: encodePng(makePatternImage(32, 32, 4, 4)) },
    { name: "ui_badge.png", buffer: encodePng(makePatternImage(48, 20, 9, 0)) }
  ];

  const atlas = packBuffers(items, { name: "hero", maxSize: 256, padding: 2, trim: true });
  const exportsList = exportAtlas(atlas, "all");
  assert.equal(exportsList.length, 6);

  const byFmt = new Map(exportsList.map((e) => [e.format, e]));

  // json-hash
  const jh = JSON.parse(byFmt.get("json-hash").files[0].content);
  assert.equal(Object.keys(jh.frames).length, 5);
  assert.equal(jh.meta.image, "hero.png");
  assert.equal(jh.frames["hero_run_01.png"].trimmed, true);

  // phaser3
  const p3 = JSON.parse(byFmt.get("phaser3").files[0].content);
  assert.equal(p3.textures.length, 1);
  assert.equal(p3.textures[0].frames.length, 5);

  // unity
  const unityFiles = byFmt.get("unity").files;
  const unityMeta = JSON.parse(unityFiles[0].content);
  const unityCs = unityFiles[1].content;
  assert.equal(unityMeta.pages[0].sprites.length, 5);
  const firstFrame = atlas.pages[0].frames[0];
  const firstUnity = unityMeta.pages[0].sprites[0];
  assert.equal(firstUnity.rect.y, atlas.pages[0].height - firstFrame.y - firstFrame.packedH);
  assert.ok(unityCs.includes("class SpriteAtlasForgeImporter : AssetPostprocessor"));

  // godot
  const godotFiles = byFmt.get("godot").files;
  const heroTres = godotFiles.find((f) => f.filename === "godot/hero_run_01.tres");
  assert.ok(heroTres, "Missing godot/hero_run_01.tres");
  assert.ok(heroTres.content.includes(`[gd_resource type="AtlasTexture"`));
  assert.ok(heroTres.content.includes("margin = Rect2("));

  // css
  const css = byFmt.get("css").files[0].content;
  assert.ok(css.includes(".sprite-hero-run-01"));
  assert.ok(css.includes("background-position:"));

  // manifest + animations
  const manifest = byFmt.get("manifest").manifest;
  assert.equal(manifest.animations.length, 1);
  assert.equal(manifest.animations[0].name, "hero_run");
  assert.deepEqual(manifest.animations[0].frames, [
    "hero_run_01.png",
    "hero_run_02.png",
    "hero_run_03.png",
    "hero_run_04.png"
  ]);

  // Direct detectAnimations ordering check (numeric vs lexicographic)
  const anims = detectAnimations([
    { name: "walk_10.png" },
    { name: "walk_2.png" },
    { name: "walk_1.png" }
  ]);
  assert.deepEqual(anims[0].frames, ["walk_1.png", "walk_2.png", "walk_10.png"]);
});

test("8. CLI pack, inspect, and demo commands execute cleanly", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "sprite-atlas-cli-"));
  const inDir = path.join(tmpDir, "sprites");
  const outDir = path.join(tmpDir, "out");
  const demoDir = path.join(tmpDir, "demo");

  try {
    await execFileSync("node", ["bin/sprite-atlas.mjs", "--help"], { encoding: "utf8" });

    // Create sample input PNGs
    await import("node:fs/promises").then((fs) => fs.mkdir(inDir, { recursive: true }));
    for (let i = 1; i <= 4; i++) {
      await writeFile(
        path.join(inDir, `hero_run_0${i}.png`),
        encodePng(makePatternImage(32, 32, i, 4))
      );
    }
    await writeFile(path.join(inDir, "box.png"), encodePng(makePatternImage(40, 24, 9, 2)));

    const packOut = execFileSync(
      "node",
      [
        "bin/sprite-atlas.mjs",
        "pack",
        inDir,
        "--out",
        outDir,
        "--name",
        "cli-test",
        "--padding",
        "2",
        "--extrude",
        "1",
        "--pot",
        "--rotate",
        "--trim",
        "--format",
        "all",
        "--json"
      ],
      { encoding: "utf8" }
    );
    const parsed = JSON.parse(packOut);
    assert.equal(parsed.stats.spriteCount, 5);
    assert.ok(parsed.writtenFiles.includes("cli-test.png"));
    assert.ok(parsed.writtenFiles.includes("cli-test.unity.json"));
    assert.ok(parsed.writtenFiles.includes("cli-test.phaser3.json"));
    assert.ok(parsed.writtenFiles.includes("cli-test.css"));

    // Inspect generated atlas PNG
    const inspectOut = execFileSync(
      "node",
      ["bin/sprite-atlas.mjs", "inspect", path.join(outDir, "cli-test.png"), "--json"],
      { encoding: "utf8" }
    );
    const info = JSON.parse(inspectOut);
    assert.equal(info.colorType, 6);
    assert.ok(info.width > 0 && info.height > 0);
    assert.equal(info.width, nextPowerOfTwo(info.width));

    // Demo command
    execFileSync("node", ["bin/sprite-atlas.mjs", "demo", "--out", demoDir], { encoding: "utf8" });
    const demoPng = await stat(path.join(demoDir, "demo.png"));
    assert.ok(demoPng.size > 100);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("9. Preview HTTP server serves studio UI, manifest, PNG pages, and passes inline JS syntax check via new Function", async () => {
  // Static check of exported client script
  assert.doesNotThrow(() => new Function(PREVIEW_CLIENT_SCRIPT));

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "sprite-atlas-preview-"));
  const inDir = path.join(tmpDir, "in");
  const outDir = path.join(tmpDir, "out");

  try {
    await import("node:fs/promises").then((fs) => fs.mkdir(inDir, { recursive: true }));
    for (let i = 1; i <= 3; i++) {
      await writeFile(
        path.join(inDir, `hero_run_0${i}.png`),
        encodePng(makePatternImage(28, 28, i, 2))
      );
    }
    await packDirectory(inDir, outDir, { name: "studio", format: "all", extrude: 1 });

    const server = await startPreviewServer(outDir, { port: 0 });
    try {
      const htmlRes = await fetch(`${server.url}/`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      const match = html.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(match && match[1], "Expected inline <script> in studio HTML");
      assert.doesNotThrow(() => new Function(match[1]), "Inline studio JS failed syntax check");

      const manRes = await fetch(`${server.url}/api/manifest`);
      assert.equal(manRes.status, 200);
      const manifest = await manRes.json();
      assert.equal(manifest.name, "studio");
      assert.equal(manifest.frames.length, 3);
      assert.equal(manifest.animations.length, 1);

      const pngRes = await fetch(`${server.url}/pages/${manifest.pages[0].imageFile}`);
      assert.equal(pngRes.status, 200);
      assert.equal(pngRes.headers.get("content-type"), "image/png");
      const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
      const decoded = decodePng(pngBytes);
      assert.equal(decoded.width, manifest.pages[0].width);
      assert.equal(decoded.height, manifest.pages[0].height);

      const missingRes = await fetch(`${server.url}/nope`);
      assert.equal(missingRes.status, 404);
    } finally {
      await server.close();
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

let passed = 0;
let failed = 0;

for (const t of tests) {
  const start = performance.now();
  try {
    await t.fn();
    const ms = (performance.now() - start).toFixed(1);
    console.log(`PASS [${ms}ms] ${t.name}`);
    passed++;
  } catch (err) {
    const ms = (performance.now() - start).toFixed(1);
    console.error(`FAIL [${ms}ms] ${t.name}`);
    console.error(err);
    failed++;
  }
}

console.log(`\nResults: ${passed}/${tests.length} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
