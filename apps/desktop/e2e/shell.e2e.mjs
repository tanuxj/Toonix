/**
 * Headless end-to-end check of the desktop shell in real Chromium (the engine WebView2 uses).
 *
 * Starts the Vite dev server, injects an in-memory stand-in for the Tauri IPC bridge, and drives the
 * real UI: welcome screen, new-project flow, panel resizing and collapsing, saving, and the layout at
 * the minimum window size. The real Rust commands are covered by `cargo test`; the real window by
 * running `pnpm dev`.
 *
 *   node apps/desktop/e2e/shell.e2e.mjs [--shots <dir>]
 *
 * Needs Chrome or Edge. Set CHROME_PATH if it is not in the default Windows location.
 */
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import puppeteer from "puppeteer-core";

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, "..");
const PORT = 1431;
const URL = `http://localhost:${PORT}/`;
const shotsArg = process.argv.indexOf("--shots");
const shotsDir = shotsArg > 0 ? resolve(process.argv[shotsArg + 1] ?? "e2e-shots") : null;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);
const chrome = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!chrome) {
  console.error("No Chrome or Edge found. Set CHROME_PATH.");
  process.exit(2);
}

/** Runs in the page before any app code: a minimal Tauri IPC bridge backed by memory. */
function installFakeTauri() {
  const files = new Map();
  const calls = [];
  const versions = [];
  const SUN_SVG =
    "<svg xmlns='http://www.w3.org/2000/svg' width='300' height='200'><rect width='300' height='200' rx='28' fill='#f6b73c'/><circle cx='150' cy='100' r='62' fill='#e8553d'/></svg>";
  let recent = [];
  const callbacks = new Map();
  let nextId = 1;
  const handlers = {
    app_info: () => ({
      name: "toonix",
      version: "0.1.0",
      tauriVersion: "2.13.1",
      os: "windows",
      arch: "x86_64",
      debug: true,
      appDataDir: "C:\\Users\\e2e\\AppData\\Roaming\\app.toonix.studio",
      defaultProjectsDir: "C:\\Users\\e2e\\Documents\\Toonix",
    }),
    pick_folder: () => null,
    project_create: (a) => {
      const path = `${a.parentDir}\\${a.name}`;
      files.set(path, a.document);
      return { path, document: a.document, recovery: null };
    },
    project_open: (a) => {
      if (!files.has(a.path)) throw { code: "not_found", message: "missing" };
      return { path: a.path, document: files.get(a.path), recovery: null };
    },
    project_close: () => null,
    project_autosave: () => Date.now(),
    project_discard_autosaves: () => null,
    history_list: () => versions.map(({ document: _d, ...entry }) => entry),
    history_read: (a) => versions.find((v) => v.id === a.id).document,
    version_create: (a) => {
      const entry = {
        id: `version-${Date.now()}.json`,
        kind: "version",
        name: a.name,
        savedAt: Date.now(),
        bytes: a.document.length,
        document: a.document,
      };
      versions.unshift(entry);
      const { document: _d, ...listed } = entry;
      return listed;
    },
    pick_asset_files: () => ["C:\\art\\sun.svg"],
    asset_import: (a) =>
      a.sources.map((source) => ({
        status: "imported",
        source,
        asset: {
          kind: "svg",
          name: "sun",
          file: "assets/svg/0123456789abcdef01234567.svg",
          mime: "image/svg+xml",
          bytes: SUN_SVG.length,
          sha256: "0123456789abcdef".repeat(4),
          width: 300,
          height: 200,
          reused: false,
        },
      })),
    assets_missing: () => [],
    assets_cleanup: () => ({ files: 0, bytes: 0 }),
    project_save: (a) => {
      files.set(a.path, a.document);
      return null;
    },
    recent_list: () => recent.map((p) => ({ ...p, exists: files.has(p.path) })),
    recent_touch: (a) => {
      recent = [a.entry, ...recent.filter((p) => p.path !== a.entry.path)];
      return null;
    },
    recent_remove: (a) => {
      recent = recent.filter((p) => p.path !== a.path);
      return null;
    },
    voice_key_status: () => ({ configured: true, hint: "…e2e1" }),
    voice_list: () => [
      {
        id: "adam01",
        name: "Adam",
        category: "premade",
        description: "",
        labels: { gender: "male", age: "middle aged", accent: "american" },
        previewUrl: null,
      },
      {
        id: "bella02",
        name: "Bella",
        category: "premade",
        description: "",
        labels: { gender: "female", age: "young", accent: "british" },
        previewUrl: null,
      },
    ],
  };
  // The assistant (Phase 10): Claude adds one scene, then says what it did.
  let assistantTurn = 0;
  handlers.assistant_key_status = () => ({ configured: true, hint: "…e2e2" });
  handlers.assistant_send = () => {
    assistantTurn += 1;
    return assistantTurn % 2 === 1
      ? {
          id: "msg_1",
          role: "assistant",
          content: [
            { type: "text", text: "Adding the scene." },
            { type: "tool_use", id: "toolu_e2e", name: "scene_create", input: { name: "Assistant scene" } },
          ],
          stop_reason: "tool_use",
        }
      : {
          id: "msg_2",
          role: "assistant",
          content: [{ type: "text", text: "Added a scene called Assistant scene." }],
          stop_reason: "end_turn",
        };
  };
  window.__e2e = { files, calls };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(cb) {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    // Project files are served by the toonix: protocol in the app; here every asset is the sun drawing.
    convertFileSrc: () => `data:image/svg+xml,${encodeURIComponent(SUN_SVG)}`,
    async invoke(cmd, args = {}) {
      calls.push({ cmd, args });
      const handler = handlers[cmd];
      if (handler) return handler(args);
      if (cmd === "plugin:window|is_maximized") return false;
      if (cmd.startsWith("plugin:")) return nextId++; // listeners, titles, window controls
      throw { code: "unavailable", message: `No e2e handler for ${cmd}` };
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

async function waitForServer(url, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Dev server did not start at ${url}`);
}

// Vite runs in this process with its own cache folder, so the run never collides with a `pnpm dev`
// that is already open, and nothing is left running afterwards.
const vite = await createServer({
  root: appDir,
  configFile: join(appDir, "vite.config.ts"),
  cacheDir: join(tmpdir(), "toonix-e2e-vite"),
  server: { port: PORT, strictPort: true, host: "localhost" },
  logLevel: "error",
});
await vite.listen();
const stopVite = () => vite.close();

// A slow machine (cold Vite cache, heavy load) can raise the limit: E2E_TIMEOUT_S=300 node e2e/shell.e2e.mjs
const limitSeconds = Number(process.env.E2E_TIMEOUT_S ?? 120);
const errors = [];
let browser;
const watchdog = setTimeout(() => {
  console.error(`e2e timed out after ${String(limitSeconds)}s`);
  process.exit(1);
}, limitSeconds * 1000);
try {
  await waitForServer(URL);
  browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    // SwiftShader gives headless Chrome a software WebGL, which the canvas renderer needs.
    args: ["--no-first-run", "--hide-scrollbars", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`${m.text()} ${m.location().url ?? ""}`);
  });
  await page.evaluateOnNewDocument(installFakeTauri);
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(URL, { waitUntil: "load", timeout: Math.max(60, limitSeconds / 2) * 1000 });
  const shot = async (name) => {
    if (shotsDir) await page.screenshot({ path: join(shotsDir, `${name}.png`) });
  };
  /** Colour of one screen pixel, read from a screenshot (the WebGL canvas cannot be read directly). */
  const pixelAt = async (x, y) => {
    const data = await page.screenshot({
      encoding: "base64",
      clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 },
    });
    return page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = 1;
      c.height = 1;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    }, data);
  };
  const near = (rgb, hex, tolerance = 12) => {
    const want = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return rgb.every((v, i) => Math.abs(v - want[i]) <= tolerance);
  };
  /** The page's rectangle on screen, from the label that follows it (sits 26 px above the page). */
  const pageRect = () =>
    page.$eval(".canvas-page-label", (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top + 26, width: r.width, height: (r.width * 1080) / 1920 };
    });
  /** Screen point at a fraction of the page. */
  const onPage = async (fx, fy) => {
    const r = await pageRect();
    return { x: r.x + r.width * fx, y: r.y + r.height * fy };
  };
  const settle = () =>
    page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  // 1. Welcome screen
  await page.waitForSelector("text/Welcome to Toonix", { timeout: 60_000 });
  check("welcome screen shows on first run", true);
  await shot("01-welcome");

  // 2. New project dialog -> studio
  await page.locator("button::-p-text(New project)").click();
  await page.waitForSelector('[role="dialog"]');
  await page.locator('[role="dialog"] input').fill("E2E Story");
  await shot("02-new-project");
  await page.locator("button::-p-text(Create project)").click();
  await page.waitForSelector('[aria-label="Scenes"]');
  const created = await page.evaluate(() => window.__e2e.calls.some((c) => c.cmd === "project_create"));
  check("Create project writes the project through the backend", created);
  const titleSet = await page.evaluate(() =>
    window.__e2e.calls.some(
      (c) => c.cmd === "plugin:window|set_title" && String(c.args.value).includes("E2E Story"),
    ),
  );
  check("window title names the open project", titleSet);
  await shot("03-studio");

  // 3. Panel resizing
  const width = (sel) => page.$eval(sel, (el) => Math.round(el.getBoundingClientRect().width));
  const left = '[aria-label="Scenes and layers"]';
  const before = await width(left);
  const sep = await page.$('[aria-label="Resize scenes and layers panel"]');
  const box = await sep.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  const after = await width(left);
  check("dragging the splitter resizes the left panel", after - before >= 70, `${before} -> ${after}px`);
  await page.mouse.move(box.x + 80, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 900, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  check("panel width is clamped to its maximum", (await width(left)) === 420, `${await width(left)}px`);
  await sep.focus();
  await page.keyboard.press("ArrowLeft");
  check("splitter is keyboard-resizable", (await width(left)) < 420, `${await width(left)}px`);

  // 4. Collapse and restore
  const canvas = ".canvas-region";
  const canvasBefore = await width(canvas);
  await page.locator('[aria-label="Inspector"] button[aria-label="Hide inspector"]').click();
  await page.waitForFunction(() => !document.querySelector('[aria-label="Inspector"]'));
  const canvasAfter = await width(canvas);
  check("hiding the inspector gives the canvas its space", canvasAfter > canvasBefore + 200);
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.keyboard.press("KeyP");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
  await page.waitForSelector('[aria-label="Inspector"]');
  check("Ctrl+Shift+P brings the inspector back", true);

  // 5. Edit + save
  await page.locator("button[aria-label='New scene']").click();
  await page.waitForSelector("text/Unsaved changes");
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyS");
  await page.keyboard.up("Control");
  await page.waitForFunction(() => document.body.innerText.includes("Saved"));
  const saved = await page.evaluate(() => {
    const doc = [...window.__e2e.files.values()][0];
    return JSON.parse(doc).sceneOrder.length;
  });
  check("Ctrl+S saves the edited document", saved === 2, `${saved} scenes on disk`);
  await shot("04-saved");

  // 5b. Assets: import, thumbnail, drag onto the canvas, version history
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyI");
  await page.keyboard.up("Control");
  await page.waitForFunction(() => document.body.innerText.includes("Imported 1 file"));
  await page.locator("[role='tab']::-p-text(Assets)").click();
  await page.waitForSelector(".asset-tile img");
  const thumbLoaded = await page.$eval(".asset-tile img", (img) =>
    img.complete ? img.naturalWidth > 0 : new Promise((r) => (img.onload = () => r(img.naturalWidth > 0))),
  );
  check("imported asset shows a thumbnail in the library", thumbLoaded);
  const tileBox = await (await page.$(".asset-tile")).boundingBox();
  const drop = await onPage(0.3, 0.4);
  const dropX = drop.x;
  const dropY = drop.y;
  await page.mouse.move(tileBox.x + tileBox.width / 2, tileBox.y + tileBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(dropX, dropY, { steps: 12 });
  const ghost = await page.$(".asset-drag-ghost.is-over");
  await page.mouse.up();
  check("drag ghost highlights the canvas as a drop target", ghost !== null);
  // The placed drawing is selected: the inspector shows it.
  await page.waitForFunction(() =>
    document.querySelector("[aria-label='Inspector']")?.textContent.includes("SVG drawing"),
  );
  // The sun drawing has a red circle in its middle and orange corners; the renderer loads it async.
  let centre = [0, 0, 0];
  for (let i = 0; i < 40 && !near(centre, "#e8553d"); i++) {
    await new Promise((r) => setTimeout(r, 100));
    // A few px right of the exact centre, where the selected object's pivot marker is drawn.
    centre = await pixelAt(dropX + 10, dropY);
  }
  check(
    "the dropped SVG is drawn by the renderer, centred on the drop point",
    near(centre, "#e8553d"),
    `rgb(${centre})`,
  );
  await shot("04b-assets");
  await page.keyboard.down("Control");
  await page.keyboard.down("Shift");
  await page.keyboard.press("KeyH");
  await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
  await page.waitForSelector("[role='dialog']");
  await page.locator("[role='dialog'] input").fill("With the sun");
  await page.locator("button::-p-text(Save version)").click();
  await page.waitForFunction(() =>
    document.querySelector("[aria-label='Versions']")?.textContent.includes("With the sun"),
  );
  check("a named version can be saved and is listed", true);
  await shot("04c-history");
  await page.keyboard.press("Escape");
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyS");
  await page.keyboard.up("Control");
  await page.waitForFunction(() => document.querySelector(".save-status")?.textContent.startsWith("Saved"));

  // 5c. Scene renderer (Phase 3): draw, select, move, resize, zoom, text, polygon
  await page.locator("[role='tab']::-p-text(Scenes)").click();
  const region = await (await page.$(".canvas-region")).boundingBox();
  const blank = await onPage(0.85, 0.15);
  check("the WebGL canvas draws the white page", near(await pixelAt(blank.x, blank.y), "#ffffff", 3));
  await page.locator(".canvas-region").click({ offset: { x: 5, y: 5 } });
  await page.keyboard.press("KeyR");
  const a = await onPage(0.55, 0.2);
  const b = await onPage(0.75, 0.45);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() =>
    document.querySelector("[aria-label='Layers']")?.textContent.includes("Rectangle 1"),
  );
  await settle();
  const inside = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const rectPixel = await pixelAt(inside.x + 20, inside.y + 10);
  check("a rectangle drawn with the tool is rendered", near(rectPixel, "#7438f8"), `rgb(${rectPixel})`);
  const fieldValue = (label) =>
    page.evaluate((name) => {
      const lab = [...document.querySelectorAll("[aria-label='Inspector'] label")].find(
        (l) => l.textContent.trim() === name,
      );
      const input = lab?.htmlFor ? document.getElementById(lab.htmlFor) : lab?.querySelector("input");
      return input ? Number(input.value) : NaN;
    }, label);
  const w0 = await fieldValue("Width");
  const x0 = await fieldValue("X");
  // Drag the bottom-right handle 60 px right.
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await page.mouse.move(b.x + 60, b.y, { steps: 6 });
  await page.mouse.up();
  await settle();
  const w1 = await fieldValue("Width");
  check("dragging a corner handle resizes the object", w1 > w0 + 40, `${w0} -> ${w1}`);
  // Move it by dragging its body.
  await page.mouse.move(inside.x, inside.y);
  await page.mouse.down();
  await page.mouse.move(inside.x - 80, inside.y + 20, { steps: 8 });
  await page.mouse.up();
  await settle();
  const x1 = await fieldValue("X");
  check("dragging an object moves it", x1 < x0 - 40, `${x0} -> ${x1}`);
  const zoomText = () => page.$eval(".statusbar-zoom", (el) => el.textContent.trim());
  const z0 = await zoomText();
  await page.mouse.move(region.x + region.width / 2, region.y + region.height / 2);
  await page.keyboard.down("Control");
  await page.mouse.wheel({ deltaY: -400 });
  await page.keyboard.up("Control");
  await settle();
  const z1 = await zoomText();
  check("Ctrl+wheel zooms the canvas", parseInt(z1) > parseInt(z0), `${z0} -> ${z1}`);
  await page.keyboard.down("Shift");
  await page.keyboard.press("Digit1");
  await page.keyboard.up("Shift");
  await settle();
  check("Shift+1 fits the page again", (await zoomText()) === z0, await zoomText());
  // Text tool: click, type, click away.
  await page.keyboard.press("KeyT");
  const t = await onPage(0.1, 0.7);
  await page.mouse.click(t.x, t.y);
  await page.waitForSelector(".canvas-text-editor");
  await page.keyboard.type("Hello");
  await page.mouse.click(region.x + 8, region.y + 8);
  await page.waitForFunction(() =>
    document.querySelector("[aria-label='Layers']")?.textContent.includes("Text 1"),
  );
  await settle();
  check("text typed on the canvas becomes a text object", true);
  // Polygon: three clicks and Enter.
  await page.keyboard.press("KeyY");
  for (const [fx, fy] of [
    [0.1, 0.1],
    [0.25, 0.1],
    [0.17, 0.3],
  ]) {
    const p = await onPage(fx, fy);
    await page.mouse.click(p.x, p.y);
  }
  await page.keyboard.press("Enter");
  await page.waitForFunction(() =>
    document.querySelector("[aria-label='Layers']")?.textContent.includes("Shape 1"),
  );
  await settle();
  const poly = await onPage(0.17, 0.17);
  check("a polygon drawn point by point is rendered", near(await pixelAt(poly.x, poly.y), "#7438f8"));
  await shot("04d-renderer");

  // 5d. Vector drawing and characters (Phase 4): pen shape, make a character, edit it, Done
  await page.keyboard.press("Escape");
  await page.keyboard.press("KeyP");
  await page.locator("label::-p-text(Fill closed shapes)").click();
  const fillId = await page.waitForFunction(
    () =>
      [...document.querySelectorAll("[aria-label='Inspector'] label")].find(
        (l) => l.textContent.trim() === "Fill colour",
      )?.htmlFor,
  );
  const fillInput = await page.$(`[id="${await fillId.jsonValue()}"]`);
  await fillInput.click({ count: 3 });
  await fillInput.type("#22aa55");
  await page.keyboard.press("Enter");
  for (const [fx, fy] of [
    [0.55, 0.6],
    [0.9, 0.6],
    [0.72, 0.85],
    [0.55, 0.6],
  ]) {
    const p = await onPage(fx, fy);
    await page.mouse.click(p.x, p.y);
  }
  await page.waitForFunction(() =>
    document.querySelector("[aria-label='Layers']")?.textContent.includes("Path 1"),
  );
  await settle();
  const penSpot = await onPage(0.72, 0.68);
  const penPixel = await pixelAt(penSpot.x, penSpot.y);
  check("a closed pen shape is drawn with its fill", near(penPixel, "#22aa55"), `rgb(${penPixel})`);
  await page.keyboard.press("KeyV");
  await page.mouse.click(penSpot.x, penSpot.y);
  await page.locator("[aria-label='Inspector'] button::-p-text(Make character)").click();
  await page.waitForSelector("[aria-label='Character library'] [role='option']");
  await page.keyboard.press("Escape");
  await settle();
  check(
    "the parts become a library character placed where they were",
    near(await pixelAt(penSpot.x, penSpot.y), "#22aa55"),
  );
  await shot("04e-character");
  await page.mouse.click(penSpot.x, penSpot.y, { count: 2 });
  const editBar = await page.waitForSelector("[aria-label='Character editing']", { timeout: 5000 });
  check("double-clicking a placed character opens it for editing", Boolean(editBar));
  await settle();
  await shot("04f-character-edit");
  await page.locator("[aria-label='Character editing'] button::-p-text(Done)").click();
  await page.waitForFunction(() => !document.querySelector("[aria-label='Character editing']"));
  await settle();
  const back = await onPage(0.72, 0.68);
  check(
    "Done returns to the scene with the character in place",
    near(await pixelAt(back.x, back.y), "#22aa55"),
  );
  // 5e. Keyframe animation (Phase 5): key the character, move it at frame 48, scrub, play.
  await page.mouse.click(back.x, back.y);
  await page.keyboard.press("KeyK");
  const frameInput = await page.$("[aria-label='Current frame']");
  const goTo = async (f) => {
    await frameInput.click({ count: 3 });
    await frameInput.type(String(f));
    await page.keyboard.press("Enter");
    await settle();
  };
  await goTo(48);
  const pageBox = await pageRect();
  const dx = pageBox.width * 0.3;
  await page.mouse.move(back.x, back.y);
  await page.mouse.down();
  await page.mouse.move(back.x - dx / 2, back.y, { steps: 5 });
  await page.mouse.move(back.x - dx, back.y, { steps: 5 });
  await page.mouse.up();
  await settle();
  const keyCount = await page.$$eval("[aria-label='Tracks'] .tl-key--summary", (els) => els.length);
  check("keying at frame 0 and moving at frame 48 makes two keyframes", keyCount === 2, `${keyCount}`);
  await goTo(24);
  const mid = near(await pixelAt(back.x - dx / 2, back.y), "#22aa55");
  const notAtStart = !near(await pixelAt(back.x + pageBox.width * 0.12, back.y), "#22aa55");
  check("scrubbing to frame 24 draws the object halfway", mid && notAtStart);
  await shot("04g-timeline");
  await goTo(0);
  await page.locator("[aria-label='Playback'] button[aria-label='Play']").click();
  // Measured inside the page, so puppeteer's own latency does not count.
  const rate = await page.evaluate(async () => {
    const read = () => Number(document.querySelector("[aria-label='Current frame']").value);
    await new Promise((r) => setTimeout(r, 200));
    const f0 = read();
    const t0 = performance.now();
    await new Promise((r) => setTimeout(r, 1000));
    return ((read() - f0) * 1000) / (performance.now() - t0);
  });
  await page.locator("[aria-label='Playback'] button[aria-label='Pause']").click();
  check("playback runs at the project frame rate (24 fps)", rate > 18 && rate < 28, `${rate.toFixed(1)} fps`);

  // 5f. Rigging (Phase 6): a skeleton, a ready-made Jump clip that moves the drawing, played in the scene.
  await goTo(0);
  await page.mouse.click(back.x, back.y, { count: 2 });
  await page.waitForSelector("[aria-label='Character editing']");
  await page.locator("[aria-label='Character mode'] [role='radio']::-p-text(Bones)").click();
  await page.locator("[aria-label='Inspector'] button::-p-text(Person)").click();
  await page.waitForSelector(".rig-list li");
  const boneRows = await page.$$eval(".rig-list li", (els) => els.length);
  check("Add skeleton builds a 16-bone person rig", boneRows === 16, `${boneRows} bones`);
  await settle();
  await shot("04h-bones");
  await page.locator("[aria-label='Character mode'] [role='radio']::-p-text(Animate)").click();
  await page.locator("[aria-label='Character editing'] button::-p-text(New clip)").click();
  await page.locator("[role='menuitem']::-p-text(Jump)").click();
  await page.waitForFunction(() =>
    document.querySelector(".timeline-toolbar")?.textContent.includes("Clip: Jump"),
  );
  const canvasBox = await page.$eval(".canvas-area", (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  const canvasShot = () => page.screenshot({ clip: canvasBox, encoding: "base64" });
  await goTo(0);
  const restShot = await canvasShot();
  let posedFrames = 0;
  for (const f of [6, 10, 14]) {
    await goTo(f);
    if ((await canvasShot()) !== restShot) posedFrames++;
  }
  check("the Jump clip moves the bound drawing between clip frames", posedFrames >= 2, `${posedFrames}/3`);
  await shot("04i-clip");
  await page.locator("[aria-label='Character editing'] button::-p-text(Done)").click();
  await page.waitForFunction(() => !document.querySelector("[aria-label='Character editing']"));
  await goTo(0);
  await page.mouse.click(back.x, back.y);
  await page.locator("[aria-label='Inspector'] button::-p-text(Play a clip from frame)").click();
  await page.locator("[role='menuitem']::-p-text(Jump)").click();
  const bar = await page.waitForSelector("[aria-label='Tracks'] .tl-clipbar", { timeout: 5000 });
  check("the clip plays on the placed character and shows as a bar in the timeline", Boolean(bar));
  await shot("04j-clip-in-scene");
  await page.locator("[role='tab']::-p-text(Scenes)").click();
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyS");
  await page.keyboard.up("Control");
  await page.waitForFunction(() => document.querySelector(".save-status")?.textContent.startsWith("Saved"));

  // 5g. Story studio (Phase 7): write a script, make scenes from it, preview and scrub the story.
  const scenesBefore = await page.$$eval("[aria-label='Scenes'] [role='option']", (els) => els.length);
  await page.locator("[aria-label='Workspaces'] button::-p-text(Story)").click();
  await page.waitForSelector(".script-text");
  await page.locator(".script-text").click();
  await page.keyboard.type("Scene 1 — Bedroom\nBoy: I wonder if anyone replied.\n\n# Park\nNarrator: Later.");
  await page.locator("[aria-label='Script breakdown'] h3").click();
  const lineRows = await page.$$eval("[aria-label='Script lines'] li", (els) => els.length);
  check("the script is read into lines as it is written", lineRows === 4, `${lineRows} lines`);
  await page.locator(".script-actions button::-p-text(Make 2 scenes)").click();
  await page.waitForFunction(
    (n) => document.querySelectorAll("[aria-label='Story scenes'] [role='option']").length === n,
    {},
    scenesBefore + 2,
  );
  const cardNames = await page.$$eval("[aria-label='Story scenes'] .scene-card-name", (els) =>
    els.map((e) => e.textContent),
  );
  check(
    "Make scenes adds a scene per heading, named from it",
    cardNames.at(-2) === "Bedroom" && cardNames.at(-1) === "Park",
    cardNames.join(", "),
  );
  const preview = await page.$eval("[data-testid='story-preview']", (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  await settle();
  const previewPixel = await pixelAt(preview.x + preview.width / 2, preview.y + preview.height / 2);
  check("the story preview draws the page", !near(previewPixel, "#1d1b19", 20), `rgb(${previewPixel})`);
  await page.focus("[aria-label='Story playhead']");
  await page.keyboard.press("End");
  const status = await page.$eval(".statusbar", (el) => el.textContent);
  const n = scenesBefore + 2;
  check(
    "the story strip moves the playhead into the last scene",
    status.includes(`scene ${n} of ${n}`),
    status,
  );
  await shot("04k-story");
  // Voices (Phase 9): choose the narrator's voice; the line shows it is ready to voice.
  await page.locator("button[aria-label='Choose a voice for the narrator']").click();
  await page.waitForSelector("[aria-label='Voices'] li");
  await page.locator("button[aria-label='Use Bella']").click();
  await page.waitForSelector("[role='dialog'] .voice-speech");
  await shot("04l-voice-dialog");
  const dialogFits = await page.$eval("[role='dialog']", (el) => {
    const r = el.getBoundingClientRect();
    return r.bottom <= window.innerHeight && r.right <= window.innerWidth && r.top >= 0;
  });
  check("the voice dialog lists voices and fits the window", dialogFits);
  await page.locator("[role='dialog'] button::-p-text(Done)").click();
  await page.locator("button[aria-label^='Narration'][aria-label$='Later.']").click();
  const ready = await page.$eval("[aria-label='Voice']", (el) => ({
    text: el.textContent,
    enabled: !el.querySelector("button").disabled,
  }));
  check(
    "a narration line with a narrator voice can be voiced",
    ready.text.includes("Bella") && ready.enabled,
    ready.text,
  );
  await shot("04m-line-voice");
  await page.locator("[aria-label='Workspaces'] button::-p-text(Animation)").click();
  await page.waitForSelector("[aria-label='Scenes'] [role='option']");
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyS");
  await page.keyboard.up("Control");
  await page.waitForFunction(() => document.querySelector(".save-status")?.textContent.startsWith("Saved"));

  // Assistant (Phase 10): a request runs Claude's tool call as a command, shown as an activity row, and
  // "Undo AI changes" takes it back.
  const sceneCount = () => page.$$eval("[aria-label='Scenes'] [role='option']", (els) => els.length);
  const aiScenesBefore = await sceneCount();
  await page.locator(".titlebar button[aria-label='Assistant']").click();
  await page.waitForSelector("aside[aria-label='Assistant'] textarea");
  await page.type("aside[aria-label='Assistant'] textarea", "Add a scene for the ending");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() =>
    document.querySelector("aside[aria-label='Assistant']")?.textContent.includes("Added a scene called"),
  );
  const panelOk = await page.$eval("aside[aria-label='Assistant']", (el) => {
    const r = el.getBoundingClientRect();
    return {
      fits: r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1,
      activity: el.querySelector(".ai-activity--done")?.textContent ?? "",
    };
  });
  check(
    "the assistant's tool call adds a scene and shows as a finished step",
    (await sceneCount()) === aiScenesBefore + 1 && panelOk.activity.includes("Create scene") && panelOk.fits,
    `${aiScenesBefore} -> ${await sceneCount()}, "${panelOk.activity}"`,
  );
  await shot("04n-assistant");
  await page.locator("aside[aria-label='Assistant'] button::-p-text(Undo AI changes)").click();
  await page.waitForFunction(
    (n) => document.querySelectorAll("[aria-label='Scenes'] [role='option']").length === n,
    {},
    aiScenesBefore,
  );
  check("Undo AI changes removes what the request added", true);
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyJ");
  await page.keyboard.up("Control");
  await page.waitForFunction(() => !document.querySelector("aside[aria-label='Assistant']"));

  // 6. Minimum window size: nothing overflows, title bar items do not overlap
  await page.setViewport({ width: 1024, height: 640 });
  await new Promise((r) => setTimeout(r, 200));
  const layout = await page.evaluate(() => {
    const rect = (sel) => document.querySelector(sel)?.getBoundingClientRect();
    const tabs = rect(".titlebar-center");
    const right = rect(".titlebar-right");
    const left = rect(".titlebar-left");
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      overflowY: document.documentElement.scrollHeight > window.innerHeight,
      overlap: Boolean(tabs && right && left && (left.right > tabs.left || tabs.right > right.left)),
      canvas: rect(".canvas-area")?.width ?? 0,
    };
  });
  check("no page overflow at the minimum window size", !layout.overflowX && !layout.overflowY);
  check("title bar items do not overlap at 1024px", !layout.overlap);
  check(
    "panels give way so the canvas keeps 360px at 1024px",
    layout.canvas >= 356,
    `${Math.round(layout.canvas)}px`,
  );
  await shot("05-min-size");

  // 7. Back home: the project is in recent projects
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyW");
  await page.keyboard.up("Control");
  await page.waitForSelector('[aria-label="Recent projects"]');
  const listed = await page.$eval('[aria-label="Recent projects"]', (el) =>
    el.textContent.includes("E2E Story"),
  );
  check("closing returns home with the project in Recent", listed);
  await page.setViewport({ width: 1440, height: 900 });
  await shot("06-home");

  check("no console errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} catch (error) {
  check("e2e run completed", false, `${String(error)} ${errors.slice(0, 3).join(" | ")}`);
  const pages = (await browser?.pages()) ?? [];
  const last = pages.at(-1);
  if (shotsDir && last) await last.screenshot({ path: join(shotsDir, "failure.png") });
} finally {
  await browser?.close();
  await stopVite();
}

clearTimeout(watchdog);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
