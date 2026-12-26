#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = resolve(ROOT, 'game.json');

const NUMERIC_BOUNDS = {
  startingGold: { min: 50, max: 2000, integer: true },
  startingLives: { min: 1, max: 100, integer: true },
  enemySpeed: { min: 0.4, max: 2.5, integer: false },
};

function loadConfig() {
  const raw = readFileSync(CONFIG_PATH, 'utf8');
  return JSON.parse(raw);
}

function validateConfig(cfg) {
  const errors = [];
  if (typeof cfg.name !== 'string' || cfg.name.trim().length === 0) {
    errors.push('name must be a non-empty string');
  }
  if (typeof cfg.tagline !== 'string' || cfg.tagline.trim().length === 0) {
    errors.push('tagline must be a non-empty string');
  }
  if (typeof cfg.accentColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(cfg.accentColor)) {
    errors.push('accentColor must be a 6-digit hex color like #22d3ee');
  }
  for (const [key, rule] of Object.entries(NUMERIC_BOUNDS)) {
    const val = cfg[key];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      errors.push(`${key} must be a finite number`);
    } else if (val < rule.min || val > rule.max) {
      errors.push(`${key} must be between ${rule.min} and ${rule.max} (got ${val})`);
    } else if (rule.integer && !Number.isInteger(val)) {
      errors.push(`${key} must be an integer (got ${val})`);
    }
  }
  return errors;
}

function applySetArgs(cfg, args) {
  let changed = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--set') {
      const pair = args[i + 1];
      if (!pair) {
        throw new Error('--set requires a key=value argument.');
      }
      const eq = pair.indexOf('=');
      if (eq === -1) {
        throw new Error(`Invalid --set format "${pair}". Expected key=value.`);
      }
      const key = pair.slice(0, eq).trim();
      const rawVal = pair.slice(eq + 1).trim();
      if (!Object.prototype.hasOwnProperty.call(cfg, key)) {
        throw new Error(`Unknown setting "${key}". Allowed: ${Object.keys(cfg).join(', ')}`);
      }
      if (Object.prototype.hasOwnProperty.call(NUMERIC_BOUNDS, key)) {
        const num = Number(rawVal);
        if (!Number.isFinite(num)) {
          throw new Error(`Setting "${key}" requires a numeric value, got "${rawVal}"`);
        }
        cfg[key] = num;
      } else {
        cfg[key] = rawVal;
      }
      changed = true;
      i += 1;
    }
  }
  return changed;
}

const args = process.argv.slice(2);
const cfg = loadConfig();
const changed = applySetArgs(cfg, args);
const errors = validateConfig(cfg);

if (errors.length > 0) {
  console.error('game.json validation failed:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

if (changed) {
  writeFileSync(CONFIG_PATH, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
}

if (args.includes('--json')) {
  console.log(JSON.stringify(cfg, null, 2));
} else {
  console.log(`${cfg.name} - game.json settings`);
  console.log(`  tagline:       ${cfg.tagline}`);
  console.log(`  accentColor:   ${cfg.accentColor}`);
  console.log(`  startingGold:  ${cfg.startingGold}`);
  console.log(`  startingLives: ${cfg.startingLives}`);
  console.log(`  enemySpeed:    ${cfg.enemySpeed}x`);
  if (changed) {
    console.log('Saved updated settings to game.json.');
  }
}
