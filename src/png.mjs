import { inflateSync, deflateSync } from "node:zlib";

export const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

export const COLOR_TYPES = {
  0: "grayscale",
  2: "rgb",
  3: "indexed",
  4: "grayscale-alpha",
  6: "rgba"
};

export const FILTER_NAMES = ["none", "sub", "up", "average", "paeth"];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : (c >>> 1) >>> 0;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes, start = 0, end = bytes.length) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readUInt32BE(buf, offset) {
  return (
    ((buf[offset] << 24) >>> 0) +
    ((buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3])
  ) >>> 0;
}

function writeUInt32BE(buf, value, offset) {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function assertPngSignature(bytes) {
  if (bytes.length < 8) {
    throw new Error("Invalid PNG: buffer shorter than 8-byte PNG signature");
  }
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error(`Invalid PNG signature at byte ${i}`);
    }
  }
}

export function parseChunks(input, { strictCrc = true } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  assertPngSignature(bytes);

  const chunks = [];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = readUInt32BE(bytes, offset);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) {
      throw new Error(`Truncated PNG chunk "${type}" at offset ${offset}`);
    }
    const storedCrc = readUInt32BE(bytes, dataEnd);
    const computedCrc = crc32(bytes, offset + 4, dataEnd);
    if (strictCrc && storedCrc !== computedCrc) {
      throw new Error(
        `CRC mismatch in chunk "${type}": expected 0x${storedCrc.toString(16)}, got 0x${computedCrc.toString(16)}`
      );
    }
    chunks.push({
      type,
      length,
      data: bytes.subarray(dataStart, dataEnd),
      crc: storedCrc,
      crcValid: storedCrc === computedCrc
    });
    offset = dataEnd + 4;
    if (type === "IEND") break;
  }
  return chunks;
}

function makeChunk(type, data) {
  const chunk = new Uint8Array(12 + data.length);
  writeUInt32BE(chunk, data.length, 0);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const crc = crc32(chunk, 4, 8 + data.length);
  writeUInt32BE(chunk, crc, 8 + data.length);
  return chunk;
}

function channelsForColorType(colorType) {
  switch (colorType) {
    case 0: return 1; // Grayscale
    case 2: return 3; // RGB
    case 3: return 1; // Indexed
    case 4: return 2; // Grayscale + Alpha
    case 6: return 4; // RGBA
    default:
      throw new Error(`Unsupported PNG color type: ${colorType}`);
  }
}

function unfilterScanlines(raw, width, height, bpp, stride) {
  const out = new Uint8Array(height * stride);
  const expectedLength = height * (stride + 1);
  if (raw.length < expectedLength) {
    throw new Error(
      `Decompressed IDAT too short: got ${raw.length} bytes, expected ${expectedLength}`
    );
  }

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filterType = raw[rowStart];
    const dstOffset = y * stride;
    const prevOffset = (y - 1) * stride;

    switch (filterType) {
      case 0: {
        // None
        for (let i = 0; i < stride; i++) {
          out[dstOffset + i] = raw[rowStart + 1 + i];
        }
        break;
      }
      case 1: {
        // Sub
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? out[dstOffset + i - bpp] : 0;
          out[dstOffset + i] = (raw[rowStart + 1 + i] + left) & 0xff;
        }
        break;
      }
      case 2: {
        // Up
        for (let i = 0; i < stride; i++) {
          const up = y > 0 ? out[prevOffset + i] : 0;
          out[dstOffset + i] = (raw[rowStart + 1 + i] + up) & 0xff;
        }
        break;
      }
      case 3: {
        // Average
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? out[dstOffset + i - bpp] : 0;
          const up = y > 0 ? out[prevOffset + i] : 0;
          out[dstOffset + i] = (raw[rowStart + 1 + i] + ((left + up) >> 1)) & 0xff;
        }
        break;
      }
      case 4: {
        // Paeth
        for (let i = 0; i < stride; i++) {
          const left = i >= bpp ? out[dstOffset + i - bpp] : 0;
          const up = y > 0 ? out[prevOffset + i] : 0;
          const upLeft = y > 0 && i >= bpp ? out[prevOffset + i - bpp] : 0;
          out[dstOffset + i] = (raw[rowStart + 1 + i] + paethPredictor(left, up, upLeft)) & 0xff;
        }
        break;
      }
      default:
        throw new Error(`Unsupported PNG scanline filter type: ${filterType} on row ${y}`);
    }
  }
  return out;
}

function unpackSubByteRow(row, width, bitDepth) {
  const out = new Uint8Array(width);
  const mask = (1 << bitDepth) - 1;
  const pixelsPerByte = 8 / bitDepth;
  for (let x = 0; x < width; x++) {
    const byteIndex = Math.floor(x / pixelsPerByte);
    const shift = 8 - bitDepth * ((x % pixelsPerByte) + 1);
    out[x] = (row[byteIndex] >> shift) & mask;
  }
  return out;
}

export function decodePng(input, { strictCrc = true } = {}) {
  const chunks = parseChunks(input, { strictCrc });
  const ihdr = chunks.find((c) => c.type === "IHDR");
  if (!ihdr || ihdr.data.length < 13) {
    throw new Error("Invalid PNG: missing or malformed IHDR chunk");
  }

  const width = readUInt32BE(ihdr.data, 0);
  const height = readUInt32BE(ihdr.data, 4);
  const bitDepth = ihdr.data[8];
  const colorType = ihdr.data[9];
  const compression = ihdr.data[10];
  const filterMethod = ihdr.data[11];
  const interlace = ihdr.data[12];

  if (width === 0 || height === 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  if (compression !== 0 || filterMethod !== 0) {
    throw new Error(`Unsupported PNG compression/filter method: ${compression}/${filterMethod}`);
  }
  if (interlace !== 0) {
    throw new Error("Interlaced (Adam7) PNGs are not supported; please save as non-interlaced PNG");
  }
  if (bitDepth !== 8 && !((colorType === 0 || colorType === 3) && (bitDepth === 1 || bitDepth === 2 || bitDepth === 4))) {
    throw new Error(`Unsupported PNG bit depth ${bitDepth} for color type ${colorType}`);
  }

  const plteChunk = chunks.find((c) => c.type === "PLTE");
  const trnsChunk = chunks.find((c) => c.type === "tRNS");
  const idatChunks = chunks.filter((c) => c.type === "IDAT");
  if (idatChunks.length === 0) {
    throw new Error("Invalid PNG: missing IDAT chunk");
  }

  let totalIdat = 0;
  for (const c of idatChunks) totalIdat += c.data.length;
  const compressed = new Uint8Array(totalIdat);
  let pos = 0;
  for (const c of idatChunks) {
    compressed.set(c.data, pos);
    pos += c.data.length;
  }

  const raw = new Uint8Array(inflateSync(compressed));
  const channels = channelsForColorType(colorType);
  const bitsPerPixel = channels * bitDepth;
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const stride = Math.ceil((width * bitsPerPixel) / 8);

  const pixels = unfilterScanlines(raw, width, height, bpp, stride);
  const rgba = new Uint8Array(width * height * 4);

  if (colorType === 6) {
    rgba.set(pixels);
  } else if (colorType === 2) {
    let tr = -1, tg = -1, tb = -1;
    if (trnsChunk && trnsChunk.data.length >= 6) {
      tr = (trnsChunk.data[0] << 8) | trnsChunk.data[1];
      tg = (trnsChunk.data[2] << 8) | trnsChunk.data[3];
      tb = (trnsChunk.data[4] << 8) | trnsChunk.data[5];
    }
    for (let i = 0, j = 0; i < width * height; i++, j += 3) {
      const r = pixels[j];
      const g = pixels[j + 1];
      const b = pixels[j + 2];
      const dst = i * 4;
      rgba[dst] = r;
      rgba[dst + 1] = g;
      rgba[dst + 2] = b;
      rgba[dst + 3] = (r === tr && g === tg && b === tb) ? 0 : 255;
    }
  } else if (colorType === 0) {
    let tGray = -1;
    if (trnsChunk && trnsChunk.data.length >= 2) {
      tGray = (trnsChunk.data[0] << 8) | trnsChunk.data[1];
    }
    const maxVal = (1 << bitDepth) - 1;
    for (let y = 0; y < height; y++) {
      const rowSlice = pixels.subarray(y * stride, (y + 1) * stride);
      const samples = bitDepth === 8 ? rowSlice : unpackSubByteRow(rowSlice, width, bitDepth);
      for (let x = 0; x < width; x++) {
        const sample = samples[x];
        const v = bitDepth === 8 ? sample : Math.round((sample / maxVal) * 255);
        const dst = (y * width + x) * 4;
        rgba[dst] = v;
        rgba[dst + 1] = v;
        rgba[dst + 2] = v;
        rgba[dst + 3] = sample === tGray ? 0 : 255;
      }
    }
  } else if (colorType === 4) {
    for (let i = 0, j = 0; i < width * height; i++, j += 2) {
      const v = pixels[j];
      const a = pixels[j + 1];
      const dst = i * 4;
      rgba[dst] = v;
      rgba[dst + 1] = v;
      rgba[dst + 2] = v;
      rgba[dst + 3] = a;
    }
  } else if (colorType === 3) {
    if (!plteChunk) {
      throw new Error("Invalid Indexed PNG: missing PLTE chunk");
    }
    const plte = plteChunk.data;
    const paletteEntries = Math.floor(plte.length / 3);
    const trns = trnsChunk ? trnsChunk.data : null;

    for (let y = 0; y < height; y++) {
      const rowSlice = pixels.subarray(y * stride, (y + 1) * stride);
      const indices = bitDepth === 8 ? rowSlice : unpackSubByteRow(rowSlice, width, bitDepth);
      for (let x = 0; x < width; x++) {
        const idx = indices[x];
        if (idx >= paletteEntries) {
          throw new Error(`Palette index ${idx} out of range (palette has ${paletteEntries} entries)`);
        }
        const dst = (y * width + x) * 4;
        rgba[dst] = plte[idx * 3];
        rgba[dst + 1] = plte[idx * 3 + 1];
        rgba[dst + 2] = plte[idx * 3 + 2];
        rgba[dst + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }

  return {
    width,
    height,
    data: rgba,
    colorType,
    colorTypeName: COLOR_TYPES[colorType] ?? "unknown",
    bitDepth,
    chunks: chunks.map((c) => ({ type: c.type, length: c.length, crcValid: c.crcValid }))
  };
}

function applyRowFilter(filterType, row, prevRow, stride, bpp, out) {
  out[0] = filterType;
  let score = 0;

  if (filterType === 0) {
    for (let i = 0; i < stride; i++) {
      const v = row[i];
      out[i + 1] = v;
      score += v < 128 ? v : 256 - v;
    }
  } else if (filterType === 1) {
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? row[i - bpp] : 0;
      const v = (row[i] - left) & 0xff;
      out[i + 1] = v;
      score += v < 128 ? v : 256 - v;
    }
  } else if (filterType === 2) {
    for (let i = 0; i < stride; i++) {
      const up = prevRow ? prevRow[i] : 0;
      const v = (row[i] - up) & 0xff;
      out[i + 1] = v;
      score += v < 128 ? v : 256 - v;
    }
  } else if (filterType === 3) {
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? row[i - bpp] : 0;
      const up = prevRow ? prevRow[i] : 0;
      const v = (row[i] - ((left + up) >> 1)) & 0xff;
      out[i + 1] = v;
      score += v < 128 ? v : 256 - v;
    }
  } else if (filterType === 4) {
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? row[i - bpp] : 0;
      const up = prevRow ? prevRow[i] : 0;
      const upLeft = prevRow && i >= bpp ? prevRow[i - bpp] : 0;
      const v = (row[i] - paethPredictor(left, up, upLeft)) & 0xff;
      out[i + 1] = v;
      score += v < 128 ? v : 256 - v;
    }
  } else {
    throw new Error(`Invalid PNG filter type: ${filterType}`);
  }

  return score;
}

function resolveFilterOption(filter) {
  if (filter === undefined || filter === "auto") return -1;
  if (typeof filter === "number" && filter >= 0 && filter <= 4) return filter;
  if (typeof filter === "string") {
    const idx = FILTER_NAMES.indexOf(filter.toLowerCase());
    if (idx !== -1) return idx;
  }
  throw new Error(`Unknown PNG filter option: ${filter}`);
}

export function encodePng(img, options = {}) {
  const { width, height, data } = img;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Invalid image dimensions: ${width}x${height}`);
  }
  const colorType = options.colorType ?? 6;
  const compressionLevel = options.compressionLevel ?? 6;
  const forcedFilter = resolveFilterOption(options.filter ?? "auto");

  const channels = channelsForColorType(colorType);
  const stride = width * channels;
  const bpp = channels;

  let pixelBytes;
  const extraChunks = [];

  if (colorType === 6) {
    if (data.length !== width * height * 4) {
      throw new Error(`Expected ${width * height * 4} RGBA bytes, got ${data.length}`);
    }
    pixelBytes = data;
  } else if (colorType === 2) {
    pixelBytes = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      pixelBytes[i * 3] = data[i * 4];
      pixelBytes[i * 3 + 1] = data[i * 4 + 1];
      pixelBytes[i * 3 + 2] = data[i * 4 + 2];
    }
    if (options.trns) {
      extraChunks.push(makeChunk("tRNS", options.trns));
    }
  } else if (colorType === 0) {
    pixelBytes = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      pixelBytes[i] = data[i * 4];
    }
    if (options.trns) {
      extraChunks.push(makeChunk("tRNS", options.trns));
    }
  } else if (colorType === 4) {
    pixelBytes = new Uint8Array(width * height * 2);
    for (let i = 0; i < width * height; i++) {
      pixelBytes[i * 2] = data[i * 4];
      pixelBytes[i * 2 + 1] = data[i * 4 + 3];
    }
  } else if (colorType === 3) {
    if (!options.palette || !options.indices) {
      throw new Error("Indexed PNG encoding requires options.palette and options.indices");
    }
    pixelBytes = options.indices;
    extraChunks.push(makeChunk("PLTE", options.palette));
    if (options.trns) {
      extraChunks.push(makeChunk("tRNS", options.trns));
    }
  } else {
    throw new Error(`Unsupported encode colorType: ${colorType}`);
  }

  const filtered = new Uint8Array(height * (stride + 1));
  const scratch = new Uint8Array(stride + 1);
  const bestBuf = new Uint8Array(stride + 1);

  for (let y = 0; y < height; y++) {
    const row = pixelBytes.subarray(y * stride, (y + 1) * stride);
    const prevRow = y > 0 ? pixelBytes.subarray((y - 1) * stride, y * stride) : null;
    const dstOffset = y * (stride + 1);

    if (forcedFilter !== -1) {
      applyRowFilter(forcedFilter, row, prevRow, stride, bpp, scratch);
      filtered.set(scratch, dstOffset);
    } else {
      let bestScore = Infinity;
      for (let f = 0; f < 5; f++) {
        const score = applyRowFilter(f, row, prevRow, stride, bpp, scratch);
        if (score < bestScore) {
          bestScore = score;
          bestBuf.set(scratch);
        }
      }
      filtered.set(bestBuf, dstOffset);
    }
  }

  const ihdrData = new Uint8Array(13);
  writeUInt32BE(ihdrData, width, 0);
  writeUInt32BE(ihdrData, height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = colorType;
  ihdrData[10] = 0; // deflate
  ihdrData[11] = 0; // adaptive filtering
  ihdrData[12] = 0; // no interlace

  const compressed = new Uint8Array(deflateSync(filtered, { level: compressionLevel }));

  const chunks = [
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdrData),
    ...extraChunks,
    makeChunk("IDAT", compressed),
    makeChunk("IEND", new Uint8Array(0))
  ];

  let totalLength = 0;
  for (const part of chunks) totalLength += part.length;
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of chunks) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

export function createImage(width, height, fill = [0, 0, 0, 0]) {
  const data = new Uint8Array(width * height * 4);
  const [r, g, b, a] = fill;
  if (r !== 0 || g !== 0 || b !== 0 || a !== 0) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return { width, height, data };
}

export function trimTransparent(img, { alphaThreshold = 0 } = {}) {
  const { width, height, data } = img;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const alpha = data[rowOffset + x * 4 + 3];
      if (alpha > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return {
      width: 1,
      height: 1,
      data: new Uint8Array(4),
      trimmed: true,
      empty: true,
      sourceSize: { w: width, h: height },
      spriteSourceSize: { x: 0, y: 0, w: 1, h: 1 }
    };
  }

  const trimW = maxX - minX + 1;
  const trimH = maxY - minY + 1;
  const trimmed = minX > 0 || minY > 0 || trimW < width || trimH < height;

  if (!trimmed) {
    return {
      width,
      height,
      data: new Uint8Array(data),
      trimmed: false,
      empty: false,
      sourceSize: { w: width, h: height },
      spriteSourceSize: { x: 0, y: 0, w: width, h: height }
    };
  }

  const out = new Uint8Array(trimW * trimH * 4);
  for (let y = 0; y < trimH; y++) {
    const srcStart = ((minY + y) * width + minX) * 4;
    const dstStart = y * trimW * 4;
    out.set(data.subarray(srcStart, srcStart + trimW * 4), dstStart);
  }

  return {
    width: trimW,
    height: trimH,
    data: out,
    trimmed: true,
    empty: false,
    sourceSize: { w: width, h: height },
    spriteSourceSize: { x: minX, y: minY, w: trimW, h: trimH }
  };
}

function copyPixel(dst, dstX, dstY, src, srcX, srcY) {
  if (dstX < 0 || dstY < 0 || dstX >= dst.width || dstY >= dst.height) return;
  const si = (srcY * src.width + srcX) * 4;
  const di = (dstY * dst.width + dstX) * 4;
  dst.data[di] = src.data[si];
  dst.data[di + 1] = src.data[si + 1];
  dst.data[di + 2] = src.data[si + 2];
  dst.data[di + 3] = src.data[si + 3];
}

function copyDstPixel(img, dstX, dstY, srcX, srcY) {
  if (dstX < 0 || dstY < 0 || dstX >= img.width || dstY >= img.height) return;
  const si = (srcY * img.width + srcX) * 4;
  const di = (dstY * img.width + dstX) * 4;
  img.data[di] = img.data[si];
  img.data[di + 1] = img.data[si + 1];
  img.data[di + 2] = img.data[si + 2];
  img.data[di + 3] = img.data[si + 3];
}

/**
 * Blit src RGBA image into dst RGBA image at (x, y).
 * If rotate90 is true, rotates 90 degrees clockwise so (sx, sy) -> (src.height - 1 - sy, sx),
 * occupying (src.height x src.width) pixels in dst.
 * If extrude > 0, repeats the 4 edges and 4 corners outward by extrude pixels to prevent
 * bilinear texture bleeding in WebGL/Unity/Godot.
 */
export function blit(dst, src, x, y, options = {}) {
  let rotate90 = false;
  let extrude = 0;
  if (typeof options === "boolean") {
    rotate90 = options;
    extrude = arguments[5] ?? 0;
  } else if (options && typeof options === "object") {
    rotate90 = Boolean(options.rotate90);
    extrude = options.extrude ?? 0;
  }

  const placedW = rotate90 ? src.height : src.width;
  const placedH = rotate90 ? src.width : src.height;

  if (!rotate90) {
    for (let sy = 0; sy < src.height; sy++) {
      for (let sx = 0; sx < src.width; sx++) {
        copyPixel(dst, x + sx, y + sy, src, sx, sy);
      }
    }
  } else {
    for (let sy = 0; sy < src.height; sy++) {
      const dx = src.height - 1 - sy;
      for (let sx = 0; sx < src.width; sx++) {
        copyPixel(dst, x + dx, y + sx, src, sx, sy);
      }
    }
  }

  if (extrude > 0 && placedW > 0 && placedH > 0) {
    const left = x;
    const right = x + placedW - 1;
    const top = y;
    const bottom = y + placedH - 1;

    // Top and bottom edges
    for (let e = 1; e <= extrude; e++) {
      for (let px = left; px <= right; px++) {
        copyDstPixel(dst, px, top - e, px, top);
        copyDstPixel(dst, px, bottom + e, px, bottom);
      }
    }
    // Left and right edges
    for (let e = 1; e <= extrude; e++) {
      for (let py = top; py <= bottom; py++) {
        copyDstPixel(dst, left - e, py, left, py);
        copyDstPixel(dst, right + e, py, right, py);
      }
    }
    // Four corners
    for (let ey = 1; ey <= extrude; ey++) {
      for (let ex = 1; ex <= extrude; ex++) {
        copyDstPixel(dst, left - ex, top - ey, left, top);
        copyDstPixel(dst, right + ex, top - ey, right, top);
        copyDstPixel(dst, left - ex, bottom + ey, left, bottom);
        copyDstPixel(dst, right + ex, bottom + ey, right, bottom);
      }
    }
  }

  return { x, y, w: placedW, h: placedH, rotated: rotate90, extrude };
}

export function inspectPng(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const decoded = decodePng(bytes);
  const totalPixels = decoded.width * decoded.height;
  let transparentPixels = 0;
  let semiTransparentPixels = 0;

  for (let i = 3; i < decoded.data.length; i += 4) {
    const a = decoded.data[i];
    if (a === 0) transparentPixels++;
    else if (a < 255) semiTransparentPixels++;
  }

  const rawRgbaBytes = totalPixels * 4;
  return {
    width: decoded.width,
    height: decoded.height,
    bitDepth: decoded.bitDepth,
    colorType: decoded.colorType,
    colorTypeName: decoded.colorTypeName,
    fileBytes: bytes.length,
    rawRgbaBytes,
    vramBytes: rawRgbaBytes,
    compressionRatio: Number((bytes.length / rawRgbaBytes).toFixed(4)),
    totalPixels,
    transparentPixels,
    semiTransparentPixels,
    opaquePixels: totalPixels - transparentPixels - semiTransparentPixels,
    transparentPercent: Number(((transparentPixels / totalPixels) * 100).toFixed(2)),
    chunks: decoded.chunks
  };
}
