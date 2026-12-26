#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(ROOT, '..');
const HOST = '127.0.0.1';
const PORT = Number(process.env.SMOKE_PORT || 4193);
const CDP_PORT = Number(process.env.CDP_PORT || 9229);
const COVER_PATH = resolve(REPO_ROOT, 'cover.png');
const PROFILE_DIR = resolve(REPO_ROOT, '.scratch', 'chrome-smoke-profile');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/c/Program Files/Google/Chrome/Application/chrome.exe',
    '/c/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Could not locate Chrome executable. Checked: ${candidates.join(', ')}`);
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // retry
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolveOpen, rejectOpen) => {
      this.ws.addEventListener('open', () => resolveOpen(), { once: true });
      this.ws.addEventListener('error', (err) => rejectOpen(err), { once: true });
    });

    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        } else {
          res(msg.result);
        }
      } else if (msg.method) {
        const list = this.listeners.get(msg.method) || [];
        for (const fn of list) fn(msg.params);
      }
    });
  }

  on(method, fn) {
    const list = this.listeners.get(method) || [];
    list.push(fn);
    this.listeners.set(method, list);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolveCmd, rejectCmd) => {
      this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page exception during eval: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception || {})}`,
      );
    }
    return res.result?.value;
  }

  async pressKey(key, code, keyCode) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
    await sleep(45);
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
    await sleep(75);
  }

  async click(x, y) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'none',
    });
    await sleep(40);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await sleep(45);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await sleep(80);
  }

  async close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function run() {
  const chromePath = findChromeBinary();
  mkdirSync(PROFILE_DIR, { recursive: true });

  const serverProc = spawn(process.execPath, [resolve(REPO_ROOT, 'serve.mjs')], {
    cwd: REPO_ROOT,
    env: { ...process.env, HOST, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let chromeProc = null;
  let cdp = null;

  try {
    await waitForHttp(`http://${HOST}:${PORT}/`, 12000);

    // Start windowed Chrome with hardware WebGL and muted audio (no --use-gl or --use-angle)
    const chromeArgs = [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${PROFILE_DIR}`,
      '--mute-audio',
      '--window-size=1280,760',
      '--window-position=40,40',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--autoplay-policy=no-user-gesture-required',
      'about:blank',
    ];

    chromeProc = spawn(chromePath, chromeArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const targetsRes = await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`, 20000);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pageTarget) {
      throw new Error(`No inspectable page target found: ${JSON.stringify(targets)}`);
    }

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    const consoleErrors = [];
    const pageExceptions = [];
    const failedRequests = [];

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(text);
      }
    });
    cdp.on('Runtime.exceptionThrown', (params) => {
      pageExceptions.push(params.exceptionDetails?.text || JSON.stringify(params));
    });
    cdp.on('Network.loadingFailed', (params) => {
      if (!params.canceled) {
        failedRequests.push(`${params.errorText} (${params.type})`);
      }
    });
    cdp.on('Network.responseReceived', (params) => {
      if (params.response.status >= 400) {
        failedRequests.push(`HTTP ${params.response.status} ${params.response.url}`);
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    // Pin exact 1280x720 viewport for deterministic screenshots and layout checks
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // Enforce muted audio + OWA score spy BEFORE document loads
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        try {
          window.localStorage.setItem('rainline.audio', '{"volume":0.8,"muted":true}');
        } catch {}
        window.__OWA_SCORES__ = [];
        window.OWA = {
          score: (value, opts) => {
            window.__OWA_SCORES__.push({ value, opts });
          }
        };
      `,
    });

    const pageUrl = `http://${HOST}:${PORT}/?mute=1`;
    await cdp.send('Page.navigate', { url: pageUrl });
    await sleep(1600);

    // 1. Check WebGL renderer, viewport scrollbars, live title diorama, and muted audio
    const bootReport = await cdp.evaluate(`(() => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return { error: 'no canvas' };
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      let renderer = 'unknown';
      if (gl) {
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      }
      return {
        renderer,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        debug: window.__GAME_DEBUG__,
      };
    })()`);

    assert.ok(!bootReport.error, `Canvas check failed: ${bootReport.error}`);
    assert.ok(
      bootReport.scrollHeight <= bootReport.innerHeight + 2,
      `Unexpected vertical scrollbar: scrollHeight=${bootReport.scrollHeight} innerHeight=${bootReport.innerHeight}`,
    );
    assert.ok(
      bootReport.scrollWidth <= bootReport.innerWidth + 2,
      `Unexpected horizontal scrollbar: scrollWidth=${bootReport.scrollWidth} innerWidth=${bootReport.innerWidth}`,
    );
    assert.equal(bootReport.debug.mode, 'title', 'Expected initial mode to be title');
    assert.equal(bootReport.debug.muted, true, 'Expected game to boot muted');
    assert.ok(
      /nvidia/i.test(bootReport.renderer),
      `Expected NVIDIA GPU WebGL renderer, got: ${bootReport.renderer}`,
    );

    const shotTitle = await cdp.send('Page.captureScreenshot', { format: 'png' });

    // 2. Click center of viewport to start gameplay immediately
    await cdp.click(640, 360);
    await sleep(350);

    const afterStart = await cdp.evaluate('window.__GAME_DEBUG__');
    assert.equal(afterStart.mode, 'playing', 'Clicking center should start playing mode');
    assert.equal(afterStart.wave, 1, 'Wave 1 should start immediately on Play');
    const shotPlayingStart = await cdp.send('Page.captureScreenshot', { format: 'png' });
    assert.notEqual(
      shotTitle.data,
      shotPlayingStart.data,
      'Canvas frame must visually change after starting gameplay',
    );

    // 3. Test cursor movement via ArrowRight, d, w and tower building via keys
    const cursorBefore = afterStart.cursor;
    await cdp.pressKey('ArrowRight', 'ArrowRight', 39);
    const cursorAfterRight = await cdp.evaluate('window.__GAME_DEBUG__.cursor');
    assert.equal(cursorAfterRight.col, cursorBefore.col + 1, 'ArrowRight must move cursor right');

    // Place a Frost Spire (2) on (5, 2) via Space
    await cdp.pressKey('2', 'Digit2', 50);
    await cdp.pressKey(' ', 'Space', 32);
    await sleep(160);

    // Verify d moves cursor right and w moves cursor up
    await cdp.pressKey('d', 'KeyD', 68);
    const cursorAfterD = await cdp.evaluate('window.__GAME_DEBUG__.cursor');
    assert.equal(cursorAfterD.col, cursorAfterRight.col + 1, 'd key must move cursor right');

    await cdp.pressKey('w', 'KeyW', 87);
    const cursorAfterW = await cdp.evaluate('window.__GAME_DEBUG__.cursor');
    assert.equal(cursorAfterW.row, cursorAfterD.row - 1, 'w key must move cursor up');

    // Move cursor to central pad (4, 3) ready for Mortar Cannon
    await cdp.pressKey('a', 'KeyA', 65);
    await cdp.pressKey('a', 'KeyA', 65);
    await cdp.pressKey('s', 'KeyS', 83);
    await cdp.pressKey('s', 'KeyS', 83);

    // 4. Let Wave 1 combat run until enemies spawn, towers fire, and kills + OWA score register
    let midBattle = null;
    for (let i = 0; i < 40; i += 1) {
      await sleep(250);
      midBattle = await cdp.evaluate('({ debug: window.__GAME_DEBUG__, owa: window.__OWA_SCORES__ })');
      if (
        midBattle.debug.shotsFired >= 4 &&
        midBattle.debug.score > 0 &&
        midBattle.debug.gold >= 95
      ) {
        break;
      }
    }

    assert.ok(midBattle, 'Failed to read mid-battle debug state');
    assert.ok(midBattle.debug.towerCount >= 2, `Expected >= 2 towers placed, got ${midBattle.debug.towerCount}`);
    assert.ok(midBattle.debug.shotsFired >= 2, `Expected towers to fire, got ${midBattle.debug.shotsFired}`);
    assert.ok(midBattle.debug.score > 0, `Expected score > 0 during Wave 1, got ${midBattle.debug.score}`);
    assert.ok(
      midBattle.owa.length > 0 && midBattle.owa[midBattle.owa.length - 1].value > 0,
      'Expected window.OWA.score to be reported during Wave 1',
    );

    // Deploy a Mortar Cannon (3) at (4, 3) once >= 95g is earned so all 3 tower classes shine
    if (midBattle.debug.gold >= 95) {
      await cdp.pressKey('3', 'Digit3', 51);
      await cdp.pressKey(' ', 'Space', 32);
      await sleep(160);
    } else {
      await cdp.pressKey('1', 'Digit1', 49);
      await cdp.pressKey(' ', 'Space', 32);
      await sleep(160);
    }

    // Move cursor to (7, 3) on the eastern bastion so the board center stays clear for combat visuals
    await cdp.pressKey('d', 'KeyD', 68);
    await cdp.pressKey('d', 'KeyD', 68);
    await cdp.pressKey('d', 'KeyD', 68);
    await sleep(140);

    // Advance cleanly into Wave 2 Swarm Surge (or catch active multi-enemy combat) for an iconic cover.png
    let coverState = await cdp.evaluate('window.__GAME_DEBUG__');
    if (coverState.wave === 1 && coverState.waveActive) {
      await cdp.pressKey('f', 'KeyF', 70); // 2x speed briefly to clear Wave 1
      for (let i = 0; i < 45; i += 1) {
        await sleep(220);
        coverState = await cdp.evaluate('window.__GAME_DEBUG__');
        if (!coverState.waveActive) break;
      }
      await cdp.pressKey('f', 'KeyF', 70); // back to crisp 1x speed
    }

    if (!coverState.waveActive) {
      await cdp.pressKey('n', 'KeyN', 78); // Launch Wave 2 (Swarm Surge)
    }

    // Wait until a dense formation of enemies is visibly marching into the central chokepoint under fire
    for (let i = 0; i < 35; i += 1) {
      await sleep(200);
      coverState = await cdp.evaluate('window.__GAME_DEBUG__');
      if (coverState.enemyCount >= 4 && coverState.wave >= 2) {
        await sleep(550);
        coverState = await cdp.evaluate('window.__GAME_DEBUG__');
        break;
      }
    }

    assert.ok(coverState.towerCount >= 3, `Expected >= 3 towers placed, got ${coverState.towerCount}`);

    const coverShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    assert.notEqual(
      shotPlayingStart.data,
      coverShot.data,
      'Canvas screenshot must visibly evolve during combat',
    );
    writeFileSync(COVER_PATH, Buffer.from(coverShot.data, 'base64'));

    // Assert zero runtime errors
    assert.deepEqual(consoleErrors, [], `Console errors detected: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageExceptions, [], `Uncaught exceptions detected: ${pageExceptions.join('; ')}`);
    assert.deepEqual(failedRequests, [], `Failed HTTP requests detected: ${failedRequests.join('; ')}`);

    console.log(
      JSON.stringify(
        {
          ok: true,
          renderer: bootReport.renderer,
          viewport: `${bootReport.innerWidth}x${bootReport.innerHeight}`,
          scrollbars: false,
          coverPath: COVER_PATH,
          finalDebug: coverState,
          owaScoresReported: midBattle.owa.length,
        },
        null,
        2,
      ),
    );
  } finally {
    if (cdp) await cdp.close();
    if (chromeProc) {
      try {
        chromeProc.kill();
      } catch {
        // ignore
      }
    }
    try {
      serverProc.kill();
    } catch {
      // ignore
    }
    await sleep(300);
    try {
      rmSync(PROFILE_DIR, { recursive: true, force: true });
    } catch {
      // ignore cleanup locks on Windows
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
