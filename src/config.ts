import rawGameConfig from '../game.json' with { type: 'json' };

export interface GameConfig {
  name: string;
  tagline: string;
  accentColor: string;
  startingGold: number;
  startingLives: number;
  enemySpeed: number;
}

export interface GridCoord {
  col: number;
  row: number;
}

export type PropKind = 'pine' | 'boulder' | 'ruin';

export interface PropSpec extends GridCoord {
  kind: PropKind;
}

export type TowerType = 'pulse' | 'frost' | 'mortar';
export type EnemyKind = 'scout' | 'swarm' | 'bruiser' | 'boss';

export interface TowerLevelSpec {
  damage: number;
  range: number;
  fireRate: number;
  upgradeCost: number;
  projectileSpeed?: number;
  splashRadius?: number;
  slowFactor?: number;
  slowDuration?: number;
  maxTargets?: number;
}

export interface TowerDefinition {
  type: TowerType;
  name: string;
  shortName: string;
  hotkey: '1' | '2' | '3';
  description: string;
  color: string;
  accentHex: number;
  cost: number;
  levels: readonly [TowerLevelSpec, TowerLevelSpec, TowerLevelSpec];
}

export interface EnemyDefinition {
  kind: EnemyKind;
  name: string;
  hp: number;
  speed: number;
  reward: number;
  score: number;
  livesDamage: number;
  radius: number;
  color: number;
}

export const GRID_COLS = 12;
export const GRID_ROWS = 8;
export const CELL_SIZE = 1.25;

export const DEFAULT_GAME_CONFIG: GameConfig = {
  name: typeof rawGameConfig.name === 'string' ? rawGameConfig.name : 'Bastion Grid',
  tagline:
    typeof rawGameConfig.tagline === 'string'
      ? rawGameConfig.tagline
      : 'Tactical 3D tabletop tower defense',
  accentColor:
    typeof rawGameConfig.accentColor === 'string' ? rawGameConfig.accentColor : '#22d3ee',
  startingGold:
    typeof rawGameConfig.startingGold === 'number' ? rawGameConfig.startingGold : 140,
  startingLives:
    typeof rawGameConfig.startingLives === 'number' ? rawGameConfig.startingLives : 12,
  enemySpeed: typeof rawGameConfig.enemySpeed === 'number' ? rawGameConfig.enemySpeed : 1.0,
};

export const PATH_CELLS: readonly GridCoord[] = [
  { col: 0, row: 1 },
  { col: 1, row: 1 },
  { col: 2, row: 1 },
  { col: 3, row: 1 },
  { col: 3, row: 2 },
  { col: 3, row: 3 },
  { col: 3, row: 4 },
  { col: 3, row: 5 },
  { col: 4, row: 5 },
  { col: 5, row: 5 },
  { col: 6, row: 5 },
  { col: 6, row: 4 },
  { col: 6, row: 3 },
  { col: 6, row: 2 },
  { col: 7, row: 2 },
  { col: 8, row: 2 },
  { col: 9, row: 2 },
  { col: 9, row: 3 },
  { col: 9, row: 4 },
  { col: 9, row: 5 },
  { col: 9, row: 6 },
  { col: 10, row: 6 },
  { col: 11, row: 6 },
];

export const PROP_CELLS: readonly PropSpec[] = [
  { col: 0, row: 6, kind: 'pine' },
  { col: 0, row: 7, kind: 'boulder' },
  { col: 1, row: 7, kind: 'pine' },
  { col: 0, row: 3, kind: 'boulder' },
  { col: 5, row: 7, kind: 'ruin' },
  { col: 6, row: 0, kind: 'boulder' },
  { col: 10, row: 0, kind: 'pine' },
  { col: 11, row: 0, kind: 'ruin' },
  { col: 11, row: 1, kind: 'boulder' },
  { col: 11, row: 4, kind: 'pine' },
];

export const STARTER_TOWER: Readonly<{ col: number; row: number; type: TowerType }> = {
  col: 2,
  row: 2,
  type: 'pulse',
};

export const INITIAL_CURSOR: Readonly<GridCoord> = { col: 4, row: 2 };

export const TOWER_ORDER: readonly TowerType[] = ['pulse', 'frost', 'mortar'];

export const TOWER_DEFS: Record<TowerType, TowerDefinition> = {
  pulse: {
    type: 'pulse',
    name: 'Pulse Turret',
    shortName: 'Pulse',
    hotkey: '1',
    description: 'Rapid cobalt rail bolts',
    color: '#38bdf8',
    accentHex: 0x38bdf8,
    cost: 50,
    levels: [
      { damage: 24, range: 3.15, fireRate: 2.35, projectileSpeed: 15.5, upgradeCost: 45 },
      { damage: 38, range: 3.55, fireRate: 2.85, projectileSpeed: 17.0, upgradeCost: 75 },
      { damage: 58, range: 3.95, fireRate: 3.35, projectileSpeed: 18.5, upgradeCost: 0 },
    ],
  },
  frost: {
    type: 'frost',
    name: 'Frost Spire',
    shortName: 'Frost',
    hotkey: '2',
    description: 'Chills and slows foes in radius',
    color: '#2dd4bf',
    accentHex: 0x2dd4bf,
    cost: 70,
    levels: [
      {
        damage: 12,
        range: 2.85,
        fireRate: 1.25,
        slowFactor: 0.52,
        slowDuration: 2.4,
        maxTargets: 2,
        upgradeCost: 60,
      },
      {
        damage: 19,
        range: 3.25,
        fireRate: 1.45,
        slowFactor: 0.44,
        slowDuration: 2.8,
        maxTargets: 3,
        upgradeCost: 95,
      },
      {
        damage: 29,
        range: 3.65,
        fireRate: 1.65,
        slowFactor: 0.36,
        slowDuration: 3.2,
        maxTargets: 4,
        upgradeCost: 0,
      },
    ],
  },
  mortar: {
    type: 'mortar',
    name: 'Mortar Cannon',
    shortName: 'Mortar',
    hotkey: '3',
    description: 'Heavy splash shells with AoE blast',
    color: '#f59e0b',
    accentHex: 0xf59e0b,
    cost: 95,
    levels: [
      {
        damage: 54,
        range: 3.95,
        fireRate: 0.58,
        projectileSpeed: 7.4,
        splashRadius: 1.35,
        upgradeCost: 80,
      },
      {
        damage: 88,
        range: 4.35,
        fireRate: 0.68,
        projectileSpeed: 8.1,
        splashRadius: 1.6,
        upgradeCost: 120,
      },
      {
        damage: 138,
        range: 4.8,
        fireRate: 0.8,
        projectileSpeed: 8.8,
        splashRadius: 1.85,
        upgradeCost: 0,
      },
    ],
  },
};

export const ENEMY_DEFS: Record<EnemyKind, EnemyDefinition> = {
  scout: {
    kind: 'scout',
    name: 'Scout Dart',
    hp: 46,
    speed: 1.85,
    reward: 14,
    score: 25,
    livesDamage: 1,
    radius: 0.28,
    color: 0xfb7185,
  },
  swarm: {
    kind: 'swarm',
    name: 'Swarm Cluster',
    hp: 30,
    speed: 2.2,
    reward: 10,
    score: 20,
    livesDamage: 1,
    radius: 0.24,
    color: 0xc084fc,
  },
  bruiser: {
    kind: 'bruiser',
    name: 'Armored Bruiser',
    hp: 160,
    speed: 1.05,
    reward: 28,
    score: 60,
    livesDamage: 2,
    radius: 0.36,
    color: 0xef4444,
  },
  boss: {
    kind: 'boss',
    name: 'Citadel Dreadnought',
    hp: 520,
    speed: 0.82,
    reward: 95,
    score: 260,
    livesDamage: 4,
    radius: 0.46,
    color: 0xf97316,
  },
};

export function cellKey(col: number, row: number): string {
  return `${col},${row}`;
}

export const PATH_CELL_SET: ReadonlySet<string> = new Set(
  PATH_CELLS.map((cell) => cellKey(cell.col, cell.row)),
);

export const PROP_CELL_MAP: ReadonlyMap<string, PropKind> = new Map(
  PROP_CELLS.map((prop) => [cellKey(prop.col, prop.row), prop.kind]),
);

export function isInsideGrid(col: number, row: number): boolean {
  return col >= 0 && col < GRID_COLS && row >= 0 && row < GRID_ROWS;
}

export function isBuildableCell(col: number, row: number): boolean {
  if (!isInsideGrid(col, row)) return false;
  const key = cellKey(col, row);
  return !PATH_CELL_SET.has(key) && !PROP_CELL_MAP.has(key);
}

export function gridToWorld(col: number, row: number): { x: number; z: number } {
  return {
    x: (col - (GRID_COLS - 1) / 2) * CELL_SIZE,
    z: (row - (GRID_ROWS - 1) / 2) * CELL_SIZE,
  };
}

export function worldToGrid(x: number, z: number): GridCoord | null {
  const col = Math.round(x / CELL_SIZE + (GRID_COLS - 1) / 2);
  const row = Math.round(z / CELL_SIZE + (GRID_ROWS - 1) / 2);
  if (!isInsideGrid(col, row)) return null;
  return { col, row };
}
