import type { SimEvent } from './sim.ts';

const STORAGE_KEY = 'rainline.audio';

interface AudioPrefs {
  volume: number;
  muted: boolean;
}

export class GameAudio {
  private ctx: AudioContext | null = null;
  private prefs: AudioPrefs;
  private lastShotSound = 0;
  private disposed = false;

  constructor() {
    this.prefs = this.loadPrefs();
  }

  private loadPrefs(): AudioPrefs {
    let volume = 0.8;
    let muted = false;

    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AudioPrefs>;
        if (typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)) {
          volume = Math.max(0, Math.min(1, parsed.volume));
        }
        if (typeof parsed.muted === 'boolean') {
          muted = parsed.muted;
        }
      }
    } catch {
      // Ignore storage access errors in restricted iframes
    }

    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('mute') === '1' || params.get('muted') === '1') {
        muted = true;
      }
    } catch {
      // Ignore URL parse issues
    }

    return { volume, muted };
  }

  private savePrefs(): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.prefs));
    } catch {
      // Ignore storage write errors
    }
  }

  isMuted(): boolean {
    return this.prefs.muted;
  }

  toggleMute(): boolean {
    this.prefs.muted = !this.prefs.muted;
    this.savePrefs();
    return this.prefs.muted;
  }

  unlock(): void {
    if (this.disposed || this.prefs.muted) return;
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      this.ctx = new AudioCtor();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== 'closed') {
      try {
        void ctx.close().catch(() => {});
      } catch {
        // Ignore AudioContext close failures during teardown
      }
    }
  }

  private ensureReady(): AudioContext | null {
    if (this.prefs.muted || this.prefs.volume <= 0.001) return null;
    this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return null;
    return this.ctx;
  }

  private playTone(
    freqStart: number,
    freqEnd: number,
    duration: number,
    type: OscillatorType,
    gainPeak: number,
    delay = 0,
  ): void {
    const ctx = this.ensureReady();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration);

    const vol = gainPeak * this.prefs.volume;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  private playNoiseBurst(duration: number, filterFreq: number, gainPeak: number): void {
    const ctx = this.ensureReady();
    if (!ctx) return;

    const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i += 1) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / sampleCount);
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = filterFreq;

    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(gainPeak * this.prefs.volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
  }

  handleEvents(events: readonly SimEvent[]): void {
    if (this.disposed || this.prefs.muted) return;
    const nowMs = performance.now();

    for (const ev of events) {
      switch (ev.type) {
        case 'tower_placed':
          this.playTone(320, 520, 0.11, 'triangle', 0.14);
          this.playTone(520, 680, 0.1, 'sine', 0.1, 0.05);
          break;
        case 'tower_upgraded':
          this.playTone(440, 660, 0.12, 'triangle', 0.14);
          this.playTone(660, 880, 0.15, 'sine', 0.12, 0.07);
          break;
        case 'tower_sold':
          this.playTone(480, 290, 0.12, 'sine', 0.1);
          break;
        case 'tower_fired':
          if (nowMs - this.lastShotSound < 45) break;
          this.lastShotSound = nowMs;
          if (ev.towerType === 'pulse') {
            this.playTone(760, 290, 0.08, 'sawtooth', 0.06);
          } else if (ev.towerType === 'mortar') {
            this.playTone(170, 72, 0.16, 'triangle', 0.13);
          }
          break;
        case 'frost_pulse':
          this.playTone(980, 1320, 0.16, 'sine', 0.07);
          this.playTone(1480, 1180, 0.18, 'triangle', 0.05, 0.03);
          break;
        case 'mortar_impact':
          this.playTone(140, 48, 0.24, 'triangle', 0.18);
          this.playNoiseBurst(0.22, 620, 0.16);
          break;
        case 'enemy_killed':
          this.playTone(560, 840, 0.07, 'sine', 0.05);
          break;
        case 'nexus_hit':
          this.playTone(210, 96, 0.28, 'sawtooth', 0.16);
          break;
        case 'wave_started':
          this.playTone(392, 523, 0.14, 'triangle', 0.11);
          this.playTone(523, 659, 0.18, 'triangle', 0.1, 0.08);
          break;
        case 'wave_cleared':
          this.playTone(523, 659, 0.12, 'sine', 0.12);
          this.playTone(659, 784, 0.14, 'sine', 0.12, 0.08);
          this.playTone(784, 1046, 0.22, 'triangle', 0.12, 0.16);
          break;
        case 'victory':
          this.playTone(523, 659, 0.15, 'triangle', 0.14);
          this.playTone(659, 784, 0.15, 'triangle', 0.14, 0.1);
          this.playTone(784, 1046, 0.28, 'triangle', 0.15, 0.2);
          break;
        case 'gameover':
          this.playTone(330, 220, 0.22, 'sawtooth', 0.13);
          this.playTone(220, 130, 0.34, 'sawtooth', 0.13, 0.16);
          break;
        default:
          break;
      }
    }
  }
}
