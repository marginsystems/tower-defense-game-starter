import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { GameAudio } from '../src/audio.ts';
import {
  createGameLifecycle,
  type ContextLostEventLike,
  type LifecycleCanvas,
  type LifecycleDocument,
  type LifecycleWindow,
  type PageHideEventLike,
} from '../src/lifecycle.ts';
import { disposeSceneResources, releaseWebGLRenderer } from '../src/scene.ts';

function createMockRuntime(initialHidden = false) {
  let nextRafId = 1;
  const pendingRafs = new Map<number, (time: number) => void>();
  const winListeners = new Map<string, Set<(event: PageHideEventLike) => void>>();
  const docListeners = new Map<string, Set<() => void>>();
  const canvasListeners = new Map<string, Set<(event: unknown) => void>>();
  const registeredWinEventTypes = new Set<string>();

  let rafRequests = 0;
  let rafCancels = 0;
  let hidden = initialHidden;

  const win: LifecycleWindow = {
    requestAnimationFrame(cb) {
      rafRequests += 1;
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      rafCancels += 1;
      pendingRafs.delete(id);
    },
    addEventListener(type, listener) {
      registeredWinEventTypes.add(type);
      const set = winListeners.get(type) ?? new Set();
      set.add(listener);
      winListeners.set(type, set);
    },
    removeEventListener(type, listener) {
      winListeners.get(type)?.delete(listener);
    },
  };

  const doc: LifecycleDocument = {
    get hidden() {
      return hidden;
    },
    addEventListener(type, listener) {
      const set = docListeners.get(type) ?? new Set();
      set.add(listener);
      docListeners.set(type, set);
    },
    removeEventListener(type, listener) {
      docListeners.get(type)?.delete(listener);
    },
  };

  const canvas: LifecycleCanvas = {
    addEventListener(type, listener) {
      const set = canvasListeners.get(type) ?? new Set();
      set.add(listener as (event: unknown) => void);
      canvasListeners.set(type, set);
    },
    removeEventListener(type, listener) {
      canvasListeners.get(type)?.delete(listener as (event: unknown) => void);
    },
  };

  const flushRaf = (now: number): number => {
    const entries = [...pendingRafs.entries()];
    pendingRafs.clear();
    for (const [, cb] of entries) {
      cb(now);
    }
    return entries.length;
  };

  const setHidden = (nextHidden: boolean): void => {
    hidden = nextHidden;
    for (const fn of [...(docListeners.get('visibilitychange') ?? [])]) {
      fn();
    }
  };

  const emitPageHide = (persisted: boolean): void => {
    for (const fn of [...(winListeners.get('pagehide') ?? [])]) {
      fn({ persisted });
    }
  };

  const emitPageShow = (persisted: boolean): void => {
    for (const fn of [...(winListeners.get('pageshow') ?? [])]) {
      fn({ persisted });
    }
  };

  const emitContextLost = (): { prevented: boolean } => {
    let prevented = false;
    const ev: ContextLostEventLike = {
      preventDefault() {
        prevented = true;
      },
    };
    for (const fn of [...(canvasListeners.get('webglcontextlost') ?? [])]) {
      fn(ev);
    }
    return { prevented };
  };

  const emitContextRestored = (): void => {
    for (const fn of [...(canvasListeners.get('webglcontextrestored') ?? [])]) {
      fn(undefined);
    }
  };

  const activeListenerCount = (): number => {
    let count = 0;
    for (const set of winListeners.values()) count += set.size;
    for (const set of docListeners.values()) count += set.size;
    for (const set of canvasListeners.values()) count += set.size;
    return count;
  };

  return {
    win,
    doc,
    canvas,
    pendingRafs,
    registeredWinEventTypes,
    get rafRequests() {
      return rafRequests;
    },
    get rafCancels() {
      return rafCancels;
    },
    flushRaf,
    setHidden,
    emitPageHide,
    emitPageShow,
    emitContextLost,
    emitContextRestored,
    activeListenerCount,
  };
}

describe('GameLifecycle single-RAF loop and visibilitychange handling', () => {
  it('maintains a single RAF chain across repeated start and hide/show cycles with clock reset', () => {
    const env = createMockRuntime(false);
    const ticks: number[] = [];

    const lifecycle = createGameLifecycle({
      win: env.win,
      doc: env.doc,
      canvas: env.canvas,
      onTick: (dt) => ticks.push(dt),
    });

    lifecycle.start();
    lifecycle.start();
    assert.equal(env.pendingRafs.size, 1);
    assert.notEqual(lifecycle.getRafId(), null);

    env.flushRaf(1000);
    env.flushRaf(1016);
    assert.equal(ticks.length, 2);
    assert.equal(ticks[0], 0);
    assert.ok(Math.abs(ticks[1] - 0.016) < 1e-6);
    assert.equal(env.pendingRafs.size, 1);

    // Hide pauses loop and cancels the single stored RAF id
    env.setHidden(true);
    assert.equal(lifecycle.getRafId(), null);
    assert.equal(env.pendingRafs.size, 0);
    assert.equal(env.flushRaf(2000), 0);
    assert.equal(ticks.length, 2);

    // Rapid hide/show bursts never stack duplicate RAF chains
    env.setHidden(false);
    env.setHidden(false);
    assert.equal(env.pendingRafs.size, 1);
    env.setHidden(true);
    env.setHidden(false);
    assert.equal(env.pendingRafs.size, 1);

    // Resuming 60s later resets clock so there is no dt spike
    env.flushRaf(61000);
    env.flushRaf(61016);
    assert.equal(ticks.length, 4);
    assert.equal(ticks[2], 0);
    assert.ok(Math.abs(ticks[3] - 0.016) < 1e-6);
    assert.equal(env.pendingRafs.size, 1);
  });

  it('defers RAF scheduling when started while document is already hidden', () => {
    const env = createMockRuntime(true);
    const ticks: number[] = [];

    const lifecycle = createGameLifecycle({
      win: env.win,
      doc: env.doc,
      canvas: env.canvas,
      onTick: (dt) => ticks.push(dt),
    });

    lifecycle.start();
    assert.equal(lifecycle.getRafId(), null);
    assert.equal(env.pendingRafs.size, 0);

    env.setHidden(false);
    assert.equal(env.pendingRafs.size, 1);
    env.flushRaf(500);
    assert.equal(ticks.length, 1);
    assert.equal(ticks[0], 0);
  });
});

describe('GameLifecycle webglcontextlost and webglcontextrestored', () => {
  it('prevents default and pauses on context loss, then resumes cleanly when visible', () => {
    const env = createMockRuntime(false);
    const ticks: number[] = [];
    let lostCalls = 0;
    let restoredCalls = 0;

    const lifecycle = createGameLifecycle({
      win: env.win,
      doc: env.doc,
      canvas: env.canvas,
      onTick: (dt) => ticks.push(dt),
      onContextLost: () => {
        lostCalls += 1;
      },
      onContextRestored: () => {
        restoredCalls += 1;
      },
    });

    lifecycle.start();
    env.flushRaf(100);
    env.flushRaf(116);
    assert.equal(ticks.length, 2);

    const lostResult = env.emitContextLost();
    assert.equal(lostResult.prevented, true);
    assert.equal(lostCalls, 1);
    assert.equal(lifecycle.isContextLost(), true);
    assert.equal(lifecycle.getRafId(), null);
    assert.equal(env.pendingRafs.size, 0);

    // Visibility toggle while context is lost must not schedule RAF
    env.setHidden(true);
    env.setHidden(false);
    assert.equal(env.pendingRafs.size, 0);

    // Restore while visible resumes a single RAF with reset clock
    env.emitContextRestored();
    assert.equal(restoredCalls, 1);
    assert.equal(lifecycle.isContextLost(), false);
    assert.equal(env.pendingRafs.size, 1);

    env.flushRaf(9000);
    env.flushRaf(9016);
    assert.equal(ticks.length, 4);
    assert.equal(ticks[2], 0);
    assert.ok(Math.abs(ticks[3] - 0.016) < 1e-6);
  });

  it('does not resume on webglcontextrestored while hidden or after dispose', () => {
    const env = createMockRuntime(false);
    const ticks: number[] = [];

    const lifecycle = createGameLifecycle({
      win: env.win,
      doc: env.doc,
      canvas: env.canvas,
      onTick: (dt) => ticks.push(dt),
    });

    lifecycle.start();
    env.emitContextLost();
    env.setHidden(true);
    env.emitContextRestored();

    assert.equal(lifecycle.isContextLost(), false);
    assert.equal(env.pendingRafs.size, 0);

    // Becoming visible now starts the single RAF
    env.setHidden(false);
    assert.equal(env.pendingRafs.size, 1);

    // After dispose, context restore must not restart anything
    lifecycle.dispose();
    env.emitContextRestored();
    assert.equal(env.pendingRafs.size, 0);
  });
});

describe('GameLifecycle bfcache-safe pagehide teardown and resource disposal', () => {
  it('never registers beforeunload/unload and ignores persisted pagehide for bfcache', () => {
    const env = createMockRuntime(false);
    let disposeCalls = 0;

    const lifecycle = createGameLifecycle({
      win: env.win,
      doc: env.doc,
      canvas: env.canvas,
      onTick: () => {},
      onDispose: () => {
        disposeCalls += 1;
      },
    });

    assert.equal(env.registeredWinEventTypes.has('beforeunload'), false);
    assert.equal(env.registeredWinEventTypes.has('unload'), false);
    assert.equal(env.registeredWinEventTypes.has('pagehide'), true);

    lifecycle.start();
    assert.equal(env.pendingRafs.size, 1);

    // Persisted pagehide (bfcache) must NOT tear down resources or listeners
    env.emitPageHide(true);
    assert.equal(disposeCalls, 0);
    assert.equal(lifecycle.isDisposed(), false);
    assert.ok(env.activeListenerCount() > 0);
    assert.equal(env.pendingRafs.size, 1);

    // Hidden -> persisted pageshow resumes cleanly without duplicate RAFs
    env.setHidden(true);
    assert.equal(env.pendingRafs.size, 0);
    env.setHidden(false);
    env.emitPageShow(true);
    assert.equal(env.pendingRafs.size, 1);
  });

  it('tears down idempotently on non-persisted pagehide and removes all listeners', () => {
    const env = createMockRuntime(false);
    let disposeCalls = 0;

    const lifecycle = createGameLifecycle({
      win: env.win,
      doc: env.doc,
      canvas: env.canvas,
      onTick: () => {},
      onDispose: () => {
        disposeCalls += 1;
      },
    });

    lifecycle.start();
    const cancelsBefore = env.rafCancels;

    env.emitPageHide(false);
    assert.equal(disposeCalls, 1);
    assert.equal(lifecycle.isDisposed(), true);
    assert.equal(lifecycle.getRafId(), null);
    assert.equal(env.pendingRafs.size, 0);
    assert.equal(env.rafCancels, cancelsBefore + 1);
    assert.equal(env.activeListenerCount(), 0);

    // Second dispose and extra pagehide/start calls are idempotent no-ops
    lifecycle.dispose();
    env.emitPageHide(false);
    lifecycle.start();
    assert.equal(disposeCalls, 1);
    assert.equal(env.rafCancels, cancelsBefore + 1);
    assert.equal(env.pendingRafs.size, 0);
  });

  it('disposes deduplicated scene geometries, materials, textures, and shared pools once', () => {
    const scene = new THREE.Scene();

    const bgTex = new THREE.Texture();
    const sharedTex = new THREE.Texture();
    const unusedRingTex = new THREE.Texture();
    scene.background = bgTex;

    const shockwaveGeo = new THREE.PlaneGeometry(2, 2);
    const uniqueGeo = new THREE.BoxGeometry(1, 1, 1);
    const pointsGeo = new THREE.BufferGeometry();

    const sharedMat = new THREE.MeshBasicMaterial({ map: sharedTex });
    const secondMat = new THREE.MeshStandardMaterial({ map: sharedTex });
    const pointsMat = new THREE.PointsMaterial();

    // Multiple meshes sharing shockwaveGeo and sharedMat
    scene.add(new THREE.Mesh(shockwaveGeo, sharedMat));
    scene.add(new THREE.Mesh(shockwaveGeo, secondMat));
    scene.add(new THREE.Mesh(uniqueGeo, sharedMat));
    scene.add(new THREE.Points(pointsGeo, pointsMat));
    scene.add(new THREE.DirectionalLight(0xffffff, 1));

    const counts = new Map<object, number>();
    const track = <T extends { dispose: () => void }>(obj: T): T => {
      const orig = obj.dispose.bind(obj);
      obj.dispose = () => {
        counts.set(obj, (counts.get(obj) ?? 0) + 1);
        orig();
      };
      return obj;
    };

    const allResources = [
      bgTex,
      sharedTex,
      unusedRingTex,
      shockwaveGeo,
      uniqueGeo,
      pointsGeo,
      sharedMat,
      secondMat,
      pointsMat,
    ];
    for (const res of allResources) track(res);

    const summary = disposeSceneResources(scene, {
      geometries: [shockwaveGeo],
      materials: [sharedMat],
      textures: [sharedTex, unusedRingTex],
    });

    assert.equal(summary.geometries, 3);
    assert.equal(summary.materials, 3);
    assert.equal(summary.textures, 3);
    assert.equal(scene.children.length, 0);
    assert.equal(scene.background, null);

    for (const res of allResources) {
      assert.equal(counts.get(res), 1, 'expected every unique resource to be disposed exactly once');
    }
  });

  it('releases WebGL renderer and calls WEBGL_lose_context safely inside try/catch', () => {
    const calls: string[] = [];
    releaseWebGLRenderer({
      renderLists: {
        dispose: () => calls.push('renderLists.dispose'),
      },
      dispose: () => calls.push('renderer.dispose'),
      getContext: () => ({
        getExtension: (name: string) => {
          calls.push(`getExtension:${name}`);
          return {
            loseContext: () => calls.push('loseContext'),
          };
        },
      }),
    });

    assert.deepEqual(calls, [
      'renderLists.dispose',
      'renderer.dispose',
      'getExtension:WEBGL_lose_context',
      'loseContext',
    ]);

    // Must not throw if WEBGL_lose_context or getContext throws during teardown
    assert.doesNotThrow(() => {
      releaseWebGLRenderer({
        dispose: () => {},
        getContext: () => ({
          getExtension: () => ({
            loseContext: () => {
              throw new Error('context already lost');
            },
          }),
        }),
      });
    });
  });

  it('closes GameAudio AudioContext idempotently on dispose', () => {
    let closeCalls = 0;
    class FakeAudioContext {
      state: AudioContextState = 'running';
      resume() {
        return Promise.resolve();
      }
      close() {
        closeCalls += 1;
        this.state = 'closed';
        return Promise.resolve();
      }
    }

    const prevWindow = (globalThis as { window?: unknown }).window;
    try {
      (globalThis as { window?: unknown }).window = {
        AudioContext: FakeAudioContext,
      };
      const audio = new GameAudio();
      audio.unlock();
      audio.dispose();
      audio.dispose();
      assert.equal(closeCalls, 1);

      // Unlocking after dispose must not allocate a new AudioContext
      audio.unlock();
      audio.dispose();
      assert.equal(closeCalls, 1);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});
