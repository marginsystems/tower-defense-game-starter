export interface PageHideEventLike {
  readonly persisted: boolean;
}

export interface ContextLostEventLike {
  preventDefault(): void;
}

export interface LifecycleWindow {
  requestAnimationFrame(callback: (time: number) => void): number;
  cancelAnimationFrame(handle: number): void;
  addEventListener(type: 'pagehide', listener: (event: PageHideEventLike) => void): void;
  removeEventListener(type: 'pagehide', listener: (event: PageHideEventLike) => void): void;
  addEventListener(type: 'pageshow', listener: (event: PageHideEventLike) => void): void;
  removeEventListener(type: 'pageshow', listener: (event: PageHideEventLike) => void): void;
}

export interface LifecycleDocument {
  readonly hidden: boolean;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface LifecycleCanvas {
  addEventListener(
    type: 'webglcontextlost',
    listener: (event: ContextLostEventLike) => void,
  ): void;
  removeEventListener(
    type: 'webglcontextlost',
    listener: (event: ContextLostEventLike) => void,
  ): void;
  addEventListener(type: 'webglcontextrestored', listener: () => void): void;
  removeEventListener(type: 'webglcontextrestored', listener: () => void): void;
}

export interface GameLifecycleOptions {
  readonly win?: LifecycleWindow;
  readonly doc?: LifecycleDocument;
  readonly canvas: LifecycleCanvas;
  readonly maxDt?: number;
  readonly onTick: (dt: number, now: number) => void;
  readonly onDispose?: () => void;
  readonly onContextLost?: () => void;
  readonly onContextRestored?: () => void;
}

export interface GameLifecycle {
  start(): void;
  dispose(): void;
  isDisposed(): boolean;
  isRunning(): boolean;
  isContextLost(): boolean;
  getRafId(): number | null;
}

export function createGameLifecycle(options: GameLifecycleOptions): GameLifecycle {
  const win: LifecycleWindow = options.win ?? window;
  const doc: LifecycleDocument = options.doc ?? document;
  const { canvas, onTick, onDispose, onContextLost, onContextRestored } = options;
  const maxDt = options.maxDt ?? 0.1;

  let rafId: number | null = null;
  let lastTimestamp: number | null = null;
  let started = false;
  let contextLost = false;
  let disposed = false;

  const canRun = (): boolean => started && !disposed && !contextLost && !doc.hidden;

  const cancelPendingFrame = (): void => {
    if (rafId !== null) {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const onFrame = (now: number): void => {
    rafId = null;
    if (!canRun()) return;

    const dt =
      lastTimestamp === null
        ? 0
        : Math.min(maxDt, Math.max(0, (now - lastTimestamp) / 1000));
    lastTimestamp = now;

    onTick(dt, now);

    if (canRun() && rafId === null) {
      rafId = win.requestAnimationFrame(onFrame);
    }
  };

  const scheduleNextFrame = (): void => {
    if (!canRun() || rafId !== null) return;
    rafId = win.requestAnimationFrame(onFrame);
  };

  const pauseLoop = (): void => {
    cancelPendingFrame();
    lastTimestamp = null;
  };

  const resumeLoop = (): void => {
    if (!canRun()) return;
    if (rafId === null) {
      lastTimestamp = null;
      rafId = win.requestAnimationFrame(onFrame);
    }
  };

  const onVisibilityChange = (): void => {
    if (disposed) return;
    if (doc.hidden) {
      pauseLoop();
    } else {
      resumeLoop();
    }
  };

  const onWebGLContextLost = (event: ContextLostEventLike): void => {
    event.preventDefault();
    if (disposed) return;
    contextLost = true;
    pauseLoop();
    onContextLost?.();
  };

  const onWebGLContextRestored = (): void => {
    contextLost = false;
    if (disposed) return;
    onContextRestored?.();
    resumeLoop();
  };

  const onPageShow = (event: PageHideEventLike): void => {
    if (disposed || !event.persisted) return;
    lastTimestamp = null;
    scheduleNextFrame();
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    started = false;
    pauseLoop();

    doc.removeEventListener('visibilitychange', onVisibilityChange);
    win.removeEventListener('pagehide', onPageHide);
    win.removeEventListener('pageshow', onPageShow);
    canvas.removeEventListener('webglcontextlost', onWebGLContextLost);
    canvas.removeEventListener('webglcontextrestored', onWebGLContextRestored);

    onDispose?.();
  };

  const onPageHide = (event: PageHideEventLike): void => {
    if (event.persisted) return;
    dispose();
  };

  doc.addEventListener('visibilitychange', onVisibilityChange);
  win.addEventListener('pagehide', onPageHide);
  win.addEventListener('pageshow', onPageShow);
  canvas.addEventListener('webglcontextlost', onWebGLContextLost);
  canvas.addEventListener('webglcontextrestored', onWebGLContextRestored);

  return {
    start(): void {
      if (disposed) return;
      started = true;
      scheduleNextFrame();
    },
    dispose,
    isDisposed(): boolean {
      return disposed;
    },
    isRunning(): boolean {
      return rafId !== null;
    },
    isContextLost(): boolean {
      return contextLost;
    },
    getRafId(): number | null {
      return rafId;
    },
  };
}
