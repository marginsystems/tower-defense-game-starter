import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PATH_CELLS,
  PROP_CELLS,
  TOWER_DEFS,
  isBuildableCell,
} from '../src/config.ts';
import { BastionSim } from '../src/sim.ts';
import { CAMPAIGN_WAVE_COUNT, buildSpawnQueue, getWaveSpec } from '../src/waves.ts';

describe('BastionSim map and pathing', () => {
  it('defines a continuous orthogonal path from spawn gate to nexus', () => {
    assert.ok(PATH_CELLS.length >= 16);
    for (let i = 1; i < PATH_CELLS.length; i += 1) {
      const prev = PATH_CELLS[i - 1];
      const curr = PATH_CELLS[i];
      const manhattan = Math.abs(curr.col - prev.col) + Math.abs(curr.row - prev.row);
      assert.equal(manhattan, 1, `path gap between index ${i - 1} and ${i}`);
      assert.equal(isBuildableCell(curr.col, curr.row), false);
    }
    for (const prop of PROP_CELLS) {
      assert.equal(isBuildableCell(prop.col, prop.row), false);
    }
  });

  it('moves enemies cleanly along waypoints to the nexus', () => {
    const sim = new BastionSim({ startingLives: 10 }, { preplaceStarter: false });
    sim.mode = 'playing';
    const enemy = sim.spawnEnemy('scout');

    assert.equal(enemy.x, PATH_CELLS[0].col);
    assert.equal(enemy.z, PATH_CELLS[0].row);

    let reached = false;
    for (let i = 0; i < 400; i += 1) {
      const events = sim.step(0.05);
      if (events.some((ev) => ev.type === 'nexus_hit')) {
        reached = true;
        break;
      }
    }

    assert.equal(reached, true, 'expected enemy to reach nexus');
    assert.equal(sim.lives, 9);
    assert.equal(sim.enemies.length, 0);
  });
});

describe('BastionSim towers, gold, upgrades, and selling', () => {
  it('places towers on buildable pads, deducts gold, and rejects invalid cells', () => {
    const sim = new BastionSim({ startingGold: 140 }, { preplaceStarter: false });
    sim.mode = 'playing';

    const onPath = sim.placeTower(PATH_CELLS[1].col, PATH_CELLS[1].row, 'pulse');
    assert.equal(onPath.ok, false);
    assert.equal(sim.gold, 140);

    const onProp = sim.placeTower(PROP_CELLS[0].col, PROP_CELLS[0].row, 'pulse');
    assert.equal(onProp.ok, false);

    const valid = sim.placeTower(4, 2, 'pulse');
    assert.equal(valid.ok, true);
    assert.equal(sim.gold, 140 - TOWER_DEFS.pulse.cost);
    assert.equal(sim.towers.length, 1);

    const duplicate = sim.placeTower(4, 2, 'frost');
    assert.equal(duplicate.ok, false);

    // Try buying mortar with insufficient gold (90g remaining, mortar costs 95g)
    const tooExpensive = sim.placeTower(5, 2, 'mortar');
    assert.equal(tooExpensive.ok, false);
    assert.equal(sim.gold, 90);
  });

  it('upgrades towers from Lv1 to Lv3 and refunds 70% on sell', () => {
    const sim = new BastionSim({ startingGold: 300 }, { preplaceStarter: false });
    sim.mode = 'playing';

    const placed = sim.placeTower(4, 2, 'pulse');
    assert.ok(placed.ok && placed.tower);
    const id = placed.tower.id;

    const up2 = sim.upgradeTower(id);
    assert.equal(up2.ok, true);
    assert.equal(placed.tower.level, 2);

    const up3 = sim.upgradeTower(id);
    assert.equal(up3.ok, true);
    assert.equal(placed.tower.level, 3);

    const up4 = sim.upgradeTower(id);
    assert.equal(up4.ok, false);

    const expectedInvested =
      TOWER_DEFS.pulse.cost +
      TOWER_DEFS.pulse.levels[0].upgradeCost +
      TOWER_DEFS.pulse.levels[1].upgradeCost;
    assert.equal(placed.tower.investedGold, expectedInvested);

    const goldBeforeSell = sim.gold;
    const sold = sim.sellTower(id);
    assert.equal(sold.ok, true);
    assert.equal(sold.refund, Math.round(expectedInvested * 0.7));
    assert.equal(sim.gold, goldBeforeSell + sold.refund);
    assert.equal(sim.canPlaceAt(4, 2), true);
  });
});

describe('BastionSim combat: targeting, frost slow, and mortar splash', () => {
  it('pulse turret targets furthest enemy, fires bolts, and earns gold/score on kill', () => {
    const sim = new BastionSim({ startingGold: 200 }, { preplaceStarter: false });
    sim.mode = 'playing';
    const placed = sim.placeTower(2, 2, 'pulse');
    assert.equal(placed.ok, true);

    const lead = sim.spawnEnemy('scout');
    lead.x = 2.6;
    lead.z = 1;
    lead.waypointIndex = 3;
    lead.distanceTraveled = 2.6;

    const trailing = sim.spawnEnemy('scout');
    trailing.x = 0.8;
    trailing.z = 1;
    trailing.waypointIndex = 1;
    trailing.distanceTraveled = 0.8;

    const goldBefore = sim.gold;
    for (let i = 0; i < 40; i += 1) {
      sim.step(0.05);
      if (!lead.alive) break;
    }

    assert.equal(lead.alive, false, 'lead scout should be eliminated first');
    assert.equal(trailing.alive, true, 'trailing scout should still be alive when lead dies');
    assert.ok(sim.shotsFired >= 2);
    assert.equal(sim.kills, 1);
    assert.ok(sim.gold > goldBefore);
    assert.ok(sim.score > 0);
  });

  it('frost spire slows enemies in range and reduces distance traveled', () => {
    const simSlow = new BastionSim({ startingGold: 200 }, { preplaceStarter: false });
    simSlow.mode = 'playing';
    simSlow.placeTower(2, 2, 'frost');
    const slowed = simSlow.spawnEnemy('bruiser');

    const simControl = new BastionSim({ startingGold: 200 }, { preplaceStarter: false });
    simControl.mode = 'playing';
    const normal = simControl.spawnEnemy('bruiser');

    let frostPulseCount = 0;
    for (let i = 0; i < 40; i += 1) {
      const events = simSlow.step(0.05);
      frostPulseCount += events.filter((ev) => ev.type === 'frost_pulse').length;
      simControl.step(0.05);
    }

    assert.ok(frostPulseCount > 0, 'frost spire should emit frost pulses');
    assert.ok(slowed.slowTimer > 0, 'enemy should remain slowed');
    assert.ok(slowed.slowFactor < 0.7, 'slow factor should significantly reduce speed');
    assert.ok(
      slowed.distanceTraveled < normal.distanceTraveled * 0.75,
      `expected slowed distance (${slowed.distanceTraveled}) < 75% of normal (${normal.distanceTraveled})`,
    );
  });

  it('mortar cannon splashes AoE damage to clustered enemies', () => {
    const sim = new BastionSim({ startingGold: 200 }, { preplaceStarter: false });
    sim.mode = 'playing';
    sim.placeTower(4, 3, 'mortar');

    const e1 = sim.spawnEnemy('bruiser');
    const e2 = sim.spawnEnemy('bruiser');
    const e3 = sim.spawnEnemy('bruiser');
    // Cluster all three on the central straightaway near (3, 3)
    for (const [idx, e] of [e1, e2, e3].entries()) {
      e.x = 3;
      e.z = 2.6 + idx * 0.25;
      e.waypointIndex = 7;
      e.distanceTraveled = 5 + idx * 0.25;
    }

    let impacted = false;
    for (let i = 0; i < 45; i += 1) {
      const events = sim.step(0.05);
      if (events.some((ev) => ev.type === 'mortar_impact')) {
        impacted = true;
        break;
      }
    }

    assert.equal(impacted, true, 'mortar shell should land and explode');
    assert.ok(e1.hp < e1.maxHp, 'first bruiser should take splash damage');
    assert.ok(e2.hp < e2.maxHp, 'second bruiser should take splash damage');
    assert.ok(e3.hp < e3.maxHp, 'third bruiser should take splash damage');
  });
});

describe('BastionSim wave victory, endless scaling, defeat, and cursor controls', () => {
  it('clears wave 5 for victory and supports endless wave 6+', () => {
    const sim = new BastionSim({ startingGold: 2000 }, { preplaceStarter: true });
    sim.startGame();
    assert.equal(sim.mode, 'playing');
    assert.equal(sim.wave, 1);

    // Build a fortified bastion of upgraded towers to clear all 5 waves deterministically
    const layout: Array<[number, number, 'pulse' | 'frost' | 'mortar']> = [
      [4, 2, 'frost'],
      [5, 2, 'mortar'],
      [4, 4, 'pulse'],
      [5, 4, 'mortar'],
      [7, 3, 'frost'],
      [8, 3, 'pulse'],
      [8, 4, 'pulse'],
    ];
    for (const [col, row, type] of layout) {
      const res = sim.placeTower(col, row, type);
      assert.equal(res.ok, true);
      if (res.tower) {
        sim.upgradeTower(res.tower.id);
        sim.upgradeTower(res.tower.id);
      }
    }
    sim.setSpeed(2);

    let safety = 0;
    while (sim.mode === 'playing' && safety < 4000) {
      sim.step(0.05);
      if (!sim.waveActive && sim.mode === 'playing') {
        sim.startNextWave(false);
      }
      safety += 1;
    }

    assert.equal(sim.mode, 'victory', 'fortified bastion should defeat wave 5');
    assert.equal(sim.wave, CAMPAIGN_WAVE_COUNT);
    assert.ok(sim.score >= 1500);

    sim.continueEndless();
    assert.equal(sim.mode, 'playing');
    assert.equal(sim.endlessMode, true);
    assert.equal(sim.wave, CAMPAIGN_WAVE_COUNT + 1);
    assert.ok(buildSpawnQueue(getWaveSpec(6)).length > 0);
  });

  it('transitions to gameover when lives reach zero', () => {
    const sim = new BastionSim({ startingLives: 2, enemySpeed: 2.0 }, { preplaceStarter: false });
    sim.startGame();

    let safety = 0;
    while (sim.mode === 'playing' && safety < 800) {
      sim.step(0.05);
      safety += 1;
    }

    assert.equal(sim.mode, 'gameover');
    assert.equal(sim.lives, 0);
  });

  it('moves cursor cleanly and builds/upgrades via keyboard cursor action', () => {
    const sim = new BastionSim({ startingGold: 140 }, { preplaceStarter: true });
    sim.startGame();

    const startCursor = { ...sim.cursor };
    sim.moveCursor(1, 0);
    assert.equal(sim.cursor.col, startCursor.col + 1);
    assert.equal(sim.cursor.row, startCursor.row);

    const beforeCount = sim.towers.length;
    const built = sim.handleCursorAction();
    assert.equal(built, true);
    assert.equal(sim.towers.length, beforeCount + 1);

    // Pressing Space again on the same tile upgrades that tower
    const upgraded = sim.handleCursorAction();
    assert.equal(upgraded, true);
    const tower = sim.getTowerAt(sim.cursor.col, sim.cursor.row);
    assert.equal(tower?.level, 2);
  });
});
