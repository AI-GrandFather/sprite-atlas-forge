/**
 * Multi-engine Texture Atlas Metadata Exporters
 * Formats:
 *  - json-hash (PixiJS / TexturePacker JSON Hash)
 *  - phaser3   (Phaser 3 MultiAtlas JSON)
 *  - unity     (Unity SpriteMetaData JSON + C# TextureImporter Editor script)
 *  - godot     (Godot 4 AtlasTexture .tres resource files)
 *  - css       (CSS sprite classes)
 *  - manifest  (Normalized summary JSON + auto-detected animation sequences)
 */

export const SUPPORTED_FORMATS = [
  "json-hash",
  "phaser3",
  "unity",
  "godot",
  "css",
  "manifest"
];

function stripExt(name) {
  return name.replace(/\.png$/i, "");
}

function slugify(name) {
  return stripExt(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "sprite";
}

/**
 * Auto-detect animation sequences from sprite names like:
 *   hero_run_01.png, hero_run_02.png, hero_run_03.png
 *   player/walk-1.png, player/walk-2.png
 *   coin00.png, coin01.png
 */
export function detectAnimations(frames) {
  const groups = new Map();

  for (const frame of frames) {
    const base = stripExt(frame.name);
    const match = base.match(/^(.*?)(?:([_\-\s])(\d+)|(\d+))$/);
    if (!match) continue;
    const rawPrefix = match[1];
    const numStr = match[3] ?? match[4];
    if (!rawPrefix || !numStr) continue;

    // Avoid false positives on dimensions like "tile_32x32"
    if (/[xX]\d+$/.test(base) && !match[2]) continue;

    const animName = rawPrefix.replace(/[_\-\s]+$/, "");
    if (!animName) continue;

    const index = Number.parseInt(numStr, 10);
    if (!groups.has(animName)) {
      groups.set(animName, []);
    }
    groups.get(animName).push({ name: frame.name, index, numStr });
  }

  const animations = [];
  for (const [name, entries] of groups.entries()) {
    if (entries.length < 2) continue;
    entries.sort((a, b) => a.index - b.index || a.name.localeCompare(b.name));
    animations.push({
      name,
      frameCount: entries.length,
      frames: entries.map((e) => e.name)
    });
  }

  animations.sort((a, b) => a.name.localeCompare(b.name));
  return animations;
}

/**
 * 1. PixiJS / TexturePacker JSON Hash format
 */
export function exportJsonHash(atlas) {
  const multi = atlas.pages.length > 1;
  const allJsonNames = atlas.pages.map((p) =>
    multi ? `${atlas.name}-${p.pageIndex}.json` : `${atlas.name}.json`
  );

  const files = atlas.pages.map((page, idx) => {
    const frames = {};
    for (const f of page.frames) {
      frames[f.name] = {
        frame: {
          x: f.x,
          y: f.y,
          w: f.sourceW,
          h: f.sourceH
        },
        rotated: f.rotated,
        trimmed: f.trimmed,
        spriteSourceSize: { ...f.spriteSourceSize },
        sourceSize: { ...f.sourceSize },
        pivot: { x: 0.5, y: 0.5 }
      };
    }

    const meta = {
      app: "sprite-atlas-forge",
      version: "1.0.0",
      image: page.imageFile,
      format: "RGBA8888",
      size: { w: page.width, h: page.height },
      scale: "1"
    };
    if (multi) {
      meta.related_multi_packs = allJsonNames.filter((_, i) => i !== idx);
    }

    return {
      filename: allJsonNames[idx],
      content: JSON.stringify({ frames, meta }, null, 2) + "\n"
    };
  });

  return { format: "json-hash", files };
}

/**
 * 2. Phaser 3 MultiAtlas JSON format
 */
export function exportPhaser3(atlas) {
  const textures = atlas.pages.map((page) => ({
    image: page.imageFile,
    format: "RGBA8888",
    size: { w: page.width, h: page.height },
    scale: 1,
    frames: page.frames.map((f) => ({
      filename: f.name,
      rotated: f.rotated,
      trimmed: f.trimmed,
      sourceSize: { w: f.sourceSize.w, h: f.sourceSize.h },
      spriteSourceSize: {
        x: f.spriteSourceSize.x,
        y: f.spriteSourceSize.y,
        w: f.spriteSourceSize.w,
        h: f.spriteSourceSize.h
      },
      frame: {
        x: f.x,
        y: f.y,
        w: f.packedW,
        h: f.packedH
      },
      anchor: { x: 0.5, y: 0.5 }
    }))
  }));

  const payload = {
    textures,
    meta: {
      app: "sprite-atlas-forge",
      version: "1.0.0",
      smartupdate: `sprite-atlas-forge:${atlas.name}`
    }
  };

  return {
    format: "phaser3",
    files: [
      {
        filename: `${atlas.name}.phaser3.json`,
        content: JSON.stringify(payload, null, 2) + "\n"
      }
    ]
  };
}

/**
 * 3. Unity SpriteMetaData JSON + C# Editor Importer Snippet
 */
export function exportUnity(atlas) {
  const pages = atlas.pages.map((page) => ({
    image: page.imageFile,
    width: page.width,
    height: page.height,
    sprites: page.frames.map((f) => ({
      name: stripExt(f.name),
      // Unity Texture2D coordinates start at bottom-left
      rect: {
        x: f.x,
        y: page.height - f.y - f.packedH,
        width: f.packedW,
        height: f.packedH
      },
      rotated: f.rotated,
      trimmed: f.trimmed,
      alignment: 0,
      pivot: { x: 0.5, y: 0.5 },
      border: { x: 0, y: 0, z: 0, w: 0 }
    }))
  }));

  const unityJson = {
    generator: "sprite-atlas-forge",
    version: "1.0.0",
    atlasName: atlas.name,
    pages
  };

  const csImporter = `// Generated by sprite-atlas-forge (https://github.com/AI-GrandFather/sprite-atlas-forge)
// Drop into Assets/Editor/SpriteAtlasForgeImporter.cs in your Unity project.
#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEngine;

public class SpriteAtlasForgeImporter : AssetPostprocessor
{
    [Serializable] private class RectData { public float x, y, width, height; }
    [Serializable] private class Vec2Data { public float x, y; }
    [Serializable] private class Vec4Data { public float x, y, z, w; }
    [Serializable] private class SpriteEntry {
        public string name;
        public RectData rect;
        public int alignment;
        public Vec2Data pivot;
        public Vec4Data border;
    }
    [Serializable] private class PageData {
        public string image;
        public int width, height;
        public SpriteEntry[] sprites;
    }
    [Serializable] private class AtlasData {
        public PageData[] pages;
    }

    void OnPreprocessTexture()
    {
        string dir = Path.GetDirectoryName(assetPath);
        string file = Path.GetFileName(assetPath);
        string metaPath = Path.Combine(dir ?? "", "${atlas.name}.unity.json");
        if (!File.Exists(metaPath)) return;

        var atlas = JsonUtility.FromJson<AtlasData>(File.ReadAllText(metaPath));
        if (atlas == null || atlas.pages == null) return;

        PageData match = null;
        foreach (var p in atlas.pages)
        {
            if (string.Equals(p.image, file, StringComparison.OrdinalIgnoreCase))
            {
                match = p;
                break;
            }
        }
        if (match == null) return;

        var importer = (TextureImporter)assetImporter;
        importer.textureType = TextureImporterType.Sprite;
        importer.spriteImportMode = SpriteImportMode.Multiple;
        importer.mipmapEnabled = false;

        var sheet = new List<SpriteMetaData>(match.sprites.Length);
        foreach (var s in match.sprites)
        {
            sheet.Add(new SpriteMetaData
            {
                name = s.name,
                rect = new Rect(s.rect.x, s.rect.y, s.rect.width, s.rect.height),
                alignment = s.alignment,
                pivot = new Vector2(s.pivot.x, s.pivot.y),
                border = new Vector4(s.border.x, s.border.y, s.border.z, s.border.w)
            });
        }
        importer.spritesheet = sheet.ToArray();
    }
}
#endif
`;

  return {
    format: "unity",
    files: [
      {
        filename: `${atlas.name}.unity.json`,
        content: JSON.stringify(unityJson, null, 2) + "\n"
      },
      {
        filename: "SpriteAtlasForgeImporter.cs",
        content: csImporter
      }
    ]
  };
}

/**
 * 4. Godot 4 AtlasTexture .tres resource files
 */
export function exportGodot(atlas) {
  const files = [];
  const index = [];
  const usedNames = new Set();

  for (const page of atlas.pages) {
    for (const f of page.frames) {
      let baseSlug = stripExt(f.name).replace(/[^a-zA-Z0-9_-]+/g, "_");
      if (usedNames.has(baseSlug)) {
        baseSlug = `${baseSlug}_p${page.pageIndex}`;
      }
      usedNames.add(baseSlug);

      const marginX = f.spriteSourceSize.x;
      const marginY = f.spriteSourceSize.y;
      const marginW = f.sourceSize.w - f.spriteSourceSize.w;
      const marginH = f.sourceSize.h - f.spriteSourceSize.h;
      const hasMargin = marginX > 0 || marginY > 0 || marginW > 0 || marginH > 0;

      const lines = [
        `[gd_resource type="AtlasTexture" load_steps=2 format=3]`,
        ``,
        `[ext_resource type="Texture2D" path="res://${page.imageFile}" id="1_atlas"]`,
        ``,
        `[resource]`,
        `atlas = ExtResource("1_atlas")`,
        `region = Rect2(${f.x}, ${f.y}, ${f.packedW}, ${f.packedH})`
      ];
      if (hasMargin) {
        lines.push(`margin = Rect2(${marginX}, ${marginY}, ${marginW}, ${marginH})`);
      }
      lines.push(`filter_clip = true`, ``);

      const filename = `godot/${baseSlug}.tres`;
      files.push({ filename, content: lines.join("\n") });
      index.push({
        sprite: f.name,
        resource: filename,
        atlas: page.imageFile,
        region: [f.x, f.y, f.packedW, f.packedH],
        rotated: f.rotated
      });
    }
  }

  files.push({
    filename: "godot/atlas_index.json",
    content: JSON.stringify({ generator: "sprite-atlas-forge", resources: index }, null, 2) + "\n"
  });

  return { format: "godot", files };
}

/**
 * 5. CSS Sprite Classes
 */
export function exportCss(atlas) {
  const lines = [
    `/* Generated by sprite-atlas-forge — ${atlas.name} */`,
    `.sprite {`,
    `  display: inline-block;`,
    `  background-repeat: no-repeat;`,
    `  image-rendering: pixelated;`,
    `}`,
    ``
  ];

  for (const page of atlas.pages) {
    lines.push(
      `.sprite-page-${page.pageIndex} {`,
      `  --atlas-width: ${page.width}px;`,
      `  --atlas-height: ${page.height}px;`,
      `  background-image: url("./${page.imageFile}");`,
      `  background-size: ${page.width}px ${page.height}px;`,
      `}`,
      ``
    );

    for (const f of page.frames) {
      const cls = slugify(f.name);
      lines.push(
        `.sprite-${cls} {`,
        `  width: ${f.packedW}px;`,
        `  height: ${f.packedH}px;`,
        `  background-image: url("./${page.imageFile}");`,
        `  background-position: -${f.x}px -${f.y}px;`
      );
      if (f.rotated) {
        lines.push(`  /* Packed 90deg clockwise in atlas */`);
      }
      lines.push(`}`, ``);
    }
  }

  return {
    format: "css",
    files: [
      {
        filename: `${atlas.name}.css`,
        content: lines.join("\n")
      }
    ]
  };
}

/**
 * 6. Normalized Manifest JSON with auto-detected animation sequences
 */
export function exportManifest(atlas) {
  const allFrames = atlas.pages.flatMap((p) =>
    p.frames.map((f) => ({
      name: f.name,
      pageIndex: p.pageIndex,
      imageFile: p.imageFile,
      x: f.x,
      y: f.y,
      w: f.packedW,
      h: f.packedH,
      sourceW: f.sourceW,
      sourceH: f.sourceH,
      outerX: f.outerX,
      outerY: f.outerY,
      outerW: f.outerW,
      outerH: f.outerH,
      rotated: f.rotated,
      trimmed: f.trimmed,
      extrude: f.extrude,
      sourceSize: f.sourceSize,
      spriteSourceSize: f.spriteSourceSize
    }))
  );

  const animations = detectAnimations(allFrames);

  const manifest = {
    generator: "sprite-atlas-forge",
    version: "1.0.0",
    name: atlas.name,
    generatedAt: atlas.generatedAt,
    options: atlas.options,
    stats: atlas.stats,
    pages: atlas.pages.map((p) => ({
      pageIndex: p.pageIndex,
      imageFile: p.imageFile,
      width: p.width,
      height: p.height,
      spriteCount: p.spriteCount,
      rotatedCount: p.rotatedCount,
      usedArea: p.usedArea,
      totalArea: p.totalArea,
      wastedPixels: p.wastedPixels,
      efficiency: p.efficiency,
      vramBytes: p.vramBytes,
      pngBytes: p.pngBytes ?? 0
    })),
    frames: allFrames,
    animations
  };

  return {
    format: "manifest",
    manifest,
    files: [
      {
        filename: `${atlas.name}.manifest.json`,
        content: JSON.stringify(manifest, null, 2) + "\n"
      }
    ]
  };
}

export function exportAtlas(atlas, format = "all") {
  const requested =
    format === "all"
      ? SUPPORTED_FORMATS
      : Array.isArray(format)
        ? format
        : String(format)
            .split(",")
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean);

  const results = [];
  for (const fmt of requested) {
    switch (fmt) {
      case "json-hash":
        results.push(exportJsonHash(atlas));
        break;
      case "phaser3":
        results.push(exportPhaser3(atlas));
        break;
      case "unity":
        results.push(exportUnity(atlas));
        break;
      case "godot":
        results.push(exportGodot(atlas));
        break;
      case "css":
        results.push(exportCss(atlas));
        break;
      case "manifest":
        results.push(exportManifest(atlas));
        break;
      default:
        throw new Error(
          `Unknown export format "${fmt}". Supported: ${SUPPORTED_FORMATS.join(", ")}, all`
        );
    }
  }
  return results;
}
