/**
 * End-to-end check of the REAL desktop app: real Rust commands, real files, the real `toonix:` asset
 * protocol, and a real crash (the process is killed) followed by recovery.
 *
 * The app is a separately built debug exe with the frontend embedded, started with its own WebView2
 * profile and driven through WebView2's DevTools port, so it never touches a running `pnpm dev`.
 * Everything is created in a temporary folder; the test removes its entries from the recent list.
 *
 *   pnpm tauri build --debug --no-bundle      (with CARGO_TARGET_DIR pointing somewhere separate)
 *   node apps/desktop/e2e/real.e2e.mjs <path to toonix.exe> [--shots <dir>] [--claude-code]
 *
 * --claude-code also sends one real message through the Claude Code installed on this computer (the
 * user's Claude plan) and checks that its tool call lands in the test project. Off by default.
 *
 * Windows only (WebView2).
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import puppeteer from "puppeteer-core";

const STORY_SCRIPT = `Scene 1 — Park
Mia runs across the grass.
Mia: Wait for me!
INT. KITCHEN - NIGHT
Mia (quietly): Is anyone home?`;

const exe = process.argv[2];
if (!exe || !existsSync(exe)) {
  console.error("Usage: node real.e2e.mjs <path to toonix.exe> [--shots <dir>]");
  process.exit(2);
}
const shotsArg = process.argv.indexOf("--shots");
const shotsDir = shotsArg > 0 ? resolve(process.argv[shotsArg + 1] ?? "real-shots") : null;
const liveClaudeCode = process.argv.includes("--claude-code");
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const PORT = 9333;
const work = mkdtempSync(join(tmpdir(), "toonix-real-e2e-"));
const projectsDir = join(work, "projects");
const inputs = join(work, "inputs");
mkdirSync(projectsDir);
mkdirSync(inputs);

// ------------------------------------------------------------------------------- sample files

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** A w x h RGBA PNG: a sky gradient with a green hill. */
function makePng(w, h) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const i = y * (w * 4 + 1) + 1 + x * 4;
      const hill = y > h * 0.6 + Math.sin(x / 20) * 12;
      raw[i] = hill ? 80 : 120 + Math.round((y / h) * 80);
      raw[i + 1] = hill ? 170 : 180 + Math.round((y / h) * 40);
      raw[i + 2] = hill ? 90 : 240;
      raw[i + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
/** One second of a 440 Hz tone, 8 kHz 16-bit mono. */
function makeWav() {
  const rate = 8000;
  const data = Buffer.alloc(rate * 2);
  for (let i = 0; i < rate; i++)
    data.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 8000), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
const files = {
  png: join(inputs, "meadow.png"),
  svg: join(inputs, "sun.svg"),
  wav: join(inputs, "chirp.wav"),
  evil: join(inputs, "evil.svg"),
};
writeFileSync(files.png, makePng(320, 180));
writeFileSync(
  files.svg,
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="60" cy="60" r="50" fill="#f6b73c"/></svg>`,
);
writeFileSync(files.wav, makeWav());
writeFileSync(files.evil, `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`);

// --------------------------------------------------------------------- mock ElevenLabs server

/**
 * Silent MP3: `frames` MPEG-1 Layer III mono frames (128 kb/s, 44.1 kHz) with empty side info and main
 * data, which decoders play as silence. 1152 samples a frame.
 */
function makeMp3(frames) {
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0xc4]);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}
const E2E_KEY = `sk_e2e_${randomBytes(12).toString("hex")}`;
const elevenRequests = [];
let ttsCount = 0;
const eleven = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    elevenRequests.push({ method: req.method, url: req.url, key: req.headers["xi-api-key"] ?? null, body });
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.url.startsWith("/samples/")) {
      res.writeHead(200, { "content-type": "audio/mpeg" });
      return res.end(makeMp3(20));
    }
    if (req.headers["xi-api-key"] !== E2E_KEY)
      return json(401, { detail: { status: "invalid_api_key", message: "Invalid API key" } });
    if (req.method === "GET" && req.url === "/v1/user/subscription")
      return json(200, { tier: "creator", character_count: 1234, character_limit: 100000 });
    if (req.method === "GET" && req.url === "/v1/voices")
      return json(200, {
        voices: [
          {
            voice_id: "adamE2E",
            name: "Adam",
            category: "premade",
            labels: { accent: "american", gender: "male" },
            preview_url: `${elevenUrl}/samples/adam.mp3`,
          },
          { voice_id: "bellaE2E", name: "Bella", category: "premade", labels: { accent: "british" } },
        ],
      });
    if (req.method === "POST" && req.url.startsWith("/v1/text-to-speech/adamE2E?")) {
      ttsCount += 1;
      res.writeHead(200, { "content-type": "audio/mpeg" });
      // A different length each take, so each take is a different file.
      return res.end(makeMp3(56 + ttsCount));
    }
    json(404, { detail: { message: "Not found" } });
  });
});
await new Promise((r) => eleven.listen(0, "127.0.0.1", r));
const elevenUrl = `http://127.0.0.1:${eleven.address().port}`;
// A mock Anthropic API (Phase 10): the model lookup, and a conversation in which Claude adds a scene
// with a tool call and then reports it.
const CLAUDE_KEY = `sk-ant-e2e-${randomBytes(12).toString("hex")}`;
// The plan the mock Claude sends when asked to plan a story (Phase 11).
const E2E_PLAN = {
  title: "Bruno's Walk",
  logline: "A bear walks to the park and finds a balloon.",
  structure: [{ beat: "Setup", summary: "Bruno sets off" }],
  cast: [{ key: "bruno", name: "Bruno", kind: "person", look: { top: "#a0522d", skin: "#c68642" } }],
  scenes: [
    {
      key: "home",
      title: "Bruno's House",
      summary: "Bruno waves goodbye.",
      durationSec: 4,
      setting: "room",
      cast: [{ who: "bruno", x: 0.4, y: 0.85 }],
      actions: [{ who: "bruno", kind: "wave", startSec: 0.5, durationSec: 1.5 }],
      dialogue: [{ who: "bruno", text: "See you later!" }],
    },
    {
      key: "park",
      title: "The Park",
      durationSec: 5,
      setting: "outdoors_day",
      cast: [{ who: "bruno", x: 0.1, y: 0.85 }],
      props: [
        {
          key: "balloon",
          name: "Balloon",
          shape: "ellipse",
          x: 0.7,
          y: 0.4,
          width: 0.08,
          height: 0.12,
          color: "#e84a5f",
        },
      ],
      actions: [
        { who: "bruno", kind: "walk", startSec: 0.5, durationSec: 3, toX: 0.6 },
        { who: "balloon", kind: "appear", startSec: 1, durationSec: 0.5 },
      ],
    },
  ],
};
const claudeRequests = [];
const claude = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    claudeRequests.push({
      method: req.method,
      url: req.url,
      // The official SDK sends the key as a bearer token.
      key: req.headers["x-api-key"] ?? req.headers.authorization?.replace(/^Bearer /, "") ?? null,
      beta: req.headers["anthropic-beta"] ?? "",
      body,
    });
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json", "request-id": "req_e2e" });
      res.end(JSON.stringify(value));
    };
    if (claudeRequests.at(-1).key !== CLAUDE_KEY)
      return json(401, {
        type: "error",
        error: { type: "authentication_error", message: "invalid x-api-key" },
      });
    if (req.method === "GET" && req.url.startsWith("/v1/models/claude-opus-5-5"))
      return json(200, {
        type: "model",
        id: "claude-opus-5-5",
        display_name: "Claude Opus 5.5",
        created_at: "2026-11-01T00:00:00Z",
        capabilities: null,
        deprecated_at: null,
        line: null,
        max_input_tokens: null,
        max_tokens: null,
        retires_at: null,
      });
    if (req.method === "POST" && req.url.startsWith("/v1/messages")) {
      const request = JSON.parse(body);
      const last = request.messages.at(-1);
      const answered = Array.isArray(last.content) && last.content.some((b) => b.type === "tool_result");
      const message = (content, stop) => ({
        id: `msg_e2e_${claudeRequests.length}`,
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content,
        stop_reason: stop,
        stop_sequence: null,
        usage: { input_tokens: 1200, output_tokens: 40 },
      });
      if (JSON.stringify(request.messages[0]).includes("Plan a story about")) {
        return json(
          200,
          answered
            ? message([{ type: "text", text: "The plan is open for you to review." }], "end_turn")
            : message(
                [{ type: "tool_use", id: "toolu_e2e_plan", name: "propose_story_plan", input: E2E_PLAN }],
                "tool_use",
              ),
        );
      }
      return json(
        200,
        answered
          ? message([{ type: "text", text: "Added a scene called Finale." }], "end_turn")
          : message(
              [
                { type: "thinking", thinking: "", signature: "sig_e2e" },
                { type: "tool_use", id: "toolu_e2e1", name: "scene_create", input: { name: "Finale" } },
              ],
              "tool_use",
            ),
      );
    }
    json(404, { type: "error", error: { type: "not_found_error", message: "Not found" } });
  });
});
await new Promise((r) => claude.listen(0, "127.0.0.1", r));
const claudeUrl = `http://127.0.0.1:${claude.address().port}`;
// A credential entry only this run uses, so a real saved key is never read or replaced.
const credentialService = `app.toonix.e2e-${randomBytes(6).toString("hex")}`;

// ----------------------------------------------------------------------------------- harness

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let app = null;
let browser = null;

async function launch() {
  app = spawn(exe, [], {
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
      WEBVIEW2_USER_DATA_FOLDER: join(work, "webview2"),
      // Debug builds only: the mock server instead of api.elevenlabs.io, and a throwaway key entry.
      TOONIX_ELEVENLABS_URL: elevenUrl,
      TOONIX_ANTHROPIC_URL: claudeUrl,
      // The MCP connection file of this run only (Claude Code's bridge inherits it).
      TOONIX_MCP_CONFIG: join(work, "mcp.json"),
      TOONIX_CREDENTIAL_SERVICE: credentialService,
    },
    stdio: "ignore",
  });
  const end = Date.now() + 60_000;
  while (Date.now() < end) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (res.ok) break;
    } catch {
      /* not up yet */
    }
    await sleep(300);
  }
  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null });
  let page = null;
  for (let i = 0; i < 50 && !page; i++) {
    const pages = await browser.pages();
    page = pages.find((p) => p.url().includes("tauri.localhost")) ?? null;
    if (!page) await sleep(200);
  }
  if (!page) throw new Error("App page not found");
  page.setDefaultTimeout(15_000);
  return page;
}

async function kill() {
  await browser?.disconnect().catch(() => {});
  browser = null;
  if (app?.pid) spawn("taskkill", ["/pid", String(app.pid), "/f", "/t"], { stdio: "ignore" });
  await sleep(1500);
  app = null;
}

const text = (page) => page.evaluate(() => document.body.innerText);
const waitText = (page, s, timeout = 15_000) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, s);
const shot = async (page, name) => {
  if (shotsDir) await page.screenshot({ path: join(shotsDir, `${name}.png`) });
};
/** Colour of one screen pixel, from a screenshot (the WebGL canvas cannot be read directly). */
async function pixelAt(page, x, y) {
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
}
const near = (rgb, want, tolerance = 14) => rgb.every((v, i) => Math.abs(v - want[i]) <= tolerance);
/** Screen point at a fraction of the 1920 x 1080 page, from the label that follows it (26 px above). */
async function onPage(page, fx, fy) {
  const r = await page.$eval(".canvas-page-label", (el) => {
    const b = el.getBoundingClientRect();
    return { x: b.left, y: b.top + 26, width: b.width };
  });
  return { x: r.x + r.width * fx, y: r.y + ((r.width * 1080) / 1920) * fy, zoom: r.width / 1920 };
}

/** Waits until the canvas page stops moving (the view re-fits after panels and the timeline resize). */
async function settledPage(page) {
  let last = null;
  for (let i = 0; i < 30; i++) {
    const now = await onPage(page, 0, 0);
    if (last && now.x === last.x && now.y === last.y && now.zoom === last.zoom) return;
    last = now;
    await sleep(200);
  }
}

async function chord(page, key, { shift = false } = {}) {
  await page.keyboard.down("Control");
  if (shift) await page.keyboard.down("Shift");
  await page.keyboard.press(key);
  if (shift) await page.keyboard.up("Shift");
  await page.keyboard.up("Control");
}
const list = (dir) => (existsSync(dir) ? readdirSync(dir) : []);

let projectPath = null;
try {
  let page = await launch();
  // Point the projects folder at the temp folder (this WebView2 profile is the test's own).
  await page.evaluate((dir) => {
    localStorage.setItem(
      "toonix.preferences.v1",
      JSON.stringify({ state: { projectsDir: dir, theme: "light" }, version: 0 }),
    );
  }, projectsDir);
  await page.reload({ waitUntil: "load" });
  await page.waitForFunction(() => document.querySelector("main.home") !== null);
  check("real app starts on the Home screen", true);

  // Create a project through the dialog.
  await page.locator("button::-p-text(New project)").click();
  await page.locator('[role="dialog"] input').fill("Real E2E");
  await page.locator("button::-p-text(Create project)").click();
  await page.waitForSelector('[aria-label="Scenes"]');
  projectPath = join(projectsDir, "Real E2E");
  const folders = ["assets/images", "assets/svg", "assets/audio", "autosaves", "backups", "versions"];
  check(
    "project folder created on disk with its subfolders",
    existsSync(join(projectPath, "project.json")) && folders.every((f) => existsSync(join(projectPath, f))),
  );

  // Drop files onto the window (the event the OS drop produces), over the title bar: import only.
  await page.evaluate(
    (paths) =>
      window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "tauri://drag-drop",
        payload: { paths, position: { x: 20, y: 10 } },
      }),
    [files.png, files.svg, files.wav, files.evil],
  );
  await waitText(page, "Imported 3 files");
  check("dropped files import, and the unsafe SVG is refused", (await text(page)).includes("evil.svg"));
  const stored = {
    images: list(join(projectPath, "assets/images")),
    svg: list(join(projectPath, "assets/svg")),
    audio: list(join(projectPath, "assets/audio")),
  };
  check(
    "files are copied into the project by content hash",
    stored.images.length === 1 &&
      stored.svg.length === 1 &&
      stored.audio.length === 1 &&
      /^[0-9a-f]{24}\.png$/.test(stored.images[0]),
    JSON.stringify(stored),
  );
  check(
    "the copied image is byte-identical",
    Buffer.compare(
      readFileSync(join(projectPath, "assets/images", stored.images[0])),
      readFileSync(files.png),
    ) === 0,
  );

  await page.locator("[role='tab']::-p-text(Assets)").click();
  await page.waitForSelector(".asset-tile img");
  await sleep(500);
  const thumbs = await page.$$eval(".asset-tile img", (imgs) =>
    imgs.map((i) => ({ w: i.naturalWidth, src: i.src })),
  );
  check(
    "thumbnails load through the toonix: protocol",
    thumbs.length === 2 && thumbs.every((t) => t.w > 0 && t.src.includes("toonix.localhost")),
    thumbs.map((t) => `${t.w}px`).join(", "),
  );
  const chirpMeta = await page.$eval('[aria-label="chirp"] .asset-meta', (el) => el.textContent);
  check("audio length is measured from the real file", chirpMeta === "0:01.0", chirpMeta);
  const blocked = await page.evaluate(async () => {
    const res = await fetch("http://toonix.localhost/project.json").catch(() => null);
    return res ? res.status : "network error";
  });
  check("the protocol refuses files outside assets/", blocked === 403, String(blocked));

  // Drag the meadow onto the canvas.
  const tile = await (await page.$('[aria-label="meadow"]')).boundingBox();
  const centre = await onPage(page, 0.5, 0.5);
  await page.mouse.move(tile.x + tile.width / 2, tile.y + tile.height / 2);
  await page.mouse.down();
  await page.mouse.move(centre.x, centre.y, { steps: 10 });
  await page.mouse.up();
  // The meadow (320 x 180) is centred on the drop point; its lower part is the green hill.
  const hillAt = { x: centre.x, y: centre.y + 180 * centre.zoom * 0.35 };
  let hill = [0, 0, 0];
  for (let i = 0; i < 50 && !near(hill, [80, 170, 90]); i++) {
    await new Promise((r) => setTimeout(r, 100));
    hill = await pixelAt(page, hillAt.x, hillAt.y);
  }
  check(
    "the WebGL canvas draws the placed image from the project folder (toonix: protocol)",
    near(hill, [80, 170, 90]),
    `rgb(${hill})`,
  );

  // Audio (Phase 8): drag the chirp onto the timeline; WebView2 decodes it for the waveform.
  const chirpTile = await (await page.$('[aria-label="chirp"]')).boundingBox();
  const audioLane = await (await page.waitForSelector(".tl-lane--audio-section")).boundingBox();
  await page.mouse.move(chirpTile.x + chirpTile.width / 2, chirpTile.y + chirpTile.height / 2);
  await page.mouse.down();
  await page.mouse.move(audioLane.x + 40, audioLane.y + audioLane.height / 2, { steps: 10 });
  await page.mouse.up();
  const wave = await page
    .waitForFunction(
      () => {
        const state = document.querySelector(".tl-audio-clip canvas")?.getAttribute("data-wave");
        return state === "ready" || state === "failed" ? state : null;
      },
      { timeout: 10_000 },
    )
    .then((h) => h.jsonValue())
    .catch(() => "no clip");
  check("a sound dragged onto the timeline becomes a clip with its waveform decoded", wave === "ready", wave);
  await shot(page, "r0-audio");

  // Draw a rectangle with the tool and check its pixels (after the layout has settled).
  await page.keyboard.press("Escape");
  await page.locator("button[aria-label^='Rectangle']").click();
  await settledPage(page);
  const ra = await onPage(page, 0.7, 0.15);
  const rb = await onPage(page, 0.9, 0.35);
  await page.mouse.move(ra.x, ra.y);
  await page.mouse.down();
  await page.mouse.move(rb.x, rb.y, { steps: 8 });
  await page.mouse.up();
  let rectPixel = [255, 255, 255];
  for (let i = 0; i < 20 && !near(rectPixel, [116, 56, 248]); i++) {
    await sleep(100);
    rectPixel = await pixelAt(page, (ra.x + rb.x) / 2 + 15, (ra.y + rb.y) / 2 + 10);
  }
  if (!near(rectPixel, [116, 56, 248])) await shot(page, "r0b-rect-failed");
  check(
    "a rectangle drawn with the tool renders in WebView2",
    near(rectPixel, [116, 56, 248]),
    `rgb(${rectPixel})`,
  );
  // Turn the rectangle into a library character: it still renders, now through the placed copy.
  await page.locator("[aria-label='Inspector'] button::-p-text(Make character)").click();
  await page.waitForSelector("[aria-label='Character library'] [role='option']");
  await page.keyboard.press("Escape");
  await new Promise((r) => setTimeout(r, 300));
  const partPixel = await pixelAt(page, (ra.x + rb.x) / 2 + 15, (ra.y + rb.y) / 2 + 10);
  check(
    "a character made from the rectangle renders in WebView2",
    near(partPixel, [116, 56, 248]),
    `rgb(${partPixel})`,
  );
  await shot(page, "r1-assets");
  await page.locator("[role='tab']::-p-text(Scenes)").click();
  // Key the placed character (Phase 5): its tracks are saved with the scene.
  await page.mouse.click((ra.x + rb.x) / 2 + 15, (ra.y + rb.y) / 2 + 10);
  await page.keyboard.press("KeyK");
  await page.waitForSelector("[aria-label='Tracks'] .tl-key--summary");
  // Rig the character (Phase 6): a skeleton and a ready-made clip, played in the scene.
  const charSpot = { x: (ra.x + rb.x) / 2 + 15, y: (ra.y + rb.y) / 2 + 10 };
  await page.mouse.click(charSpot.x, charSpot.y, { count: 2 });
  await page.waitForSelector("[aria-label='Character editing']");
  await page.locator("[aria-label='Character mode'] [role='radio']::-p-text(Bones)").click();
  await page.locator("[aria-label='Inspector'] button::-p-text(Person)").click();
  await page.waitForSelector(".rig-list li");
  await page.locator("[aria-label='Character mode'] [role='radio']::-p-text(Animate)").click();
  await page.locator("[aria-label='Character editing'] button::-p-text(New clip)").click();
  await page.locator("[role='menuitem']::-p-text(Wave)").click();
  await page.waitForFunction(() =>
    document.querySelector(".timeline-toolbar")?.textContent.includes("Clip: Wave"),
  );
  await shot(page, "r1b-rig");
  await page.locator("[aria-label='Character editing'] button::-p-text(Done)").click();
  await page.waitForFunction(() => !document.querySelector("[aria-label='Character editing']"));
  await page.mouse.click(charSpot.x, charSpot.y);
  await page.locator("[aria-label='Inspector'] button::-p-text(Play a clip from frame)").click();
  await page.locator("[role='menuitem']::-p-text(Wave)").click();
  await page.waitForSelector("[aria-label='Tracks'] .tl-clipbar");
  // Story (Phase 7): write a script, make its scenes, give the speaker a character.
  await page.locator("[aria-label='Workspaces'] button::-p-text(Story)").click();
  await page.locator(".script-text").click();
  await page.keyboard.type(STORY_SCRIPT);
  await page.locator("[aria-label='Script breakdown'] h3").click();
  await page.locator(".script-actions button::-p-text(Make 2 scenes)").click();
  await page.waitForFunction(
    () => document.querySelectorAll("[aria-label='Story scenes'] [role='option']").length === 3,
  );
  await page.locator("button[aria-label='New character “Mia”']").click();
  await page.waitForFunction(() => !document.querySelector(".line-chip.is-warn"));
  await shot(page, "r1c-story");

  // Voices (Phase 9): save a key, pick a voice, voice a line onto its scene's timeline.
  await page.locator("button[aria-label='Settings']").click();
  await page.locator("[role='tab']::-p-text(Voices)").click();
  await page.locator("#voice-key").fill(E2E_KEY);
  await page.locator("button::-p-text(Save key)").click();
  await page.waitForSelector("[aria-label='ElevenLabs account']");
  const accountText = await page.$eval("[aria-label='ElevenLabs account']", (el) => el.textContent);
  check(
    "the API key is saved and tested against the provider (key in a header only)",
    accountText.includes("1,234 of 100,000") &&
      elevenRequests.some((r) => r.url === "/v1/user/subscription" && r.key === E2E_KEY) &&
      elevenRequests.every((r) => !r.url.includes(E2E_KEY) && !r.body.includes(E2E_KEY)),
    accountText,
  );
  await shot(page, "r1d-voice-key");
  await page.keyboard.press("Escape");
  await page.locator("button[aria-label='Choose a voice for Mia']").click();
  await page.waitForSelector("[aria-label='Voices'] li");
  await page.locator("button[aria-label='Play Adam sample']").click();
  for (let i = 0; i < 50 && !elevenRequests.some((r) => r.url === "/samples/adam.mp3"); i++) await sleep(100);
  await page.locator("button[aria-label='Use Adam']").click();
  await page.waitForSelector("::-p-text(In use)");
  await shot(page, "r1e-voice-dialog");
  await page.locator("[role='dialog'] button::-p-text(Done)").click();
  check(
    "voice samples are fetched by the backend from the provider's sample host",
    elevenRequests.some((r) => r.url === "/samples/adam.mp3" && r.key === null),
  );
  await page.locator("button[aria-label='Dialogue by Mia: Wait for me!']").click();
  await page.locator("[aria-label='Voice'] button::-p-text(Generate voice)").click();
  await page.waitForSelector("[aria-label='Takes'] li", { timeout: 30_000 });
  await page.locator("[aria-label='Voice'] button::-p-text(Regenerate)").click();
  await page.waitForFunction(() => document.querySelectorAll("[aria-label='Takes'] li").length === 2, {
    timeout: 30_000,
  });
  await shot(page, "r1f-voiced-line");
  const tts = elevenRequests.filter((r) => r.url.startsWith("/v1/text-to-speech/"));
  check(
    "a line is generated with its voice and settings, and stored as an MP3 in the project",
    tts.length === 2 &&
      JSON.parse(tts[0].body).text === "Wait for me!" &&
      JSON.parse(tts[0].body).voice_settings.similarity_boost === 0.75 &&
      list(join(projectPath, "assets", "audio")).filter((f) => f.endsWith(".mp3")).length === 2,
    `${tts.length} requests`,
  );
  await page.locator("[aria-label='Workspaces'] button::-p-text(Animation)").click();
  await page.waitForSelector('[aria-label="Scenes"]');
  await page.locator("[role='tab']::-p-text(Scenes)").click();

  // Assistant (Phase 10): save an Anthropic key, then ask Claude for a scene. The backend sends the
  // conversation to the (mock) API with the key; Claude's tool call runs as a command in the window.
  await page.locator("button[aria-label='Settings']").click();
  await page.locator("[role='tab']::-p-text(Assistant)").click();
  await page.locator("#assistant-key").fill(CLAUDE_KEY);
  await page.locator("button::-p-text(Save key)").click();
  await page.waitForSelector("[aria-label='Anthropic connection']");
  check(
    "the Anthropic key is saved and tested with a model lookup",
    claudeRequests.some((r) => r.url.startsWith("/v1/models/claude-opus-5-5") && r.key === CLAUDE_KEY),
  );
  await page.keyboard.press("Escape");
  await page.locator(".titlebar button[aria-label='Assistant']").click();
  await page.waitForSelector("aside[aria-label='Assistant'] textarea");
  await page.type("aside[aria-label='Assistant'] textarea", "Add a final scene called Finale");
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () =>
      document
        .querySelector("aside[aria-label='Assistant']")
        ?.textContent.includes("Added a scene called Finale"),
    { timeout: 30_000 },
  );
  await shot(page, "r1g-assistant");
  const sends = claudeRequests.filter((r) => r.url.startsWith("/v1/messages"));
  const firstSend = sends[0] ? JSON.parse(sends[0].body) : {};
  const secondSend = sends[1] ? JSON.parse(sends[1].body) : {};
  check(
    "Claude gets the tools, the project summary, caching, effort and fallbacks; its tool call adds a scene",
    sends.length === 2 &&
      firstSend.model === "claude-opus-5-5" &&
      firstSend.tools?.some((t) => t.name === "scene_create") &&
      !firstSend.tools?.some((t) => t.name === "asset_add") &&
      JSON.stringify(firstSend.messages).includes("<project>") &&
      firstSend.cache_control?.type === "ephemeral" &&
      firstSend.output_config?.effort === "medium" &&
      firstSend.fallbacks === "default" &&
      sends[0].beta.includes("server-side-fallback-2026-07-01") &&
      secondSend.messages?.at(-1)?.content?.[0]?.tool_use_id === "toolu_e2e1" &&
      secondSend.messages?.at(-2)?.content?.[0]?.signature === "sig_e2e" &&
      sends.every(
        (r) => r.key === CLAUDE_KEY && !r.body.includes(CLAUDE_KEY) && !r.url.includes(CLAUDE_KEY),
      ) &&
      (await page.$$eval("[aria-label='Scenes'] [role='option']", (els) =>
        els.some((el) => el.textContent.includes("Finale")),
      )),
    `${sends.length} requests`,
  );
  await chord(page, "KeyJ");

  // Claude apps (MCP): turning the connection on writes this run's connection file, and the app's own
  // bridge (`toonix --mcp-stdio`, what Claude Desktop/Code start) completes the handshake and lists the
  // tools from it.
  await page.locator("button[aria-label='Settings']").click();
  await page.locator("[role='tab']::-p-text(Assistant)").click();
  await page.locator("::-p-text(Let Claude apps on this computer use Toonix)").click();
  await page.waitForSelector("::-p-text(Ready for Claude apps)");
  const bridge = spawnSync(exe, ["--mcp-stdio"], {
    input:
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18", capabilities: {} },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "get_project_summary", arguments: {} },
        },
      ]
        .map((m) => JSON.stringify(m))
        .join("\n") + "\n",
    env: { ...process.env, TOONIX_MCP_CONFIG: join(work, "mcp.json") },
    encoding: "utf8",
    timeout: 30_000,
  });
  const answers = (bridge.stdout ?? "")
    .split("\n")
    .filter((l) => l.trim().startsWith("{"))
    .map((l) => JSON.parse(l));
  const byId = (id) => answers.find((a) => a.id === id);
  check(
    "a Claude app's bridge connects, lists Toonix's tools and reads the open project",
    byId(1)?.result?.serverInfo?.name === "toonix" &&
      byId(2)?.result?.tools?.some((t) => t.name === "scene_create" && t.inputSchema) &&
      String(byId(3)?.result?.content?.[0]?.text).includes("Finale"),
    `${answers.length} answers`,
  );
  await shot(page, "r1h-claude-apps");

  if (liveClaudeCode) {
    // The panel chat through the user's real Claude Code: only Toonix's tools, one real tool call.
    await page.locator("::-p-text(My Claude Code)").click();
    await page.waitForSelector("::-p-text(Messages run through it)", { timeout: 30_000 });
    await page.keyboard.press("Escape");
    await page.locator(".titlebar button[aria-label='Assistant']").click();
    await page.waitForSelector("aside[aria-label='Assistant'] textarea");
    await page.type(
      "aside[aria-label='Assistant'] textarea",
      "Create one new scene named Moonlit Garden with the scene_create tool. Do nothing else, then reply in one short sentence.",
    );
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll("[aria-label='Scenes'] [role='option']")].some((el) =>
          el.textContent.includes("Moonlit Garden"),
        ),
      { timeout: 240_000 },
    );
    await page.waitForFunction(() => !document.querySelector("aside[aria-label='Assistant'] .ai-status"), {
      timeout: 120_000,
    });
    await shot(page, "r1i-claude-code-chat");
    const panelText = await page.$eval("aside[aria-label='Assistant']", (el) => el.textContent);
    check(
      "a message sent through the user's Claude Code creates the scene in Toonix",
      panelText.includes("Create scene") && !panelText.includes("Stopped:"),
      panelText.slice(-160),
    );
    await chord(page, "KeyJ");
  } else {
    await page.keyboard.press("Escape");
  }

  // Save: project.json holds the assets and the object; the previous file is backed up.
  await chord(page, "KeyS");
  await page.waitForFunction(() => document.querySelector(".save-status")?.textContent.startsWith("Saved"));
  const saved = JSON.parse(readFileSync(join(projectPath, "project.json"), "utf8"));
  const sceneNodes = Object.values(saved.scenes[saved.sceneOrder[0]].nodes);
  const library = Object.values(saved.characters ?? {});
  const tracks = Object.values(saved.scenes[saved.sceneOrder[0]].tracks);
  check(
    "keyframes are saved as property tracks in project.json",
    tracks.length === 6 && tracks.every((t) => t.keyframes.length === 1 && t.keyframes[0].frame === 0),
    `${tracks.length} tracks`,
  );
  check(
    "saving writes assets, objects and the character library to project.json",
    Object.keys(saved.assets).length === 5 &&
      sceneNodes.some((n) => n.type === "image") &&
      // The drawn character, plus "Mia" made from the script's cast.
      library.length === 2 &&
      Object.values(library[0].nodes).some((n) => n.type === "rect") &&
      sceneNodes.some((n) => n.type === "character" && n.characterId === library[0].id),
  );
  check("the previous project.json was backed up", list(join(projectPath, "backups")).length === 1);
  const rigOk = (doc) => {
    const character = Object.values(doc.characters ?? {})[0];
    const nodes = Object.values(doc.scenes[doc.sceneOrder[0]].nodes);
    return (
      doc.schemaVersion === 5 &&
      Object.keys(character?.bones ?? {}).length === 16 &&
      Object.values(character?.clips ?? {}).some(
        (c) => c.name === "Wave" && Object.keys(c.tracks).length > 0,
      ) &&
      nodes.some((n) => n.type === "character" && n.clips?.length === 1)
    );
  };
  check("the rig, its clip and the clip's use in the scene are saved in project.json", rigOk(saved));
  const audioOk = (doc) => {
    const chirp = Object.values(doc.assets).find((a) => a.kind === "audio" && !a.generated);
    const clipsOf = (sc) => Object.values(sc.audioTracks).flatMap((t) => Object.values(t.clips));
    const all = Object.values(doc.scenes)
      .flatMap(clipsOf)
      .filter((c) => !c.scriptBlockId);
    return (
      Boolean(chirp) && all.length === 1 && all[0].assetId === chirp.id && Math.abs(all[0].outSec - 1) < 0.05
    );
  };
  check("the audio clip and its file reference are saved in project.json", audioOk(saved));
  const storyOk = (doc) => {
    // Found by name: scenes added later may sit between them.
    const named = (name) => Object.values(doc.scenes).find((sc) => sc.name === name);
    const park = named("Park");
    const kitchen = named("Kitchen - Night");
    const mia = Object.values(doc.characters ?? {}).find((c) => c.name === "Mia");
    const lines = doc.script?.blocks ?? [];
    return (
      doc.script?.source === STORY_SCRIPT &&
      Boolean(park && kitchen && mia) &&
      lines.length === 5 &&
      lines.filter((b) => b.kind === "dialogue").every((b) => b.characterId === mia.id) &&
      lines.slice(0, 3).every((b) => b.sceneId === park.id) &&
      lines.slice(3).every((b) => b.sceneId === kitchen.id)
    );
  };
  check("the script, its scenes and its cast are saved in project.json", storyOk(saved));
  const voiceOk = (doc) => {
    const mia = Object.values(doc.characters ?? {}).find((c) => c.name === "Mia");
    const line = (doc.script?.blocks ?? []).find((b) => b.text === "Wait for me!");
    const takes = Object.values(doc.assets).filter((a) => a.generated?.scriptBlockId === line?.id);
    const park = Object.values(doc.scenes).find((sc) => sc.name === "Park");
    const track = Object.values(park?.audioTracks ?? {}).find((t) => t.name === "Mia");
    const clips = Object.values(track?.clips ?? {});
    return (
      mia?.voice?.voiceId === "adamE2E" &&
      takes.length === 2 &&
      takes.every((t) => t.folder === "Voices" && t.durationSec > 1 && t.generated.voiceName === "Adam") &&
      track?.role === "dialogue" &&
      clips.length === 1 &&
      clips[0].scriptBlockId === line.id &&
      takes.some((t) => t.id === clips[0].assetId)
    );
  };
  check("the voice, both takes and the line's clip are saved in project.json", voiceOk(saved));
  const keyLeaks = (dir) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile() && /\.(json|txt|log)$/.test(d.name))
      .filter((d) => readFileSync(join(d.parentPath, d.name), "utf8").includes(E2E_KEY)).length;
  check("the API key is in no project file", keyLeaks(projectPath) === 0);
  check(
    "the assistant's scene is saved and the Anthropic key is in no project file",
    Object.values(saved.scenes).some((sc) => sc.name === "Finale") &&
      readdirSync(projectPath, { recursive: true, withFileTypes: true })
        .filter((d) => d.isFile() && /\.(json|txt|log)$/.test(d.name))
        .every((d) => !readFileSync(join(d.parentPath, d.name), "utf8").includes(CLAUDE_KEY)),
  );

  // Named version.
  await chord(page, "KeyH", { shift: true });
  await page.locator("[role='dialog'] input").fill("Meadow placed");
  await page.locator("button::-p-text(Save version)").click();
  await waitText(page, "Version saved");
  await page.keyboard.press("Escape");
  check("a named version is written to versions/", list(join(projectPath, "versions")).length === 1);

  // Unsaved edit, autosave, then a crash.
  await page.locator("[role='tab']::-p-text(Scenes)").click();
  await page.locator("button[aria-label='New scene']").click();
  await page.locator("button[aria-label='New scene']").click();
  await sleep(3500);
  check("unsaved changes are autosaved", list(join(projectPath, "autosaves")).length >= 1);
  await kill();

  page = await launch();
  await page.locator('[aria-label="Recent projects"] button::-p-text(Real E2E)').click();
  await waitText(page, "Recover unsaved changes?");
  await shot(page, "r2-recovery");
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") pageErrors.push(m.text());
  });
  await page.locator("button::-p-text(Recover)").click();
  // The left panel reopens on the last tab used (a killed process may not have stored the latest).
  await page.waitForSelector("[role='tab']");
  await page.locator("[role='tab']::-p-text(Scenes)").click();
  await page.waitForSelector('[aria-label="Scenes"]').catch(async (error) => {
    await shot(page, "r2b-after-recover");
    console.log("page errors:", pageErrors.join("\n"), "\ntext:", (await text(page)).slice(0, 600));
    throw error;
  });
  const scenes = await page.$$eval('[aria-label="Scenes"] [role="option"]', (rows) => rows.length);
  check("after a crash the autosaved work is recovered", scenes === 5, `${scenes} scenes`);
  check("recovered work is marked unsaved", (await text(page)).includes("Unsaved changes"));

  // Save, then lose an asset file by hand and reopen: it is flagged, not fatal.
  await chord(page, "KeyS");
  await page.waitForFunction(() => document.querySelector(".save-status")?.textContent.startsWith("Saved"));
  check("saving clears the autosaves", list(join(projectPath, "autosaves")).length === 0);
  check(
    "the rig survives reopening (reloaded and saved again intact)",
    rigOk(JSON.parse(readFileSync(join(projectPath, "project.json"), "utf8"))),
  );
  check(
    "the audio clip survives reopening",
    audioOk(JSON.parse(readFileSync(join(projectPath, "project.json"), "utf8"))),
  );
  check(
    "the script survives reopening",
    storyOk(JSON.parse(readFileSync(join(projectPath, "project.json"), "utf8"))),
  );
  check(
    "the voiced line survives reopening",
    voiceOk(JSON.parse(readFileSync(join(projectPath, "project.json"), "utf8"))),
  );

  // Story plan (Phase 11): the (mock) Claude proposes a plan, the window shows it without building
  // anything, and Apply builds editable scenes, a character with its motions, script lines and keyframes.
  const scenesBefore = scenes;
  await chord(page, "KeyJ");
  await page.waitForSelector("aside[aria-label='Assistant'] textarea");
  await page.type("aside[aria-label='Assistant'] textarea", "Plan a story about a bear called Bruno");
  await page.keyboard.press("Enter");
  await page.waitForSelector("[role='dialog'][aria-label='Story plan'], [role='dialog']", {
    timeout: 30_000,
  });
  await waitText(page, "Bruno's Walk");
  await shot(page, "r2c-plan-review");
  const untouched = JSON.parse(readFileSync(join(projectPath, "project.json"), "utf8"));
  check(
    "a proposed story plan builds nothing until it is applied",
    !("Bruno's House" in Object.fromEntries(Object.values(untouched.scenes).map((sc) => [sc.name, 1]))) &&
      (await page.$$eval("[role='dialog'] .plan-scene", (els) => els.length)) === 2,
  );
  await page.locator("[role='dialog'] button::-p-text(Apply plan)").click();
  await page.waitForFunction(() => !document.querySelector("[role='dialog']"), { timeout: 30_000 });
  await sleep(600);
  await shot(page, "r2d-plan-applied");
  await chord(page, "KeyS");
  await page.waitForFunction(() => document.querySelector(".save-status")?.textContent.startsWith("Saved"));
  const planned = JSON.parse(readFileSync(join(projectPath, "project.json"), "utf8"));
  const planOk = (doc) => {
    const house = Object.values(doc.scenes).find((sc) => sc.name === "Bruno's House");
    const park = Object.values(doc.scenes).find((sc) => sc.name === "The Park");
    const bruno = Object.values(doc.characters).find((c) => c.name === "Bruno");
    const nodes = Object.values(park?.nodes ?? {});
    return (
      doc.schemaVersion === 5 &&
      Boolean(house && park && bruno) &&
      Object.keys(doc.scenes).length === scenesBefore + 2 &&
      Object.keys(bruno.bones).length === 16 &&
      Object.values(bruno.clips).some((c) => c.name === "Walk cycle" && Object.keys(c.tracks).length > 0) &&
      nodes.some((n) => n.type === "character" && n.clips.length >= 2) &&
      Object.values(park.tracks).some((t) => t.property === "x" && t.keyframes.length === 2) &&
      doc.script.source.includes("Bruno: See you later!") &&
      doc.script.blocks.find((b) => b.text === "See you later!")?.characterId === bruno.id &&
      doc.storyPlan?.scenes.every((sc) => sc.sceneId && doc.scenes[sc.sceneId]) === true &&
      doc.storyPlan.cast[0].characterId === bruno.id
    );
  };
  check(
    "the applied plan is saved: scenes, rigged character, keyframes, script lines and the plan",
    planOk(planned),
  );
  check(
    "the new scenes are listed and the story plays (no page errors)",
    (await page.$$eval('[aria-label="Scenes"] [role="option"]', (rows) => rows.length)) ===
      scenesBefore + 2 && pageErrors.length === 0,
    pageErrors.join(" | "),
  );
  await chord(page, "KeyW");
  await page.waitForSelector('[aria-label="Recent projects"]');
  rmSync(join(projectPath, "assets/images", stored.images[0]));
  await page.locator('[aria-label="Recent projects"] button::-p-text(Real E2E)').click();
  await page.waitForSelector('[aria-label="Scenes"]');
  await page.locator("[role='tab']::-p-text(Assets)").click();
  await waitText(page, "1 file is missing");
  check("a deleted asset file is flagged instead of breaking the project", true);
  await shot(page, "r3-missing");
} catch (error) {
  check("real e2e run completed", false, String(error));
} finally {
  // Leave the user's recent-projects list as it was.
  try {
    if (browser && projectPath) {
      const [p] = (await browser.pages()).filter((x) => x.url().includes("tauri.localhost"));
      await p?.evaluate((path) => window.__TAURI_INTERNALS__.invoke("recent_remove", { path }), projectPath);
    }
  } catch {
    /* the app may already be gone */
  }
  // Remove this run's throwaway key from the credential store.
  try {
    const [p] = browser ? (await browser.pages()).filter((x) => x.url().includes("tauri.localhost")) : [];
    await p?.evaluate(() => window.__TAURI_INTERNALS__.invoke("voice_key_clear", { provider: "elevenlabs" }));
    await p?.evaluate(() => window.__TAURI_INTERNALS__.invoke("assistant_key_clear"));
  } catch {
    /* the app may already be gone */
  }
  await kill();
  eleven.close();
  claude.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed  (work folder: ${work})`);
process.exit(failed.length ? 1 : 0);
