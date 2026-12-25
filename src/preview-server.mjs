import http from "node:http";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

async function loadManifestFromDir(outDir) {
  const entries = await readdir(outDir);
  const manifestFile = entries.find((f) => f.endsWith(".manifest.json"));
  if (!manifestFile) {
    throw new Error(
      `No *.manifest.json found in "${outDir}". Run "sprite-atlas pack" with --format all or manifest first.`
    );
  }
  const raw = await readFile(path.join(outDir, manifestFile), "utf8");
  return JSON.parse(raw);
}

export const PREVIEW_CLIENT_SCRIPT = `
(function () {
  var state = {
    manifest: null,
    pageIndex: 0,
    zoom: 1,
    showBoxes: true,
    showTrim: true,
    showExtrude: true,
    hoveredFrame: null,
    selectedFrame: null,
    pageImages: {},
    animName: "",
    animPlaying: true,
    animFps: 8,
    animFrameIdx: 0,
    animZoom: 3,
    animLastTick: 0
  };

  var atlasCanvas = document.getElementById("atlasCanvas");
  var atlasCtx = atlasCanvas.getContext("2d");
  var animCanvas = document.getElementById("animCanvas");
  var animCtx = animCanvas.getContext("2d");

  function fmtBytes(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(2) + " MB";
  }

  function getPage() {
    if (!state.manifest || !state.manifest.pages.length) return null;
    return state.manifest.pages[state.pageIndex] || state.manifest.pages[0];
  }

  function getPageFrames(pageIndex) {
    if (!state.manifest) return [];
    return state.manifest.frames.filter(function (f) { return f.pageIndex === pageIndex; });
  }

  function renderStats() {
    var m = state.manifest;
    var s = m.stats;
    var p = getPage();
    document.getElementById("atlasTitle").textContent = m.name + " — Atlas Studio";
    document.getElementById("statPages").textContent = String(s.pageCount);
    document.getElementById("statSprites").textContent = String(s.spriteCount);
    document.getElementById("statEfficiency").textContent = s.efficiency.toFixed(1) + "%";
    document.getElementById("statVram").textContent = fmtBytes(s.vramBytes);
    document.getElementById("statWasted").textContent = s.wastedPixels.toLocaleString() + " px";
    document.getElementById("statPageDim").textContent = p ? (p.width + " x " + p.height + " px") : "-";
  }

  function renderPageTabs() {
    var container = document.getElementById("pageTabs");
    container.innerHTML = "";
    state.manifest.pages.forEach(function (page, idx) {
      var btn = document.createElement("button");
      btn.className = "tab-btn" + (idx === state.pageIndex ? " active" : "");
      btn.textContent = "Page " + idx + " (" + page.width + "x" + page.height + ", " + page.efficiency + "%)";
      btn.addEventListener("click", function () {
        state.pageIndex = idx;
        renderPageTabs();
        renderStats();
        drawAtlas();
      });
      container.appendChild(btn);
    });
  }

  function renderInspector(frame) {
    var el = document.getElementById("inspectorBody");
    if (!frame) {
      el.innerHTML = "<p class='muted'>Hover or click any sprite on the atlas canvas to inspect frame coordinates, trim offsets, rotation, and extrusion.</p>";
      return;
    }
    var trimOffset = frame.spriteSourceSize.x + ", " + frame.spriteSourceSize.y;
    var srcSize = frame.sourceSize.w + " x " + frame.sourceSize.h;
    el.innerHTML =
      "<div class='kv'><span>Sprite</span><strong>" + frame.name + "</strong></div>" +
      "<div class='kv'><span>Atlas Rect</span><code>" + frame.x + ", " + frame.y + " (" + frame.w + "x" + frame.h + ")</code></div>" +
      "<div class='kv'><span>Source Size</span><code>" + srcSize + "</code></div>" +
      "<div class='kv'><span>Trimmed</span><code>" + (frame.trimmed ? "Yes (offset " + trimOffset + ")" : "No") + "</code></div>" +
      "<div class='kv'><span>Rotated 90°</span><code>" + (frame.rotated ? "Yes" : "No") + "</code></div>" +
      "<div class='kv'><span>Extrude</span><code>" + frame.extrude + " px</code></div>";
  }

  function drawAtlas() {
    var page = getPage();
    if (!page) return;
    var img = state.pageImages[page.pageIndex];
    var w = Math.max(1, Math.round(page.width * state.zoom));
    var h = Math.max(1, Math.round(page.height * state.zoom));
    atlasCanvas.width = w;
    atlasCanvas.height = h;
    atlasCtx.imageSmoothingEnabled = false;
    atlasCtx.clearRect(0, 0, w, h);

    if (img && img.complete) {
      atlasCtx.drawImage(img, 0, 0, w, h);
    }

    var frames = getPageFrames(page.pageIndex);
    var z = state.zoom;
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i];
      var isHot = state.hoveredFrame && state.hoveredFrame.name === f.name;
      var isSel = state.selectedFrame && state.selectedFrame.name === f.name;

      if (state.showExtrude && f.extrude > 0) {
        atlasCtx.strokeStyle = "rgba(250, 204, 21, 0.55)";
        atlasCtx.lineWidth = 1;
        atlasCtx.strokeRect(
          f.outerX * z + 0.5,
          f.outerY * z + 0.5,
          f.outerW * z - 1,
          f.outerH * z - 1
        );
      }

      if (state.showBoxes || isHot || isSel) {
        atlasCtx.strokeStyle = isSel ? "#f43f5e" : isHot ? "#38bdf8" : (f.rotated ? "#c084fc" : "#22c55e");
        atlasCtx.lineWidth = isHot || isSel ? 2 : 1;
        atlasCtx.strokeRect(f.x * z + 0.5, f.y * z + 0.5, f.w * z - 1, f.h * z - 1);
      }

      if (state.showTrim && f.trimmed) {
        atlasCtx.fillStyle = "rgba(56, 189, 248, 0.14)";
        atlasCtx.fillRect(f.x * z, f.y * z, f.w * z, f.h * z);
      }
    }
  }

  function getActiveAnimFrames() {
    var m = state.manifest;
    if (!m) return [];
    if (state.animName === "__all__") {
      return m.frames;
    }
    var anim = m.animations.find(function (a) { return a.name === state.animName; });
    if (!anim) return m.frames.slice(0, 1);
    var map = {};
    m.frames.forEach(function (f) { map[f.name] = f; });
    return anim.frames.map(function (n) { return map[n]; }).filter(Boolean);
  }

  function drawAnimationFrame() {
    var frames = getActiveAnimFrames();
    if (!frames.length) return;
    var idx = state.animFrameIdx % frames.length;
    var f = frames[idx];
    var img = state.pageImages[f.pageIndex];
    var z = state.animZoom;
    var cw = animCanvas.width;
    var ch = animCanvas.height;

    animCtx.imageSmoothingEnabled = false;
    animCtx.clearRect(0, 0, cw, ch);

    var srcW = f.sourceSize.w * z;
    var srcH = f.sourceSize.h * z;
    var originX = Math.floor((cw - srcW) / 2);
    var originY = Math.floor((ch - srcH) / 2);

    // Draw original untrimmed source bounding box
    animCtx.strokeStyle = "rgba(148, 163, 184, 0.35)";
    animCtx.setLineDash([4, 4]);
    animCtx.strokeRect(originX + 0.5, originY + 0.5, srcW - 1, srcH - 1);
    animCtx.setLineDash([]);

    if (img && img.complete) {
      var drawX = originX + f.spriteSourceSize.x * z;
      var drawY = originY + f.spriteSourceSize.y * z;
      var drawW = f.spriteSourceSize.w * z;
      var drawH = f.spriteSourceSize.h * z;

      if (!f.rotated) {
        animCtx.drawImage(img, f.x, f.y, f.w, f.h, drawX, drawY, drawW, drawH);
      } else {
        // Sprite was rotated 90deg clockwise into the atlas; rotate -90deg CCW when drawing
        animCtx.save();
        animCtx.translate(drawX, drawY + drawH);
        animCtx.rotate(-Math.PI / 2);
        animCtx.drawImage(img, f.x, f.y, f.w, f.h, 0, 0, drawH, drawW);
        animCtx.restore();
      }
    }

    document.getElementById("animStatus").textContent =
      "Frame " + (idx + 1) + " / " + frames.length + " — " + f.name;
    var scrub = document.getElementById("animScrub");
    scrub.max = String(Math.max(0, frames.length - 1));
    scrub.value = String(idx);
  }

  function populateAnimations() {
    var select = document.getElementById("animSelect");
    select.innerHTML = "";
    var anims = state.manifest.animations || [];
    anims.forEach(function (a) {
      var opt = document.createElement("option");
      opt.value = a.name;
      opt.textContent = a.name + " (" + a.frameCount + " frames)";
      select.appendChild(opt);
    });
    var allOpt = document.createElement("option");
    allOpt.value = "__all__";
    allOpt.textContent = "All Sprites (" + state.manifest.frames.length + ")";
    select.appendChild(allOpt);
    state.animName = anims.length ? anims[0].name : "__all__";
    select.value = state.animName;
  }

  function animationLoop(ts) {
    if (state.manifest && state.animPlaying) {
      var interval = 1000 / Math.max(1, state.animFps);
      if (ts - state.animLastTick >= interval) {
        state.animLastTick = ts;
        var frames = getActiveAnimFrames();
        if (frames.length > 1) {
          state.animFrameIdx = (state.animFrameIdx + 1) % frames.length;
        }
        drawAnimationFrame();
      }
    }
    requestAnimationFrame(animationLoop);
  }

  function bindControls() {
    document.getElementById("zoomRange").addEventListener("input", function (e) {
      state.zoom = Number(e.target.value);
      document.getElementById("zoomVal").textContent = Math.round(state.zoom * 100) + "%";
      drawAtlas();
    });
    document.getElementById("toggleBoxes").addEventListener("change", function (e) {
      state.showBoxes = e.target.checked;
      drawAtlas();
    });
    document.getElementById("toggleTrim").addEventListener("change", function (e) {
      state.showTrim = e.target.checked;
      drawAtlas();
    });
    document.getElementById("toggleExtrude").addEventListener("change", function (e) {
      state.showExtrude = e.target.checked;
      drawAtlas();
    });

    atlasCanvas.addEventListener("mousemove", function (e) {
      var rect = atlasCanvas.getBoundingClientRect();
      var x = (e.clientX - rect.left) / state.zoom;
      var y = (e.clientY - rect.top) / state.zoom;
      var frames = getPageFrames(state.pageIndex);
      var hit = null;
      for (var i = 0; i < frames.length; i++) {
        var f = frames[i];
        if (x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h) {
          hit = f;
          break;
        }
      }
      state.hoveredFrame = hit;
      renderInspector(hit || state.selectedFrame);
      drawAtlas();
    });

    atlasCanvas.addEventListener("click", function () {
      state.selectedFrame = state.hoveredFrame;
      renderInspector(state.selectedFrame);
      drawAtlas();
    });

    document.getElementById("animSelect").addEventListener("change", function (e) {
      state.animName = e.target.value;
      state.animFrameIdx = 0;
      drawAnimationFrame();
    });
    document.getElementById("animFps").addEventListener("input", function (e) {
      state.animFps = Number(e.target.value);
      document.getElementById("animFpsVal").textContent = state.animFps + " FPS";
    });
    document.getElementById("animZoom").addEventListener("input", function (e) {
      state.animZoom = Number(e.target.value);
      document.getElementById("animZoomVal").textContent = state.animZoom + "x";
      drawAnimationFrame();
    });
    document.getElementById("animPlayBtn").addEventListener("click", function (e) {
      state.animPlaying = !state.animPlaying;
      e.target.textContent = state.animPlaying ? "Pause" : "Play";
    });
    document.getElementById("animPrevBtn").addEventListener("click", function () {
      state.animPlaying = false;
      document.getElementById("animPlayBtn").textContent = "Play";
      var frames = getActiveAnimFrames();
      state.animFrameIdx = (state.animFrameIdx - 1 + frames.length) % Math.max(1, frames.length);
      drawAnimationFrame();
    });
    document.getElementById("animNextBtn").addEventListener("click", function () {
      state.animPlaying = false;
      document.getElementById("animPlayBtn").textContent = "Play";
      var frames = getActiveAnimFrames();
      state.animFrameIdx = (state.animFrameIdx + 1) % Math.max(1, frames.length);
      drawAnimationFrame();
    });
    document.getElementById("animScrub").addEventListener("input", function (e) {
      state.animPlaying = false;
      document.getElementById("animPlayBtn").textContent = "Play";
      state.animFrameIdx = Number(e.target.value);
      drawAnimationFrame();
    });
  }

  function boot() {
    bindControls();
    fetch("/api/manifest")
      .then(function (r) { return r.json(); })
      .then(function (manifest) {
        state.manifest = manifest;
        renderStats();
        renderPageTabs();
        populateAnimations();

        var loaded = 0;
        manifest.pages.forEach(function (page) {
          var img = new Image();
          img.onload = function () {
            loaded++;
            if (loaded === manifest.pages.length) {
              drawAtlas();
              drawAnimationFrame();
            }
          };
          img.src = "/pages/" + encodeURIComponent(page.imageFile);
          state.pageImages[page.pageIndex] = img;
        });

        requestAnimationFrame(animationLoop);
      });
  }

  boot();
})();
`;

export function buildPreviewHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>sprite-atlas-forge — Local Atlas & Animation Studio</title>
  <style>
    :root {
      --bg: #0b1120;
      --panel: #111827;
      --border: #1f2937;
      --text: #e5e7eb;
      --muted: #94a3b8;
      --accent: #38bdf8;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--text);
    }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 14px 20px;
      border-bottom: 1px solid var(--border);
      background: var(--panel);
    }
    header h1 { margin: 0; font-size: 16px; letter-spacing: 0.02em; }
    .stats {
      display: grid;
      grid-template-columns: repeat(6, minmax(110px, 1fr));
      gap: 10px;
      padding: 14px 20px;
      border-bottom: 1px solid var(--border);
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
    }
    .card label { display: block; font-size: 11px; color: var(--muted); text-transform: uppercase; }
    .card strong { font-size: 16px; display: block; margin-top: 4px; }
    .layout {
      display: grid;
      grid-template-columns: 1fr 360px;
      gap: 16px;
      padding: 16px 20px;
      min-height: calc(100vh - 150px);
    }
    .pane {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      font-size: 13px;
    }
    .tab-btn, button {
      background: #1e293b;
      color: var(--text);
      border: 1px solid #334155;
      border-radius: 6px;
      padding: 5px 10px;
      cursor: pointer;
      font-size: 12px;
    }
    .tab-btn.active { background: #0284c7; border-color: #38bdf8; }
    .canvas-wrap {
      overflow: auto;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 16px;
      background-image:
        linear-gradient(45deg, #1e293b 25%, transparent 25%),
        linear-gradient(-45deg, #1e293b 25%, transparent 25%),
        linear-gradient(45deg, transparent 75%, #1e293b 75%),
        linear-gradient(-45deg, transparent 75%, #1e293b 75%);
      background-size: 16px 16px;
      background-position: 0 0, 0 8px, 8px -8px, -8px 0;
      background-color: #0f172a;
      flex: 1;
    }
    canvas { display: block; image-rendering: pixelated; }
    .kv {
      display: flex;
      justify-content: space-between;
      padding: 6px 0;
      border-bottom: 1px solid var(--border);
      font-size: 13px;
    }
    .kv span { color: var(--muted); }
    .muted { color: var(--muted); font-size: 13px; }
    #animCanvas {
      margin: 0 auto;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: #0f172a;
    }
    select, input[type="range"] { accent-color: var(--accent); }
    .row { display: flex; align-items: center; gap: 8px; justify-content: space-between; font-size: 12px; }
  </style>
</head>
<body>
  <header>
    <h1 id="atlasTitle">sprite-atlas-forge — Atlas Studio</h1>
    <span class="muted">Zero-CDN Local Previewer</span>
  </header>

  <section class="stats">
    <div class="card"><label>Pages</label><strong id="statPages">-</strong></div>
    <div class="card"><label>Sprites</label><strong id="statSprites">-</strong></div>
    <div class="card"><label>Efficiency</label><strong id="statEfficiency">-</strong></div>
    <div class="card"><label>RGBA8888 VRAM</label><strong id="statVram">-</strong></div>
    <div class="card"><label>Wasted Area</label><strong id="statWasted">-</strong></div>
    <div class="card"><label>Active Page</label><strong id="statPageDim">-</strong></div>
  </section>

  <main class="layout">
    <section class="pane">
      <div class="toolbar" id="pageTabs"></div>
      <div class="toolbar">
        <label>Zoom <input id="zoomRange" type="range" min="0.25" max="4" step="0.25" value="1" /> <span id="zoomVal">100%</span></label>
        <label><input id="toggleBoxes" type="checkbox" checked /> Boxes</label>
        <label><input id="toggleTrim" type="checkbox" checked /> Trim Fill</label>
        <label><input id="toggleExtrude" type="checkbox" checked /> Extrude</label>
      </div>
      <div class="canvas-wrap">
        <canvas id="atlasCanvas"></canvas>
      </div>
    </section>

    <aside class="pane">
      <div>
        <h3 style="margin:0 0 8px 0;font-size:14px;">Sprite Inspector</h3>
        <div id="inspectorBody"><p class="muted">Loading manifest...</p></div>
      </div>

      <div style="border-top:1px solid var(--border);padding-top:12px;display:flex;flex-direction:column;gap:10px;">
        <h3 style="margin:0;font-size:14px;">Animation Player</h3>
        <select id="animSelect"></select>
        <canvas id="animCanvas" width="260" height="200"></canvas>
        <div class="muted" id="animStatus">-</div>
        <input id="animScrub" type="range" min="0" max="0" value="0" />
        <div class="row">
          <div>
            <button id="animPrevBtn" type="button">Prev</button>
            <button id="animPlayBtn" type="button">Pause</button>
            <button id="animNextBtn" type="button">Next</button>
          </div>
          <label>FPS <input id="animFps" type="range" min="1" max="30" value="8" /> <span id="animFpsVal">8 FPS</span></label>
        </div>
        <div class="row">
          <label>Player Zoom <input id="animZoom" type="range" min="1" max="6" value="3" /> <span id="animZoomVal">3x</span></label>
        </div>
      </div>
    </aside>
  </main>

  <script>${PREVIEW_CLIENT_SCRIPT}</script>
</body>
</html>`;
}

export function createPreviewServer(outDir) {
  const html = buildPreviewHtml();

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      if (url.pathname === "/" || url.pathname === "/index.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (url.pathname === "/api/manifest") {
        const manifest = await loadManifestFromDir(outDir);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(manifest));
        return;
      }

      if (url.pathname.startsWith("/pages/")) {
        const requested = decodeURIComponent(url.pathname.slice("/pages/".length));
        const safeName = path.basename(requested);
        if (!safeName.toLowerCase().endsWith(".png")) {
          res.writeHead(400, { "content-type": "text/plain" });
          res.end("Only PNG atlas pages are served");
          return;
        }
        const pngData = await readFile(path.join(outDir, safeName));
        res.writeHead(200, { "content-type": "image/png" });
        res.end(pngData);
        return;
      }

      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
    } catch (err) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err.message }));
    }
  });
}

export async function startPreviewServer(outDir, { port = 3896, host = "127.0.0.1" } = {}) {
  const server = createPreviewServer(outDir);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  return {
    server,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: () => new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
  };
}
