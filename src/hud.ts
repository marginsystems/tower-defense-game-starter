import { TOWER_DEFS, TOWER_ORDER, type TowerType } from './config.ts';
import type { BastionSim } from './sim.ts';
import { CAMPAIGN_WAVE_COUNT } from './waves.ts';

/** A finger has no keys: on a touch screen the labels lose their key names. */
const FINGERS =
  typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;
const label = (text: string): string => (FINGERS ? text.replace(/ \[\w+\]$/, '') : text);

export interface HudCallbacks {
  onStartOrPrimary: () => void;
  onRestart: () => void;
  onSelectTower: (type: TowerType) => void;
  onUpgradeSelected: () => void;
  onSellSelected: () => void;
  onNextWave: () => void;
  onToggleSpeed: () => void;
  onTogglePause: () => void;
  onToggleMute: () => void;
}

export class GameHud {
  private readonly statWave: HTMLElement;
  private readonly statLives: HTMLElement;
  private readonly statGold: HTMLElement;
  private readonly statScore: HTMLElement;
  private readonly btnNextWave: HTMLButtonElement;
  private readonly btnSpeed: HTMLButtonElement;
  private readonly btnPause: HTMLButtonElement;
  private readonly btnMute: HTMLButtonElement;
  private readonly inspectorBar: HTMLElement;
  private readonly inspectorTitle: HTMLElement;
  private readonly inspectorMeta: HTMLElement;
  private readonly btnUpgrade: HTMLButtonElement;
  private readonly btnSell: HTMLButtonElement;
  private readonly towerBar: HTMLElement;
  private readonly toast: HTMLElement;
  private readonly overlay: HTMLElement;
  private readonly overlayEyebrow: HTMLElement;
  private readonly overlayTitle: HTMLElement;
  private readonly overlaySubtitle: HTMLElement;
  private readonly btnPrimary: HTMLButtonElement;
  private readonly btnSecondary: HTMLButtonElement;
  private readonly overlayTips: HTMLElement;

  private readonly towerButtons = new Map<TowerType, HTMLButtonElement>();
  private readonly cleanups: Array<() => void> = [];
  private toastTimeout: number | null = null;
  private lastMode: string | null = null;
  private disposed = false;

  constructor(callbacks: HudCallbacks, gameName: string, tagline: string, accentColor: string) {
    document.documentElement.style.setProperty('--accent', accentColor);
    document.title = `${gameName} - Tower Defense`;

    this.statWave = this.mustGet('stat-wave');
    this.statLives = this.mustGet('stat-lives');
    this.statGold = this.mustGet('stat-gold');
    this.statScore = this.mustGet('stat-score');
    this.btnNextWave = this.mustGet('btn-next-wave') as HTMLButtonElement;
    this.btnSpeed = this.mustGet('btn-speed') as HTMLButtonElement;
    this.btnPause = this.mustGet('btn-pause') as HTMLButtonElement;
    this.btnMute = this.mustGet('btn-mute') as HTMLButtonElement;
    this.inspectorBar = this.mustGet('inspector-bar');
    this.inspectorTitle = this.mustGet('inspector-title');
    this.inspectorMeta = this.mustGet('inspector-meta');
    this.btnUpgrade = this.mustGet('btn-upgrade') as HTMLButtonElement;
    this.btnSell = this.mustGet('btn-sell') as HTMLButtonElement;
    this.towerBar = this.mustGet('tower-bar');
    this.toast = this.mustGet('wave-toast');
    this.overlay = this.mustGet('overlay-screen');
    this.overlayEyebrow = this.mustGet('overlay-eyebrow');
    this.overlayTitle = this.mustGet('overlay-title');
    this.overlaySubtitle = this.mustGet('overlay-subtitle');
    this.btnPrimary = this.mustGet('btn-primary-action') as HTMLButtonElement;
    this.btnSecondary = this.mustGet('btn-secondary-action') as HTMLButtonElement;
    this.overlayTips = this.mustGet('overlay-tips');

    this.overlayTitle.textContent = gameName;
    this.overlaySubtitle.textContent = tagline;

    this.buildTowerButtons(callbacks.onSelectTower);

    this.listen(this.btnNextWave, 'click', () => callbacks.onNextWave());
    this.listen(this.btnSpeed, 'click', () => callbacks.onToggleSpeed());
    this.listen(this.btnPause, 'click', () => callbacks.onTogglePause());
    this.listen(this.btnMute, 'click', () => callbacks.onToggleMute());
    this.listen(this.btnUpgrade, 'click', () => callbacks.onUpgradeSelected());
    this.listen(this.btnSell, 'click', () => callbacks.onSellSelected());
    this.listen(this.btnPrimary, 'click', (e) => {
      e.stopPropagation();
      callbacks.onStartOrPrimary();
    });
    this.listen(this.btnSecondary, 'click', (e) => {
      e.stopPropagation();
      callbacks.onRestart();
    });

    // Clicking anywhere on the start overlay starts gameplay right away
    this.listen(this.overlay, 'click', () => {
      if (this.lastMode === 'title') {
        callbacks.onStartOrPrimary();
      }
    });
  }

  private listen(
    target: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject,
  ): void {
    target.addEventListener(type, listener);
    this.cleanups.push(() => target.removeEventListener(type, listener));
  }

  private mustGet(id: string): HTMLElement {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Missing required HUD element #${id}`);
    return el;
  }

  private buildTowerButtons(onSelect: (type: TowerType) => void): void {
    this.towerBar.innerHTML = '';
    for (const type of TOWER_ORDER) {
      const def = TOWER_DEFS[type];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tower-card';
      btn.style.setProperty('--card-color', def.color);
      btn.title = `${def.name}: ${def.description}`;
      btn.innerHTML = `
        <span class="tower-swatch"></span>
        <span class="tower-info">
          <span class="tower-name"><span class="kbd">${def.hotkey}</span>${def.shortName}</span>
          <span class="tower-cost">${def.cost}g</span>
        </span>
      `;
      this.listen(btn, 'click', () => onSelect(type));
      this.towerBar.appendChild(btn);
      this.towerButtons.set(type, btn);
    }
  }

  showToast(message: string): void {
    if (this.disposed) return;
    this.toast.textContent = message;
    this.toast.classList.add('visible');
    if (this.toastTimeout !== null) {
      window.clearTimeout(this.toastTimeout);
    }
    this.toastTimeout = window.setTimeout(() => {
      this.toast.classList.remove('visible');
      this.toastTimeout = null;
    }, 2200);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.toastTimeout !== null) {
      window.clearTimeout(this.toastTimeout);
      this.toastTimeout = null;
    }
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups.length = 0;
  }

  sync(sim: BastionSim, muted: boolean): void {
    const waveLabel =
      sim.wave === 0
        ? `1/${CAMPAIGN_WAVE_COUNT}`
        : sim.endlessMode || sim.wave > CAMPAIGN_WAVE_COUNT
          ? `${sim.wave} ∞`
          : `${sim.wave}/${CAMPAIGN_WAVE_COUNT}`;
    this.statWave.textContent = waveLabel;
    this.statLives.textContent = String(sim.lives);
    this.statGold.textContent = `${sim.gold}g`;
    this.statScore.textContent = String(sim.score);

    // Next wave control
    if (sim.mode !== 'playing' || sim.waveActive) {
      this.btnNextWave.disabled = true;
      this.btnNextWave.textContent = label(sim.waveActive ? `Wave ${sim.wave} Live` : 'Wave [N]');
    } else {
      this.btnNextWave.disabled = false;
      const secs = Math.max(1, Math.ceil(sim.nextWaveTimer));
      this.btnNextWave.textContent = label(`Next (${secs}s) +15g [N]`);
    }

    this.btnSpeed.textContent = label(sim.speed === 2 ? '2x [F]' : '1x [F]');
    this.btnSpeed.classList.toggle('btn-active', sim.speed === 2);

    this.btnPause.textContent = label(sim.mode === 'paused' ? 'Resume [P]' : 'Pause [P]');
    this.btnPause.classList.toggle('btn-active', sim.mode === 'paused');

    this.btnMute.textContent = label(muted ? 'Muted [M]' : 'Sound [M]');
    this.btnMute.classList.toggle('btn-active', muted);

    // Tower cards
    for (const type of TOWER_ORDER) {
      const btn = this.towerButtons.get(type);
      if (!btn) continue;
      const def = TOWER_DEFS[type];
      btn.classList.toggle('selected', sim.selectedTowerType === type);
      btn.classList.toggle('unaffordable', sim.gold < def.cost);
    }

    // Selected tower upgrade/sell inspector bar
    const selectedTower =
      sim.getTowerById(sim.selectedTowerId) ?? sim.getTowerAt(sim.cursor.col, sim.cursor.row);
    if (selectedTower && sim.mode === 'playing') {
      const def = TOWER_DEFS[selectedTower.type];
      const spec = sim.getTowerLevelSpec(selectedTower);
      this.inspectorBar.classList.remove('hidden');
      this.inspectorTitle.textContent = `${def.name} Lv.${selectedTower.level}`;
      this.inspectorMeta.textContent = `DMG ${spec.damage} · RNG ${spec.range.toFixed(1)}`;

      if (selectedTower.level >= 3) {
        this.btnUpgrade.disabled = true;
        this.btnUpgrade.textContent = 'MAX LEVEL';
      } else {
        this.btnUpgrade.disabled = sim.gold < spec.upgradeCost;
        this.btnUpgrade.textContent = label(`Upgrade ${spec.upgradeCost}g [U]`);
      }
      this.btnSell.textContent = label(`Sell +${sim.getSellValue(selectedTower)}g [X]`);
    } else {
      this.inspectorBar.classList.add('hidden');
    }

    // Mode overlay
    if (this.lastMode !== sim.mode) {
      this.lastMode = sim.mode;
      this.updateOverlay(sim);
    }
  }

  private updateOverlay(sim: BastionSim): void {
    if (sim.mode === 'playing') {
      this.overlay.classList.add('hidden');
      return;
    }

    this.overlay.classList.remove('hidden');

    if (sim.mode === 'title') {
      this.overlayEyebrow.textContent = 'Tactical Tabletop Defense';
      this.overlayTitle.textContent = sim.config.name;
      this.overlaySubtitle.textContent = sim.config.tagline;
      this.btnPrimary.textContent = label('Deploy & Play [Space]');
      this.btnSecondary.style.display = 'none';
      this.overlayTips.textContent = FINGERS
        ? 'Tap anywhere to start Wave 1'
        : 'Click anywhere or press Space / Enter to start Wave 1 immediately';
    } else if (sim.mode === 'paused') {
      this.overlayEyebrow.textContent = `Wave ${sim.wave} · ${sim.waveTitle}`;
      this.overlayTitle.textContent = 'Paused';
      this.overlaySubtitle.textContent = `Score ${sim.score} pts · ${sim.gold}g available · ${sim.lives} lives remaining`;
      this.btnPrimary.textContent = label('Resume [P]');
      this.btnSecondary.style.display = 'inline-block';
      this.btnSecondary.textContent = label('Restart [R]');
      this.overlayTips.textContent = FINGERS ? '' : 'Press P, Esc, or Space to resume defense';
    } else if (sim.mode === 'victory') {
      this.overlayEyebrow.textContent = 'Bastion Secured';
      this.overlayTitle.textContent = 'Victory!';
      this.overlaySubtitle.textContent = `All ${CAMPAIGN_WAVE_COUNT} waves defeated! Final Score: ${sim.score} pts (+500 victory bonus).`;
      this.btnPrimary.textContent = label('Continue Endless [Space]');
      this.btnSecondary.style.display = 'inline-block';
      this.btnSecondary.textContent = label('Play Again [R]');
      this.overlayTips.textContent = FINGERS ? '' : 'Press Space for Endless Wave 6+ or R to start fresh';
    } else {
      this.overlayEyebrow.textContent = `Core Crystal Breached · Wave ${sim.wave}`;
      this.overlayTitle.textContent = 'Defeat';
      this.overlaySubtitle.textContent = `Final Score: ${sim.score} pts · ${sim.kills} enemies stopped.`;
      this.btnPrimary.textContent = label('Play Again [Space]');
      this.btnSecondary.style.display = 'none';
      this.overlayTips.textContent = FINGERS ? '' : 'Press Space, Enter, or R to defend the bastion again';
    }
  }
}
