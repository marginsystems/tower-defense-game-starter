import {
  DEFAULT_GAME_CONFIG,
  ENEMY_DEFS,
  GRID_COLS,
  GRID_ROWS,
  INITIAL_CURSOR,
  PATH_CELLS,
  STARTER_TOWER,
  TOWER_DEFS,
  isBuildableCell,
  isInsideGrid,
  type EnemyKind,
  type GameConfig,
  type GridCoord,
  type TowerLevelSpec,
  type TowerType,
} from './config.ts';
import {
  CAMPAIGN_WAVE_COUNT,
  buildSpawnQueue,
  getWaveSpec,
  type SpawnEntry,
} from './waves.ts';

export type SimMode = 'title' | 'playing' | 'paused' | 'victory' | 'gameover';

export interface TowerState {
  id: number;
  type: TowerType;
  col: number;
  row: number;
  level: 1 | 2 | 3;
  investedGold: number;
  cooldown: number;
  aimAngle: number;
  recoil: number;
  totalDamage: number;
}

export interface EnemyState {
  id: number;
  kind: EnemyKind;
  x: number;
  z: number;
  heading: number;
  hp: number;
  maxHp: number;
  baseSpeed: number;
  reward: number;
  score: number;
  livesDamage: number;
  radius: number;
  waypointIndex: number;
  distanceTraveled: number;
  slowFactor: number;
  slowTimer: number;
  hitFlash: number;
  alive: boolean;
}

export interface ProjectileState {
  id: number;
  kind: 'pulse' | 'mortar';
  sourceTowerId: number;
  x: number;
  z: number;
  y: number;
  startX: number;
  startZ: number;
  targetX: number;
  targetZ: number;
  targetEnemyId: number | null;
  damage: number;
  speed: number;
  splashRadius: number;
  elapsed: number;
  flightDuration: number;
  arcHeight: number;
  alive: boolean;
}

export type SimEvent =
  | { type: 'tower_placed'; towerId: number; towerType: TowerType; col: number; row: number }
  | {
      type: 'tower_upgraded';
      towerId: number;
      towerType: TowerType;
      level: 1 | 2 | 3;
      col: number;
      row: number;
    }
  | { type: 'tower_sold'; towerId: number; col: number; row: number; refund: number }
  | {
      type: 'tower_fired';
      towerId: number;
      towerType: TowerType;
      x: number;
      z: number;
      targetX: number;
      targetZ: number;
      level: 1 | 2 | 3;
    }
  | {
      type: 'frost_pulse';
      towerId: number;
      x: number;
      z: number;
      radius: number;
      targets: Array<{ x: number; z: number }>;
    }
  | { type: 'mortar_impact'; x: number; z: number; radius: number }
  | {
      type: 'enemy_killed';
      enemyId: number;
      kind: EnemyKind;
      x: number;
      z: number;
      reward: number;
      score: number;
    }
  | { type: 'nexus_hit'; livesRemaining: number; damage: number }
  | { type: 'wave_started'; wave: number; title: string }
  | { type: 'wave_cleared'; wave: number; bonusGold: number; bonusScore: number }
  | { type: 'victory'; score: number }
  | { type: 'gameover'; score: number }
  | { type: 'score_changed'; score: number };

export interface DebugSnapshot {
  readonly mode: SimMode;
  readonly wave: number;
  readonly waveTitle: string;
  readonly lives: number;
  readonly gold: number;
  readonly score: number;
  readonly speed: 1 | 2;
  readonly kills: number;
  readonly shotsFired: number;
  readonly towerCount: number;
  readonly enemyCount: number;
  readonly projectileCount: number;
  readonly cursor: Readonly<GridCoord>;
  readonly selectedTowerType: TowerType;
  readonly selectedTowerId: number | null;
  readonly endlessMode: boolean;
  readonly waveActive: boolean;
}

export interface SimOptions {
  preplaceStarter?: boolean;
}

const INTER_WAVE_DELAY = 4.2;
const EARLY_CALL_BONUS = 15;
const VICTORY_BONUS_SCORE = 500;

export class BastionSim {
  readonly config: GameConfig;
  private readonly preplaceStarter: boolean;

  mode: SimMode = 'title';
  gold = 0;
  lives = 0;
  score = 0;
  wave = 0;
  waveTitle = 'Ready';
  speed: 1 | 2 = 1;
  kills = 0;
  shotsFired = 0;
  endlessMode = false;
  waveActive = false;
  nextWaveTimer = 0;
  elapsedTime = 0;

  cursor: GridCoord = { ...INITIAL_CURSOR };
  selectedTowerType: TowerType = 'pulse';
  selectedTowerId: number | null = null;

  towers: TowerState[] = [];
  enemies: EnemyState[] = [];
  projectiles: ProjectileState[] = [];

  private nextId = 1;
  private waveElapsed = 0;
  private spawnQueue: SpawnEntry[] = [];
  private spawnIndex = 0;
  private events: SimEvent[] = [];

  constructor(configOverrides?: Partial<GameConfig>, options?: SimOptions) {
    this.config = { ...DEFAULT_GAME_CONFIG, ...configOverrides };
    this.preplaceStarter = options?.preplaceStarter ?? true;
    this.resetInternal('title');
  }

  private resetInternal(targetMode: SimMode): void {
    this.mode = targetMode;
    this.gold = this.config.startingGold;
    this.lives = this.config.startingLives;
    this.score = 0;
    this.wave = 0;
    this.waveTitle = 'Vanguard Scouts';
    this.speed = 1;
    this.kills = 0;
    this.shotsFired = 0;
    this.endlessMode = false;
    this.waveActive = false;
    this.nextWaveTimer = 0;
    this.elapsedTime = 0;
    this.cursor = { ...INITIAL_CURSOR };
    this.selectedTowerType = 'pulse';
    this.selectedTowerId = null;
    this.towers = [];
    this.enemies = [];
    this.projectiles = [];
    this.nextId = 1;
    this.waveElapsed = 0;
    this.spawnQueue = [];
    this.spawnIndex = 0;
    this.events = [];

    if (this.preplaceStarter) {
      const starter: TowerState = {
        id: this.nextId++,
        type: STARTER_TOWER.type,
        col: STARTER_TOWER.col,
        row: STARTER_TOWER.row,
        level: 1,
        investedGold: 0,
        cooldown: 0,
        aimAngle: -Math.PI * 0.25,
        recoil: 0,
        totalDamage: 0,
      };
      this.towers.push(starter);
    }
  }

  startGame(): void {
    if (this.mode === 'title') {
      this.mode = 'playing';
      this.startNextWave(false);
    } else if (this.mode === 'gameover') {
      this.restart();
    } else if (this.mode === 'victory') {
      this.continueEndless();
    } else if (this.mode === 'paused') {
      this.mode = 'playing';
    }
  }

  restart(): void {
    this.resetInternal('playing');
    this.startNextWave(false);
  }

  continueEndless(): void {
    if (this.mode !== 'victory') return;
    this.endlessMode = true;
    this.mode = 'playing';
    this.startNextWave(false);
  }

  togglePause(): void {
    if (this.mode === 'playing') {
      this.mode = 'paused';
    } else if (this.mode === 'paused') {
      this.mode = 'playing';
    }
  }

  setPaused(paused: boolean): void {
    if (paused && this.mode === 'playing') {
      this.mode = 'paused';
    } else if (!paused && this.mode === 'paused') {
      this.mode = 'playing';
    }
  }

  toggleSpeed(): 1 | 2 {
    this.speed = this.speed === 1 ? 2 : 1;
    return this.speed;
  }

  setSpeed(speed: 1 | 2): void {
    this.speed = speed;
  }

  selectTowerType(type: TowerType): void {
    this.selectedTowerType = type;
  }

  setCursor(col: number, row: number): void {
    if (!isInsideGrid(col, row)) return;
    this.cursor = { col, row };
  }

  moveCursor(dCol: number, dRow: number): GridCoord {
    const col = Math.max(0, Math.min(GRID_COLS - 1, this.cursor.col + dCol));
    const row = Math.max(0, Math.min(GRID_ROWS - 1, this.cursor.row + dRow));
    this.cursor = { col, row };
    const existing = this.getTowerAt(col, row);
    this.selectedTowerId = existing ? existing.id : null;
    return this.cursor;
  }

  getTowerAt(col: number, row: number): TowerState | undefined {
    return this.towers.find((tower) => tower.col === col && tower.row === row);
  }

  getTowerById(id: number | null): TowerState | undefined {
    if (id === null) return undefined;
    return this.towers.find((tower) => tower.id === id);
  }

  getTowerLevelSpec(tower: TowerState): TowerLevelSpec {
    return TOWER_DEFS[tower.type].levels[tower.level - 1];
  }

  canPlaceAt(col: number, row: number): boolean {
    if (!isBuildableCell(col, row)) return false;
    return !this.getTowerAt(col, row);
  }

  placeTower(
    col: number,
    row: number,
    type: TowerType = this.selectedTowerType,
  ): { ok: boolean; reason?: string; tower?: TowerState } {
    if (!this.canPlaceAt(col, row)) {
      return { ok: false, reason: 'Tile cannot hold a tower' };
    }
    const def = TOWER_DEFS[type];
    if (this.gold < def.cost) {
      return { ok: false, reason: 'Not enough gold' };
    }

    this.gold -= def.cost;
    const tower: TowerState = {
      id: this.nextId++,
      type,
      col,
      row,
      level: 1,
      investedGold: def.cost,
      cooldown: 0,
      aimAngle: 0,
      recoil: 0,
      totalDamage: 0,
    };
    this.towers.push(tower);
    this.selectedTowerId = tower.id;
    this.events.push({
      type: 'tower_placed',
      towerId: tower.id,
      towerType: type,
      col,
      row,
    });
    return { ok: true, tower };
  }

  upgradeTower(towerId: number): { ok: boolean; reason?: string; tower?: TowerState } {
    const tower = this.getTowerById(towerId);
    if (!tower) return { ok: false, reason: 'Tower not found' };
    if (tower.level >= 3) return { ok: false, reason: 'Already max level' };

    const currentSpec = this.getTowerLevelSpec(tower);
    if (this.gold < currentSpec.upgradeCost) {
      return { ok: false, reason: 'Not enough gold' };
    }

    this.gold -= currentSpec.upgradeCost;
    tower.investedGold += currentSpec.upgradeCost;
    tower.level = (tower.level + 1) as 2 | 3;

    this.events.push({
      type: 'tower_upgraded',
      towerId: tower.id,
      towerType: tower.type,
      level: tower.level,
      col: tower.col,
      row: tower.row,
    });
    return { ok: true, tower };
  }

  getSellValue(tower: TowerState): number {
    return Math.round(tower.investedGold * 0.7);
  }

  sellTower(towerId: number): { ok: boolean; refund: number } {
    const idx = this.towers.findIndex((tower) => tower.id === towerId);
    if (idx === -1) return { ok: false, refund: 0 };

    const [tower] = this.towers.splice(idx, 1);
    const refund = this.getSellValue(tower);
    this.gold += refund;
    if (this.selectedTowerId === tower.id) {
      this.selectedTowerId = null;
    }

    this.events.push({
      type: 'tower_sold',
      towerId: tower.id,
      col: tower.col,
      row: tower.row,
      refund,
    });
    return { ok: true, refund };
  }

  handlePadClick(col: number, row: number): void {
    if (this.mode !== 'playing') return;
    if (!isInsideGrid(col, row)) return;
    this.cursor = { col, row };

    const existing = this.getTowerAt(col, row);
    if (existing) {
      this.selectedTowerId = existing.id;
      return;
    }

    if (this.canPlaceAt(col, row)) {
      const placed = this.placeTower(col, row, this.selectedTowerType);
      if (!placed.ok) {
        this.selectedTowerId = null;
      }
      return;
    }

    this.selectedTowerId = null;
  }

  handleCursorAction(): boolean {
    if (this.mode !== 'playing') return false;
    const { col, row } = this.cursor;
    const existing = this.getTowerAt(col, row);
    if (existing) {
      this.selectedTowerId = existing.id;
      return this.upgradeTower(existing.id).ok;
    }
    if (this.canPlaceAt(col, row)) {
      return this.placeTower(col, row, this.selectedTowerType).ok;
    }
    if (!this.waveActive) {
      return this.startNextWave(true);
    }
    return false;
  }

  startNextWave(earlyCall = false): boolean {
    if (this.mode !== 'playing' || this.waveActive) return false;
    if (earlyCall && this.wave > 0 && this.nextWaveTimer > 0.25) {
      this.gold += EARLY_CALL_BONUS;
    }

    this.wave += 1;
    const spec = getWaveSpec(this.wave);
    this.waveTitle = spec.title;
    this.spawnQueue = buildSpawnQueue(spec);
    this.spawnIndex = 0;
    this.waveElapsed = 0;
    this.waveActive = true;
    this.nextWaveTimer = 0;

    this.events.push({
      type: 'wave_started',
      wave: this.wave,
      title: spec.title,
    });
    return true;
  }

  spawnEnemy(kind: EnemyKind, hpScale = 1): EnemyState {
    const def = ENEMY_DEFS[kind];
    const start = PATH_CELLS[0];
    const next = PATH_CELLS[1] ?? start;
    const maxHp = Math.round(def.hp * hpScale);
    const enemy: EnemyState = {
      id: this.nextId++,
      kind,
      x: start.col,
      z: start.row,
      heading: Math.atan2(next.col - start.col, next.row - start.row),
      hp: maxHp,
      maxHp,
      baseSpeed: def.speed,
      reward: def.reward,
      score: def.score,
      livesDamage: def.livesDamage,
      radius: def.radius,
      waypointIndex: 1,
      distanceTraveled: 0,
      slowFactor: 1,
      slowTimer: 0,
      hitFlash: 0,
      alive: true,
    };
    this.enemies.push(enemy);
    return enemy;
  }

  step(rawDt: number): SimEvent[] {
    const clampedDt = Math.max(0, Math.min(rawDt, 0.1));
    if (this.mode !== 'playing') {
      return this.drainEvents();
    }

    const dt = clampedDt * this.speed;
    this.elapsedTime += dt;

    if (this.waveActive) {
      this.waveElapsed += dt;
      while (
        this.spawnIndex < this.spawnQueue.length &&
        this.spawnQueue[this.spawnIndex].time <= this.waveElapsed
      ) {
        const entry = this.spawnQueue[this.spawnIndex++];
        this.spawnEnemy(entry.kind, entry.hpScale);
      }
    } else if (this.nextWaveTimer > 0) {
      this.nextWaveTimer -= dt;
      if (this.nextWaveTimer <= 0) {
        this.startNextWave(false);
      }
    }

    this.updateEnemies(dt);
    if (this.mode !== 'playing') {
      this.cleanupDeadEntities();
      return this.drainEvents();
    }

    this.updateTowers(dt);
    this.updateProjectiles(dt);
    this.cleanupDeadEntities();
    this.checkWaveCompletion();

    return this.drainEvents();
  }

  private updateEnemies(dt: number): void {
    for (const enemy of this.enemies) {
      if (!enemy.alive) continue;

      if (enemy.slowTimer > 0) {
        enemy.slowTimer = Math.max(0, enemy.slowTimer - dt);
        if (enemy.slowTimer === 0) {
          enemy.slowFactor = 1;
        }
      }
      if (enemy.hitFlash > 0) {
        enemy.hitFlash = Math.max(0, enemy.hitFlash - dt * 4);
      }

      const speed = enemy.baseSpeed * this.config.enemySpeed * enemy.slowFactor;
      let remainingMove = speed * dt;

      while (remainingMove > 0 && enemy.waypointIndex < PATH_CELLS.length) {
        const wp = PATH_CELLS[enemy.waypointIndex];
        const dx = wp.col - enemy.x;
        const dz = wp.row - enemy.z;
        const dist = Math.hypot(dx, dz);

        if (dist <= 1e-6) {
          enemy.waypointIndex += 1;
          continue;
        }

        enemy.heading = Math.atan2(dx, dz);

        if (remainingMove >= dist) {
          enemy.x = wp.col;
          enemy.z = wp.row;
          enemy.distanceTraveled += dist;
          remainingMove -= dist;
          enemy.waypointIndex += 1;
        } else {
          const ratio = remainingMove / dist;
          enemy.x += dx * ratio;
          enemy.z += dz * ratio;
          enemy.distanceTraveled += remainingMove;
          remainingMove = 0;
        }
      }

      if (enemy.waypointIndex >= PATH_CELLS.length && enemy.alive) {
        enemy.alive = false;
        this.lives = Math.max(0, this.lives - enemy.livesDamage);
        this.events.push({
          type: 'nexus_hit',
          livesRemaining: this.lives,
          damage: enemy.livesDamage,
        });
        if (this.lives <= 0) {
          this.mode = 'gameover';
          this.waveActive = false;
          this.events.push({ type: 'gameover', score: this.score });
          return;
        }
      }
    }
  }

  private updateTowers(dt: number): void {
    for (const tower of this.towers) {
      if (tower.cooldown > 0) {
        tower.cooldown = Math.max(0, tower.cooldown - dt);
      }
      if (tower.recoil > 0) {
        tower.recoil = Math.max(0, tower.recoil - dt * 5.2);
      }
      if (tower.cooldown > 0) continue;

      const spec = this.getTowerLevelSpec(tower);
      const inRange = this.enemies.filter((enemy) => {
        if (!enemy.alive) return false;
        return Math.hypot(enemy.x - tower.col, enemy.z - tower.row) <= spec.range;
      });
      if (inRange.length === 0) continue;

      inRange.sort((a, b) => b.distanceTraveled - a.distanceTraveled);

      if (tower.type === 'pulse') {
        const target = inRange[0];
        tower.aimAngle = Math.atan2(target.x - tower.col, target.z - tower.row);
        tower.cooldown = 1 / spec.fireRate;
        tower.recoil = 1;
        this.shotsFired += 1;

        this.projectiles.push({
          id: this.nextId++,
          kind: 'pulse',
          sourceTowerId: tower.id,
          x: tower.col,
          z: tower.row,
          y: 0.72,
          startX: tower.col,
          startZ: tower.row,
          targetX: target.x,
          targetZ: target.z,
          targetEnemyId: target.id,
          damage: spec.damage,
          speed: spec.projectileSpeed ?? 15.5,
          splashRadius: 0,
          elapsed: 0,
          flightDuration: 0,
          arcHeight: 0,
          alive: true,
        });

        this.events.push({
          type: 'tower_fired',
          towerId: tower.id,
          towerType: tower.type,
          x: tower.col,
          z: tower.row,
          targetX: target.x,
          targetZ: target.z,
          level: tower.level,
        });
      } else if (tower.type === 'frost') {
        const prioritized = [...inRange].sort((a, b) => {
          const aSlowed = a.slowTimer > 0.4 ? 1 : 0;
          const bSlowed = b.slowTimer > 0.4 ? 1 : 0;
          if (aSlowed !== bSlowed) return aSlowed - bSlowed;
          return b.distanceTraveled - a.distanceTraveled;
        });

        const targets = prioritized.slice(0, spec.maxTargets ?? 2);
        const primary = targets[0];
        tower.aimAngle = Math.atan2(primary.x - tower.col, primary.z - tower.row);
        tower.cooldown = 1 / spec.fireRate;
        tower.recoil = 1;
        this.shotsFired += 1;

        const slowFactor = spec.slowFactor ?? 0.5;
        const slowDuration = spec.slowDuration ?? 2.4;

        for (const target of targets) {
          target.slowFactor = Math.min(target.slowFactor, slowFactor);
          target.slowTimer = Math.max(target.slowTimer, slowDuration);
          this.applyDamage(target, spec.damage, tower);
        }

        this.events.push({
          type: 'frost_pulse',
          towerId: tower.id,
          x: tower.col,
          z: tower.row,
          radius: spec.range,
          targets: targets.map((t) => ({ x: t.x, z: t.z })),
        });
      } else if (tower.type === 'mortar') {
        const splashRadius = spec.splashRadius ?? 1.35;
        let bestTarget = inRange[0];
        let bestClusterScore = -1;
        for (const candidate of inRange) {
          let clusterCount = 0;
          for (const other of inRange) {
            if (Math.hypot(other.x - candidate.x, other.z - candidate.z) <= splashRadius) {
              clusterCount += 1;
            }
          }
          const scoreVal = clusterCount * 100 + candidate.distanceTraveled;
          if (scoreVal > bestClusterScore) {
            bestClusterScore = scoreVal;
            bestTarget = candidate;
          }
        }

        const dist = Math.hypot(bestTarget.x - tower.col, bestTarget.z - tower.row);
        const projSpeed = spec.projectileSpeed ?? 7.4;
        const flightDuration = Math.max(0.38, Math.min(0.88, dist / projSpeed));
        const leadDist =
          bestTarget.baseSpeed * this.config.enemySpeed * bestTarget.slowFactor * flightDuration * 0.45;
        const aimX = Math.max(
          0,
          Math.min(GRID_COLS - 1, bestTarget.x + Math.sin(bestTarget.heading) * leadDist),
        );
        const aimZ = Math.max(
          0,
          Math.min(GRID_ROWS - 1, bestTarget.z + Math.cos(bestTarget.heading) * leadDist),
        );

        tower.aimAngle = Math.atan2(aimX - tower.col, aimZ - tower.row);
        tower.cooldown = 1 / spec.fireRate;
        tower.recoil = 1;
        this.shotsFired += 1;

        this.projectiles.push({
          id: this.nextId++,
          kind: 'mortar',
          sourceTowerId: tower.id,
          x: tower.col,
          z: tower.row,
          y: 0.9,
          startX: tower.col,
          startZ: tower.row,
          targetX: aimX,
          targetZ: aimZ,
          targetEnemyId: null,
          damage: spec.damage,
          speed: projSpeed,
          splashRadius,
          elapsed: 0,
          flightDuration,
          arcHeight: 1.55 + dist * 0.28,
          alive: true,
        });

        this.events.push({
          type: 'tower_fired',
          towerId: tower.id,
          towerType: tower.type,
          x: tower.col,
          z: tower.row,
          targetX: aimX,
          targetZ: aimZ,
          level: tower.level,
        });
      }
    }
  }

  private updateProjectiles(dt: number): void {
    for (const proj of this.projectiles) {
      if (!proj.alive) continue;
      const sourceTower = this.getTowerById(proj.sourceTowerId);

      if (proj.kind === 'pulse') {
        const target =
          proj.targetEnemyId !== null
            ? this.enemies.find((e) => e.id === proj.targetEnemyId && e.alive)
            : undefined;
        if (target) {
          proj.targetX = target.x;
          proj.targetZ = target.z;
        }

        const dx = proj.targetX - proj.x;
        const dz = proj.targetZ - proj.z;
        const dist = Math.hypot(dx, dz);
        const stepDist = proj.speed * dt;

        if (dist <= stepDist + 0.14) {
          proj.x = proj.targetX;
          proj.z = proj.targetZ;
          proj.alive = false;
          if (target && target.alive) {
            this.applyDamage(target, proj.damage, sourceTower);
          }
        } else {
          const ratio = stepDist / dist;
          proj.x += dx * ratio;
          proj.z += dz * ratio;
        }
      } else {
        proj.elapsed += dt;
        const t = Math.min(1, proj.elapsed / Math.max(0.01, proj.flightDuration));
        proj.x = proj.startX + (proj.targetX - proj.startX) * t;
        proj.z = proj.startZ + (proj.targetZ - proj.startZ) * t;
        proj.y = 0.85 * (1 - t) + 0.2 * t + 4 * proj.arcHeight * t * (1 - t);

        if (t >= 1) {
          proj.alive = false;
          for (const enemy of this.enemies) {
            if (!enemy.alive) continue;
            const d = Math.hypot(enemy.x - proj.targetX, enemy.z - proj.targetZ);
            if (d <= proj.splashRadius + enemy.radius * 0.4) {
              this.applyDamage(enemy, proj.damage, sourceTower);
            }
          }
          this.events.push({
            type: 'mortar_impact',
            x: proj.targetX,
            z: proj.targetZ,
            radius: proj.splashRadius,
          });
        }
      }
    }
  }

  private applyDamage(enemy: EnemyState, damage: number, sourceTower?: TowerState): void {
    if (!enemy.alive) return;
    if (sourceTower) {
      sourceTower.totalDamage += Math.min(damage, enemy.hp);
    }
    enemy.hp -= damage;
    enemy.hitFlash = 1;

    if (enemy.hp <= 0) {
      enemy.alive = false;
      this.gold += enemy.reward;
      this.score += enemy.score;
      this.kills += 1;
      this.events.push({
        type: 'enemy_killed',
        enemyId: enemy.id,
        kind: enemy.kind,
        x: enemy.x,
        z: enemy.z,
        reward: enemy.reward,
        score: enemy.score,
      });
      this.events.push({ type: 'score_changed', score: this.score });
    }
  }

  private cleanupDeadEntities(): void {
    if (this.enemies.some((e) => !e.alive)) {
      this.enemies = this.enemies.filter((e) => e.alive);
    }
    if (this.projectiles.some((p) => !p.alive)) {
      this.projectiles = this.projectiles.filter((p) => p.alive);
    }
  }

  private checkWaveCompletion(): void {
    if (!this.waveActive) return;
    if (this.spawnIndex < this.spawnQueue.length) return;
    if (this.enemies.length > 0) return;

    this.waveActive = false;
    const spec = getWaveSpec(this.wave);
    this.gold += spec.bonusGold;
    this.score += spec.bonusScore;

    this.events.push({
      type: 'wave_cleared',
      wave: this.wave,
      bonusGold: spec.bonusGold,
      bonusScore: spec.bonusScore,
    });

    if (this.wave === CAMPAIGN_WAVE_COUNT && !this.endlessMode) {
      this.score += VICTORY_BONUS_SCORE;
      this.mode = 'victory';
      this.events.push({ type: 'score_changed', score: this.score });
      this.events.push({ type: 'victory', score: this.score });
      return;
    }

    this.events.push({ type: 'score_changed', score: this.score });
    this.nextWaveTimer = INTER_WAVE_DELAY;
  }

  drainEvents(): SimEvent[] {
    if (this.events.length === 0) return [];
    const copy = this.events;
    this.events = [];
    return copy;
  }

  getDebugSnapshot(): DebugSnapshot {
    return Object.freeze({
      mode: this.mode,
      wave: this.wave,
      waveTitle: this.waveTitle,
      lives: this.lives,
      gold: this.gold,
      score: this.score,
      speed: this.speed,
      kills: this.kills,
      shotsFired: this.shotsFired,
      towerCount: this.towers.length,
      enemyCount: this.enemies.length,
      projectileCount: this.projectiles.length,
      cursor: Object.freeze({ col: this.cursor.col, row: this.cursor.row }),
      selectedTowerType: this.selectedTowerType,
      selectedTowerId: this.selectedTowerId,
      endlessMode: this.endlessMode,
      waveActive: this.waveActive,
    });
  }
}
