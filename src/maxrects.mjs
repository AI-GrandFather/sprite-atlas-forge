/**
 * MaxRects 2D Rectangle Bin-Packing Engine
 * Supports Best-Short-Side-Fit (BSSF) and Best-Area-Fit (BAF),
 * optional 90-degree rotation, padding, edge extrusion, power-of-two sizing,
 * shrink-to-fit page compaction, and automatic multi-page atlas overflow.
 */

export function nextPowerOfTwo(n) {
  if (n <= 1) return 1;
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

function isContainedIn(a, b) {
  return (
    a.x >= b.x &&
    a.y >= b.y &&
    a.x + a.width <= b.x + b.width &&
    a.y + a.height <= b.y + b.height
  );
}

export class MaxRectsBin {
  constructor(width, height, options = {}) {
    this.width = width;
    this.height = height;
    this.padding = options.padding ?? 2;
    this.extrude = options.extrude ?? 0;
    this.allowRotation = Boolean(options.allowRotation);
    this.heuristic = options.heuristic ?? "bssf";

    // Virtual bin adds one padding margin on the right & bottom so adjacent sprites
    // maintain exact spacing without wasting trailing padding on the outer atlas edge.
    this.virtualWidth = width + this.padding;
    this.virtualHeight = height + this.padding;
    this.freeRectangles = [
      { x: 0, y: 0, width: this.virtualWidth, height: this.virtualHeight }
    ];
    this.usedRectangles = [];
    this.placements = [];
  }

  insert(w, h, payload = null) {
    const outerW = w + this.extrude * 2;
    const outerH = h + this.extrude * 2;
    const reqW = outerW + this.padding;
    const reqH = outerH + this.padding;

    const best = this._findBestPosition(reqW, reqH, w !== h && this.allowRotation);
    if (!best) return null;

    this._placeRect(best.node);

    const rotated = best.rotated;
    const placedW = rotated ? h : w;
    const placedH = rotated ? w : h;
    const placedOuterW = rotated ? outerH : outerW;
    const placedOuterH = rotated ? outerW : outerH;

    const placement = {
      x: best.node.x + this.extrude,
      y: best.node.y + this.extrude,
      w: placedW,
      h: placedH,
      sourceW: w,
      sourceH: h,
      outerX: best.node.x,
      outerY: best.node.y,
      outerW: placedOuterW,
      outerH: placedOuterH,
      rotated,
      extrude: this.extrude,
      payload
    };

    this.placements.push(placement);
    return placement;
  }

  _findBestPosition(reqW, reqH, canRotate) {
    let bestNode = null;
    let bestScore1 = Infinity;
    let bestScore2 = Infinity;
    let bestRotated = false;

    for (let i = 0; i < this.freeRectangles.length; i++) {
      const free = this.freeRectangles[i];

      // Normal orientation
      if (free.width >= reqW && free.height >= reqH) {
        const { score1, score2 } = this._score(free, reqW, reqH);
        if (score1 < bestScore1 || (score1 === bestScore1 && score2 < bestScore2)) {
          bestNode = { x: free.x, y: free.y, width: reqW, height: reqH };
          bestScore1 = score1;
          bestScore2 = score2;
          bestRotated = false;
        }
      }

      // 90-degree rotated orientation
      if (canRotate && free.width >= reqH && free.height >= reqW) {
        const { score1, score2 } = this._score(free, reqH, reqW);
        if (score1 < bestScore1 || (score1 === bestScore1 && score2 < bestScore2)) {
          bestNode = { x: free.x, y: free.y, width: reqH, height: reqW };
          bestScore1 = score1;
          bestScore2 = score2;
          bestRotated = true;
        }
      }
    }

    if (!bestNode) return null;
    return { node: bestNode, rotated: bestRotated };
  }

  _score(free, reqW, reqH) {
    const leftoverHoriz = Math.abs(free.width - reqW);
    const leftoverVert = Math.abs(free.height - reqH);
    const shortSideFit = Math.min(leftoverHoriz, leftoverVert);
    const longSideFit = Math.max(leftoverHoriz, leftoverVert);

    if (this.heuristic === "baf") {
      const areaFit = free.width * free.height - reqW * reqH;
      return { score1: areaFit, score2: shortSideFit };
    }
    // Default: Best Short Side Fit (BSSF)
    return { score1: shortSideFit, score2: longSideFit };
  }

  _placeRect(node) {
    let numToProcess = this.freeRectangles.length;
    for (let i = 0; i < numToProcess; i++) {
      if (this._splitFreeNode(this.freeRectangles[i], node)) {
        this.freeRectangles.splice(i, 1);
        i--;
        numToProcess--;
      }
    }
    this._pruneFreeList();
    this.usedRectangles.push(node);
  }

  _splitFreeNode(freeNode, usedNode) {
    if (
      usedNode.x >= freeNode.x + freeNode.width ||
      usedNode.x + usedNode.width <= freeNode.x ||
      usedNode.y >= freeNode.y + freeNode.height ||
      usedNode.y + usedNode.height <= freeNode.y
    ) {
      return false;
    }

    if (usedNode.x < freeNode.x + freeNode.width && usedNode.x + usedNode.width > freeNode.x) {
      // New node above the used node
      if (usedNode.y > freeNode.y && usedNode.y < freeNode.y + freeNode.height) {
        this.freeRectangles.push({
          x: freeNode.x,
          y: freeNode.y,
          width: freeNode.width,
          height: usedNode.y - freeNode.y
        });
      }
      // New node below the used node
      if (usedNode.y + usedNode.height < freeNode.y + freeNode.height) {
        this.freeRectangles.push({
          x: freeNode.x,
          y: usedNode.y + usedNode.height,
          width: freeNode.width,
          height: freeNode.y + freeNode.height - (usedNode.y + usedNode.height)
        });
      }
    }

    if (usedNode.y < freeNode.y + freeNode.height && usedNode.y + usedNode.height > freeNode.y) {
      // New node to the left of the used node
      if (usedNode.x > freeNode.x && usedNode.x < freeNode.x + freeNode.width) {
        this.freeRectangles.push({
          x: freeNode.x,
          y: freeNode.y,
          width: usedNode.x - freeNode.x,
          height: freeNode.height
        });
      }
      // New node to the right of the used node
      if (usedNode.x + usedNode.width < freeNode.x + freeNode.width) {
        this.freeRectangles.push({
          x: usedNode.x + usedNode.width,
          y: freeNode.y,
          width: freeNode.x + freeNode.width - (usedNode.x + usedNode.width),
          height: freeNode.height
        });
      }
    }

    return true;
  }

  _pruneFreeList() {
    for (let i = 0; i < this.freeRectangles.length; i++) {
      for (let j = i + 1; j < this.freeRectangles.length; j++) {
        if (isContainedIn(this.freeRectangles[i], this.freeRectangles[j])) {
          this.freeRectangles.splice(i, 1);
          i--;
          break;
        }
        if (isContainedIn(this.freeRectangles[j], this.freeRectangles[i])) {
          this.freeRectangles.splice(j, 1);
          j--;
        }
      }
    }
  }
}

function tryPackAllInto(sprites, width, height, binOptions) {
  const bin = new MaxRectsBin(width, height, binOptions);
  for (const s of sprites) {
    const placed = bin.insert(s.w, s.h, s);
    if (!placed) return null;
  }
  return bin;
}

function buildPotCandidates(minW, minH, maxWidth, maxHeight) {
  const widths = [];
  for (let w = nextPowerOfTwo(Math.max(1, minW)); w <= maxWidth; w <<= 1) {
    widths.push(w);
  }
  if (widths.length === 0 || widths[widths.length - 1] < maxWidth) {
    const maxPotW = nextPowerOfTwo(maxWidth);
    if (maxPotW <= maxWidth && !widths.includes(maxPotW)) widths.push(maxPotW);
  }

  const heights = [];
  for (let h = nextPowerOfTwo(Math.max(1, minH)); h <= maxHeight; h <<= 1) {
    heights.push(h);
  }
  if (heights.length === 0 || heights[heights.length - 1] < maxHeight) {
    const maxPotH = nextPowerOfTwo(maxHeight);
    if (maxPotH <= maxHeight && !heights.includes(maxPotH)) heights.push(maxPotH);
  }

  const pairs = [];
  for (const w of widths) {
    for (const h of heights) {
      pairs.push({ w, h, area: w * h, aspect: Math.max(w / h, h / w) });
    }
  }
  pairs.sort((a, b) => a.area - b.area || a.aspect - b.aspect || a.w - b.w);
  return pairs;
}

function computePageMetrics(pageIndex, width, height, placements) {
  let usedArea = 0;
  let outerUsedArea = 0;
  let rotatedCount = 0;
  for (const p of placements) {
    usedArea += p.w * p.h;
    outerUsedArea += p.outerW * p.outerH;
    if (p.rotated) rotatedCount++;
  }
  const totalArea = width * height;
  const wastedPixels = Math.max(0, totalArea - usedArea);
  const efficiency = totalArea > 0 ? Number(((usedArea / totalArea) * 100).toFixed(2)) : 0;
  const vramBytes = totalArea * 4; // RGBA8888

  return {
    pageIndex,
    width,
    height,
    placements,
    spriteCount: placements.length,
    rotatedCount,
    usedArea,
    outerUsedArea,
    totalArea,
    wastedPixels,
    efficiency,
    vramBytes
  };
}

/**
 * Pack a list of sprites ({ id/name, w, h, ... }) into one or more atlas pages.
 */
export function packSprites(sprites, options = {}) {
  const maxWidth = options.maxWidth ?? options.maxSize ?? 2048;
  const maxHeight = options.maxHeight ?? options.maxSize ?? 2048;
  const padding = options.padding ?? 2;
  const extrude = options.extrude ?? 0;
  const powerOfTwo = Boolean(options.powerOfTwo);
  const allowRotation = Boolean(options.allowRotation);
  const heuristic = options.heuristic ?? "bssf";
  const shrinkToFit = options.shrinkToFit ?? true;

  if (!Array.isArray(sprites) || sprites.length === 0) {
    throw new Error("packSprites requires a non-empty array of sprites");
  }

  const effectiveMaxW = powerOfTwo ? (1 << Math.floor(Math.log2(maxWidth))) : maxWidth;
  const effectiveMaxH = powerOfTwo ? (1 << Math.floor(Math.log2(maxHeight))) : maxHeight;

  for (const s of sprites) {
    const reqW = s.w + extrude * 2;
    const reqH = s.h + extrude * 2;
    const fitsNormal = reqW <= effectiveMaxW && reqH <= effectiveMaxH;
    const fitsRotated = allowRotation && reqH <= effectiveMaxW && reqW <= effectiveMaxH;
    if (!fitsNormal && !fitsRotated) {
      throw new Error(
        `Sprite "${s.name ?? s.id ?? "unnamed"}" (${s.w}x${s.h} + extrude ${extrude}) exceeds maximum atlas size ${effectiveMaxW}x${effectiveMaxH}`
      );
    }
  }

  // Deterministic descending sort: max dimension, then area, then name
  const remaining = [...sprites].sort((a, b) => {
    const maxA = Math.max(a.w, a.h);
    const maxB = Math.max(b.w, b.h);
    if (maxB !== maxA) return maxB - maxA;
    const areaDiff = b.w * b.h - a.w * a.h;
    if (areaDiff !== 0) return areaDiff;
    return String(a.name ?? a.id ?? "").localeCompare(String(b.name ?? b.id ?? ""));
  });

  const binOptions = { padding, extrude, allowRotation, heuristic };
  const pages = [];

  while (remaining.length > 0) {
    const pageIndex = pages.length;
    const fullBin = new MaxRectsBin(effectiveMaxW, effectiveMaxH, binOptions);
    const packedOnPage = [];
    const nextRemaining = [];

    for (const s of remaining) {
      const placed = fullBin.insert(s.w, s.h, s);
      if (placed) {
        packedOnPage.push(s);
      } else {
        nextRemaining.push(s);
      }
    }

    if (packedOnPage.length === 0) {
      throw new Error("MaxRects failed to place any remaining sprite on a fresh page");
    }

    let finalWidth = effectiveMaxW;
    let finalHeight = effectiveMaxH;
    let finalPlacements = fullBin.placements;

    if (shrinkToFit) {
      if (powerOfTwo) {
        let minItemW = 1;
        let minItemH = 1;
        let totalItemArea = 0;
        for (const s of packedOnPage) {
          const ow = s.w + extrude * 2;
          const oh = s.h + extrude * 2;
          totalItemArea += ow * oh;
          if (!allowRotation) {
            minItemW = Math.max(minItemW, ow);
            minItemH = Math.max(minItemH, oh);
          } else {
            const minSide = Math.min(ow, oh);
            minItemW = Math.max(minItemW, minSide);
            minItemH = Math.max(minItemH, minSide);
          }
        }
        const candidates = buildPotCandidates(minItemW, minItemH, effectiveMaxW, effectiveMaxH);
        for (const cand of candidates) {
          if (cand.area < totalItemArea) continue;
          const trial = tryPackAllInto(packedOnPage, cand.w, cand.h, binOptions);
          if (trial) {
            finalWidth = cand.w;
            finalHeight = cand.h;
            finalPlacements = trial.placements;
            break;
          }
        }
      } else {
        // Compute tight bounding box of placed sprites
        let tightW = 1;
        let tightH = 1;
        for (const p of finalPlacements) {
          tightW = Math.max(tightW, p.outerX + p.outerW);
          tightH = Math.max(tightH, p.outerY + p.outerH);
        }
        finalWidth = tightW;
        finalHeight = tightH;
      }
    }

    pages.push(computePageMetrics(pageIndex, finalWidth, finalHeight, finalPlacements));
    remaining.length = 0;
    remaining.push(...nextRemaining);
  }

  let totalUsedArea = 0;
  let totalArea = 0;
  let totalVramBytes = 0;
  let totalRotated = 0;
  for (const page of pages) {
    totalUsedArea += page.usedArea;
    totalArea += page.totalArea;
    totalVramBytes += page.vramBytes;
    totalRotated += page.rotatedCount;
  }

  return {
    pages,
    stats: {
      pageCount: pages.length,
      spriteCount: sprites.length,
      rotatedCount: totalRotated,
      usedArea: totalUsedArea,
      totalArea,
      wastedPixels: Math.max(0, totalArea - totalUsedArea),
      efficiency: totalArea > 0 ? Number(((totalUsedArea / totalArea) * 100).toFixed(2)) : 0,
      vramBytes: totalVramBytes
    },
    options: {
      maxWidth: effectiveMaxW,
      maxHeight: effectiveMaxH,
      padding,
      extrude,
      powerOfTwo,
      allowRotation,
      heuristic,
      shrinkToFit
    }
  };
}
