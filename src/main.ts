import { GameAudio } from './audio.ts';
import { DEFAULT_GAME_CONFIG, type TowerType } from './config.ts';
import { GameHud } from './hud.ts';
import { createGameLifecycle } from './lifecycle.ts';
import { BastionScene } from './scene.ts';
import { BastionSim, type DebugSnapshot, type SimEvent } from './sim.ts';

interface OwaBridge {
  score?: (value: number, opts?: { unit?: string; board?: string }) => void;
}

interface GameDebugInfo extends DebugSnapshot {
  readonly muted: boolean;
}

declare global {
  interface Window {
    OWA?: OwaBridge;
    readonly __GAME_DEBUG__: GameDebugInfo;
  }
}

function reportScore(score: number): void {
  if (score <= 0) return;
  try {
    window.OWA?.score?.(score, { unit: 'pts', board: 'high-score' });
  } catch {
    // Never let host bridge issues affect gameplay
  }
}

function bootstrap(): void {
  const mount = document.getElementById('canvas-mount');
  if (!mount) {
    throw new Error('Missing #canvas-mount container');
  }

  const sim = new BastionSim(DEFAULT_GAME_CONFIG, { preplaceStarter: true });
  const scene = new BastionScene(mount);
  const audio = new GameAudio();

  let lastReportedScore = 0;

  const processEvents = (events: SimEvent[]): void => {
    if (events.length === 0) return;
    scene.processEvents(events);
    audio.handleEvents(events);

    for (const ev of events) {
      if (ev.type === 'wave_started') {
        hud.showToast(`Wave ${ev.wave}: ${ev.title}`);
      } else if (ev.type === 'wave_cleared') {
        hud.showToast(`Wave ${ev.wave} Cleared! +${ev.bonusGold}g`);
      } else if (ev.type === 'score_changed' && ev.score > lastReportedScore) {
        lastReportedScore = ev.score;
        reportScore(ev.score);
      }
    }
  };

  const upgradeCurrentTower = (): void => {
    if (sim.mode !== 'playing') return;
    const target =
      sim.getTowerById(sim.selectedTowerId) ?? sim.getTowerAt(sim.cursor.col, sim.cursor.row);
    if (!target) return;
    sim.upgradeTower(target.id);
    processEvents(sim.drainEvents());
  };

  const sellCurrentTower = (): void => {
    if (sim.mode !== 'playing') return;
    const target =
      sim.getTowerById(sim.selectedTowerId) ?? sim.getTowerAt(sim.cursor.col, sim.cursor.row);
    if (!target) return;
    sim.sellTower(target.id);
    processEvents(sim.drainEvents());
  };

  const hud = new GameHud(
    {
      onStartOrPrimary: () => {
        audio.unlock();
        if (sim.mode === 'gameover') {
          lastReportedScore = 0;
        }
        sim.startGame();
        processEvents(sim.drainEvents());
      },
      onRestart: () => {
        audio.unlock();
        lastReportedScore = 0;
        sim.restart();
        processEvents(sim.drainEvents());
      },
      onSelectTower: (type: TowerType) => {
        audio.unlock();
        sim.selectTowerType(type);
      },
      onUpgradeSelected: () => {
        audio.unlock();
        upgradeCurrentTower();
      },
      onSellSelected: () => {
        audio.unlock();
        sellCurrentTower();
      },
      onNextWave: () => {
        audio.unlock();
        sim.startNextWave(true);
        processEvents(sim.drainEvents());
      },
      onToggleSpeed: () => {
        audio.unlock();
        sim.toggleSpeed();
      },
      onTogglePause: () => {
        sim.togglePause();
      },
      onToggleMute: () => {
        audio.toggleMute();
      },
    },
    sim.config.name,
    sim.config.tagline,
    sim.config.accentColor,
  );

  Object.defineProperty(window, '__GAME_DEBUG__', {
    configurable: true,
    enumerable: true,
    get: (): GameDebugInfo =>
      Object.freeze({
        ...sim.getDebugSnapshot(),
        muted: audio.isMuted(),
      }),
  });

  // Pointer / Touch interaction on the 3D diorama
  const canvas = scene.renderer.domElement;
  const onPointerMove = (e: PointerEvent): void => {
    if (sim.mode !== 'playing') return;
    const cell = scene.pickCellFromClient(e.clientX, e.clientY);
    if (cell) {
      sim.setCursor(cell.col, cell.row);
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    audio.unlock();
    if (sim.mode === 'title') {
      sim.startGame();
      processEvents(sim.drainEvents());
      return;
    }
    if (sim.mode !== 'playing') return;
    const cell = scene.pickCellFromClient(e.clientX, e.clientY);
    if (cell) {
      sim.handlePadClick(cell.col, cell.row);
      processEvents(sim.drainEvents());
    }
  };

  // Full keyboard support (WASD / Arrows / Space / Enter / 1-3 / U / X / N / F / P / Esc / R / M)
  const onKeyDown = (e: KeyboardEvent): void => {
    if (
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight' ||
      e.code === 'Space'
    ) {
      e.preventDefault();
    }

    const key = e.key.toLowerCase();

    if (key === 'm') {
      audio.toggleMute();
      return;
    }

    if (key === 'r') {
      audio.unlock();
      lastReportedScore = 0;
      sim.restart();
      processEvents(sim.drainEvents());
      return;
    }

    if (key === 'p' || e.code === 'Escape') {
      sim.togglePause();
      return;
    }

    if (sim.mode === 'title') {
      if (e.code === 'Space' || e.code === 'Enter') {
        audio.unlock();
        sim.startGame();
        processEvents(sim.drainEvents());
      }
      return;
    }

    if (sim.mode === 'paused') {
      if (e.code === 'Space' || e.code === 'Enter') {
        sim.setPaused(false);
      }
      return;
    }

    if (sim.mode === 'victory') {
      if (e.code === 'Space' || e.code === 'Enter') {
        audio.unlock();
        sim.continueEndless();
        processEvents(sim.drainEvents());
      }
      return;
    }

    if (sim.mode === 'gameover') {
      if (e.code === 'Space' || e.code === 'Enter') {
        audio.unlock();
        lastReportedScore = 0;
        sim.restart();
        processEvents(sim.drainEvents());
      }
      return;
    }

    // Active playing controls
    if (e.code === 'ArrowRight' || key === 'd') {
      sim.moveCursor(1, 0);
    } else if (e.code === 'ArrowLeft' || key === 'a') {
      sim.moveCursor(-1, 0);
    } else if (e.code === 'ArrowUp' || key === 'w') {
      sim.moveCursor(0, -1);
    } else if (e.code === 'ArrowDown' || key === 's') {
      sim.moveCursor(0, 1);
    } else if (e.key === '1') {
      sim.selectTowerType('pulse');
    } else if (e.key === '2') {
      sim.selectTowerType('frost');
    } else if (e.key === '3') {
      sim.selectTowerType('mortar');
    } else if (e.code === 'Space' || e.code === 'Enter') {
      audio.unlock();
      sim.handleCursorAction();
      processEvents(sim.drainEvents());
    } else if (key === 'u') {
      audio.unlock();
      upgradeCurrentTower();
    } else if (key === 'x' || e.code === 'Backspace') {
      audio.unlock();
      sellCurrentTower();
    } else if (key === 'n') {
      audio.unlock();
      sim.startNextWave(true);
      processEvents(sim.drainEvents());
    } else if (key === 'f') {
      sim.toggleSpeed();
    }
  };

  const onResize = (): void => {
    scene.resize();
  };

  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onResize);

  // Render initial live diorama frame immediately when visible
  hud.sync(sim, audio.isMuted());
  if (!document.hidden) {
    scene.syncAndRender(sim, 0.016);
  }

  const lifecycle = createGameLifecycle({
    win: window,
    doc: document,
    canvas,
    onTick: (dt) => {
      const events = sim.step(dt);
      processEvents(events);
      hud.sync(sim, audio.isMuted());
      scene.syncAndRender(sim, dt);
    },
    onContextRestored: () => {
      scene.resize();
    },
    onDispose: () => {
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      hud.dispose();
      audio.dispose();
      scene.dispose();
    },
  });

  lifecycle.start();
}

bootstrap();
