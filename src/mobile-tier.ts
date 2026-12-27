import * as THREE from 'three';

export interface PointerEnv {
  readonly matchMedia?: (query: string) => { readonly matches: boolean };
  readonly maxTouchPoints?: number;
  readonly innerWidth?: number;
  readonly userAgent?: string;
}

export interface RenderTier {
  readonly mobile: boolean;
  readonly antialias: boolean;
  readonly maxPixelRatio: number;
  readonly shadowMapType: THREE.ShadowMapType;
  readonly shadowMapSize: number;
}

export const DESKTOP_RENDER_TIER: RenderTier = Object.freeze({
  mobile: false,
  antialias: true,
  maxPixelRatio: 2,
  shadowMapType: THREE.PCFSoftShadowMap,
  shadowMapSize: 2048,
});

export const MOBILE_RENDER_TIER: RenderTier = Object.freeze({
  mobile: true,
  antialias: false,
  maxPixelRatio: 1.5,
  shadowMapType: THREE.PCFShadowMap,
  shadowMapSize: 1024,
});

const MOBILE_UA_RE = /\b(iphone|ipod|android.+mobile|windows phone|mobile)\b/i;
const PHONE_MAX_VIEWPORT_PX = 900;

function getDefaultPointerEnv(): PointerEnv {
  const win = typeof window !== 'undefined' ? window : undefined;
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  return {
    matchMedia: typeof win?.matchMedia === 'function' ? win.matchMedia.bind(win) : undefined,
    maxTouchPoints: typeof nav?.maxTouchPoints === 'number' ? nav.maxTouchPoints : undefined,
    innerWidth: typeof win?.innerWidth === 'number' ? win.innerWidth : undefined,
    userAgent: typeof nav?.userAgent === 'string' ? nav.userAgent : undefined,
  };
}

export function isCoarsePointer(env: PointerEnv = getDefaultPointerEnv()): boolean {
  if (typeof env.matchMedia === 'function') {
    try {
      if (env.matchMedia('(pointer: coarse)')?.matches) {
        return true;
      }
      if (
        env.matchMedia('(hover: none)')?.matches &&
        env.matchMedia('(any-pointer: coarse)')?.matches
      ) {
        return true;
      }
      if (env.matchMedia('(pointer: fine)')?.matches) {
        return false;
      }
    } catch {
      // Fall through to touch/UA heuristics if matchMedia throws.
    }
  }

  if (
    typeof env.maxTouchPoints === 'number' &&
    env.maxTouchPoints > 0 &&
    typeof env.innerWidth === 'number' &&
    env.innerWidth <= PHONE_MAX_VIEWPORT_PX
  ) {
    return true;
  }

  if (typeof env.userAgent === 'string' && MOBILE_UA_RE.test(env.userAgent)) {
    return true;
  }

  return false;
}

export function resolveRenderTier(env?: PointerEnv): RenderTier {
  return isCoarsePointer(env) ? MOBILE_RENDER_TIER : DESKTOP_RENDER_TIER;
}

export function clampPixelRatio(
  devicePixelRatio: number | undefined,
  tier: Pick<RenderTier, 'maxPixelRatio'>,
): number {
  const dpr =
    typeof devicePixelRatio === 'number' &&
    Number.isFinite(devicePixelRatio) &&
    devicePixelRatio > 0
      ? devicePixelRatio
      : 1;
  return Math.min(dpr, tier.maxPixelRatio);
}
