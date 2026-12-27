import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import {
  DESKTOP_RENDER_TIER,
  MOBILE_RENDER_TIER,
  clampPixelRatio,
  isCoarsePointer,
  resolveRenderTier,
} from '../src/mobile-tier.ts';

describe('mobile-tier detection and render tier resolution', () => {
  it('detects coarse-pointer devices via matchMedia', () => {
    assert.equal(
      isCoarsePointer({
        matchMedia: (query) => ({ matches: query === '(pointer: coarse)' }),
      }),
      true,
    );

    assert.equal(
      isCoarsePointer({
        matchMedia: (query) => ({
          matches: query === '(hover: none)' || query === '(any-pointer: coarse)',
        }),
      }),
      true,
    );
  });

  it('keeps fine-pointer desktop and touchscreen laptops on desktop tier', () => {
    assert.equal(
      isCoarsePointer({
        matchMedia: (query) => ({ matches: query === '(pointer: fine)' }),
        maxTouchPoints: 0,
        innerWidth: 1440,
      }),
      false,
    );

    // Touchscreen laptop with fine primary pointer should stay on desktop tier even when narrow.
    assert.equal(
      isCoarsePointer({
        matchMedia: (query) => ({ matches: query === '(pointer: fine)' }),
        maxTouchPoints: 10,
        innerWidth: 720,
      }),
      false,
    );
  });

  it('falls back to touch viewport or mobile UA when pointer media queries are unavailable', () => {
    assert.equal(
      isCoarsePointer({
        matchMedia: () => ({ matches: false }),
        maxTouchPoints: 5,
        innerWidth: 390,
      }),
      true,
    );

    assert.equal(
      isCoarsePointer({
        matchMedia: () => ({ matches: false }),
        maxTouchPoints: 10,
        innerWidth: 1440,
      }),
      false,
    );

    assert.equal(
      isCoarsePointer({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
      }),
      true,
    );

    // Safe default in headless/Node environments without DOM globals.
    assert.equal(isCoarsePointer({}), false);
    assert.equal(isCoarsePointer(), false);
  });

  it('resolves exact mobile and desktop render tier parameters', () => {
    const mobileTier = resolveRenderTier({
      matchMedia: (query) => ({ matches: query === '(pointer: coarse)' }),
    });
    assert.deepEqual(mobileTier, MOBILE_RENDER_TIER);
    assert.equal(mobileTier.mobile, true);
    assert.equal(mobileTier.antialias, false);
    assert.equal(mobileTier.maxPixelRatio, 1.5);
    assert.equal(mobileTier.shadowMapType, THREE.PCFShadowMap);
    assert.equal(mobileTier.shadowMapSize, 1024);

    const desktopTier = resolveRenderTier({
      matchMedia: (query) => ({ matches: query === '(pointer: fine)' }),
    });
    assert.deepEqual(desktopTier, DESKTOP_RENDER_TIER);
    assert.equal(desktopTier.mobile, false);
    assert.equal(desktopTier.antialias, true);
    assert.equal(desktopTier.maxPixelRatio, 2);
    assert.equal(desktopTier.shadowMapType, THREE.PCFSoftShadowMap);
    assert.equal(desktopTier.shadowMapSize, 2048);
  });

  it('clamps devicePixelRatio according to tier maxPixelRatio', () => {
    assert.equal(clampPixelRatio(3, MOBILE_RENDER_TIER), 1.5);
    assert.equal(clampPixelRatio(2, MOBILE_RENDER_TIER), 1.5);
    assert.equal(clampPixelRatio(1, MOBILE_RENDER_TIER), 1);

    assert.equal(clampPixelRatio(3, DESKTOP_RENDER_TIER), 2);
    assert.equal(clampPixelRatio(2, DESKTOP_RENDER_TIER), 2);
    assert.equal(clampPixelRatio(1, DESKTOP_RENDER_TIER), 1);

    assert.equal(clampPixelRatio(undefined, MOBILE_RENDER_TIER), 1);
    assert.equal(clampPixelRatio(0, DESKTOP_RENDER_TIER), 1);
    assert.equal(clampPixelRatio(Number.NaN, DESKTOP_RENDER_TIER), 1);
  });
});
