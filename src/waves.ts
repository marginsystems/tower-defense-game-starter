import type { EnemyKind } from './config.ts';

export interface WaveGroup {
  kind: EnemyKind;
  count: number;
  interval: number;
  delay?: number;
  hpScale?: number;
}

export interface WaveSpec {
  wave: number;
  title: string;
  bonusGold: number;
  bonusScore: number;
  groups: readonly WaveGroup[];
}

export interface SpawnEntry {
  time: number;
  kind: EnemyKind;
  hpScale: number;
}

export const CAMPAIGN_WAVE_COUNT = 5;

export const HANDCRAFTED_WAVES: readonly WaveSpec[] = [
  {
    wave: 1,
    title: 'Vanguard Scouts',
    bonusGold: 40,
    bonusScore: 200,
    groups: [{ kind: 'scout', count: 8, interval: 1.05, delay: 0.45 }],
  },
  {
    wave: 2,
    title: 'Swarm Surge',
    bonusGold: 55,
    bonusScore: 280,
    groups: [
      { kind: 'swarm', count: 10, interval: 0.56, delay: 0.4 },
      { kind: 'scout', count: 5, interval: 0.95, delay: 4.2 },
    ],
  },
  {
    wave: 3,
    title: 'Iron March',
    bonusGold: 70,
    bonusScore: 360,
    groups: [
      { kind: 'bruiser', count: 4, interval: 2.0, delay: 0.45 },
      { kind: 'scout', count: 7, interval: 0.85, delay: 2.0 },
    ],
  },
  {
    wave: 4,
    title: 'Frost & Fury',
    bonusGold: 85,
    bonusScore: 460,
    groups: [
      { kind: 'swarm', count: 12, interval: 0.46, delay: 0.4 },
      { kind: 'bruiser', count: 5, interval: 1.65, delay: 1.6 },
      { kind: 'scout', count: 6, interval: 0.72, delay: 6.0 },
    ],
  },
  {
    wave: 5,
    title: 'Citadel Siege',
    bonusGold: 120,
    bonusScore: 600,
    groups: [
      { kind: 'scout', count: 8, interval: 0.65, delay: 0.4 },
      { kind: 'bruiser', count: 5, interval: 1.5, delay: 2.2 },
      { kind: 'swarm', count: 12, interval: 0.44, delay: 4.8 },
      { kind: 'boss', count: 1, interval: 1.0, delay: 8.5, hpScale: 1.0 },
    ],
  },
];

export function getWaveSpec(waveNumber: number): WaveSpec {
  const safeWave = Math.max(1, Math.floor(waveNumber));
  if (safeWave <= HANDCRAFTED_WAVES.length) {
    return HANDCRAFTED_WAVES[safeWave - 1];
  }

  const extra = safeWave - CAMPAIGN_WAVE_COUNT;
  const hpScale = Number((1 + extra * 0.24).toFixed(2));
  const groups: WaveGroup[] = [
    {
      kind: 'swarm',
      count: 10 + extra * 2,
      interval: Math.max(0.32, 0.46 - extra * 0.02),
      delay: 0.4,
      hpScale,
    },
    {
      kind: 'scout',
      count: 6 + extra,
      interval: Math.max(0.42, 0.68 - extra * 0.03),
      delay: 2.1,
      hpScale,
    },
    {
      kind: 'bruiser',
      count: 4 + Math.floor(extra * 1.4),
      interval: Math.max(1.0, 1.5 - extra * 0.06),
      delay: 3.4,
      hpScale,
    },
  ];

  if (safeWave % 2 === 1) {
    groups.push({
      kind: 'boss',
      count: 1 + Math.floor(extra / 4),
      interval: 3.2,
      delay: 7.2,
      hpScale: Number((1 + extra * 0.2).toFixed(2)),
    });
  }

  return {
    wave: safeWave,
    title: `Endless Assault ${safeWave}`,
    bonusGold: 90 + extra * 15,
    bonusScore: 500 + extra * 150,
    groups,
  };
}

export function buildSpawnQueue(spec: WaveSpec): SpawnEntry[] {
  const entries: SpawnEntry[] = [];
  for (const group of spec.groups) {
    const startDelay = group.delay ?? 0;
    const hpScale = group.hpScale ?? 1;
    for (let i = 0; i < group.count; i += 1) {
      entries.push({
        time: startDelay + i * group.interval,
        kind: group.kind,
        hpScale,
      });
    }
  }
  entries.sort((a, b) => a.time - b.time);
  return entries;
}
