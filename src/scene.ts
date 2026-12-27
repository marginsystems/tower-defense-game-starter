import * as THREE from 'three';
import {
  CELL_SIZE,
  ENEMY_DEFS,
  GRID_COLS,
  GRID_ROWS,
  PATH_CELLS,
  PROP_CELLS,
  TOWER_DEFS,
  gridToWorld,
  isBuildableCell,
  worldToGrid,
  type EnemyKind,
  type GridCoord,
  type PropKind,
  type TowerType,
} from './config.ts';
import {
  clampPixelRatio,
  resolveRenderTier,
  type RenderTier,
} from './mobile-tier.ts';
import type { BastionSim, EnemyState, SimEvent, TowerState } from './sim.ts';
import {
  createBuildPadTexture,
  createChevronTexture,
  createPathTexture,
  createRingTexture,
  createSandstoneTexture,
  createSkyBackdropTexture,
} from './textures.ts';

interface TowerVisual {
  group: THREE.Group;
  turretPivot: THREE.Group;
  recoilGroup: THREE.Group;
  crystalMesh: THREE.Object3D | null;
  orbitMesh: THREE.Object3D | null;
  muzzleOffset: THREE.Vector3;
  level: 1 | 2 | 3;
  type: TowerType;
  popProgress: number;
}

interface EnemyVisual {
  group: THREE.Group;
  bodyGroup: THREE.Group;
  hpBarGroup: THREE.Group;
  hpFill: THREE.Mesh;
  hpFillMat: THREE.MeshBasicMaterial;
  frostRing: THREE.Mesh;
  tintMats: THREE.MeshStandardMaterial[];
  baseEmissives: THREE.Color[];
  baseEmissiveIntensities: number[];
  orbitChildren: THREE.Object3D[];
}

interface Particle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  age: number;
  life: number;
  startScale: number;
  gravity: number;
}

interface Shockwave {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  life: number;
  startScale: number;
  endScale: number;
}

interface BeamEffect {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  life: number;
}

interface ChevronNode {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  phase: number;
}

function simPosToWorld(x: number, z: number): { x: number; z: number } {
  return {
    x: (x - (GRID_COLS - 1) / 2) * CELL_SIZE,
    z: (z - (GRID_ROWS - 1) / 2) * CELL_SIZE,
  };
}

export interface SceneDisposeExtras {
  readonly geometries?: readonly THREE.BufferGeometry[];
  readonly materials?: readonly THREE.Material[];
  readonly textures?: readonly THREE.Texture[];
}

export interface WebGLRendererLike {
  dispose(): void;
  renderLists?: { dispose?: () => void };
  getContext?: () => {
    getExtension?: (name: string) => { loseContext?: () => void } | null;
  } | null;
}

function collectMaterialTextures(
  material: THREE.Material,
  textures: Set<THREE.Texture>,
): void {
  const record = material as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (value instanceof THREE.Texture) {
      textures.add(value);
    }
  }
}

export function disposeSceneResources(
  scene: THREE.Scene,
  extras: SceneDisposeExtras = {},
): { geometries: number; materials: number; textures: number } {
  const geometries = new Set<THREE.BufferGeometry>(extras.geometries);
  const materials = new Set<THREE.Material>(extras.materials);
  const textures = new Set<THREE.Texture>(extras.textures);

  if (scene.background instanceof THREE.Texture) {
    textures.add(scene.background);
    scene.background = null;
  }
  if (scene.environment instanceof THREE.Texture) {
    textures.add(scene.environment);
    scene.environment = null;
  }

  scene.traverse((obj) => {
    const withGeo = obj as THREE.Object3D & { geometry?: unknown };
    if (withGeo.geometry instanceof THREE.BufferGeometry) {
      geometries.add(withGeo.geometry);
    }

    const withMat = obj as THREE.Object3D & { material?: unknown };
    if (Array.isArray(withMat.material)) {
      for (const mat of withMat.material) {
        if (mat instanceof THREE.Material) {
          materials.add(mat);
        }
      }
    } else if (withMat.material instanceof THREE.Material) {
      materials.add(withMat.material);
    }

    if (obj instanceof THREE.Light) {
      const shadow = (obj as THREE.Light & { shadow?: { dispose?: () => void } }).shadow;
      shadow?.dispose?.();
      obj.dispose();
    }
  });

  for (const material of materials) {
    collectMaterialTextures(material, textures);
  }

  for (const geometry of geometries) {
    geometry.dispose();
  }
  for (const texture of textures) {
    texture.dispose();
  }
  for (const material of materials) {
    material.dispose();
  }

  scene.clear();

  return {
    geometries: geometries.size,
    materials: materials.size,
    textures: textures.size,
  };
}

export function releaseWebGLRenderer(renderer: WebGLRendererLike): void {
  renderer.renderLists?.dispose?.();
  renderer.dispose();
  try {
    const gl = renderer.getContext?.();
    const loseContextExt = gl?.getExtension?.('WEBGL_lose_context');
    loseContextExt?.loseContext?.();
  } catch {
    // Ignore context-loss failures during teardown
  }
}

export class BastionScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderTier: RenderTier;

  private readonly container: HTMLElement;
  private readonly raycaster = new THREE.Raycaster();
  private readonly boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.14);
  private readonly pointerNdc = new THREE.Vector2();

  private readonly towerVisuals = new Map<number, TowerVisual>();
  private readonly enemyVisuals = new Map<number, EnemyVisual>();
  private readonly projectileVisuals = new Map<number, THREE.Mesh>();
  private readonly particles: Particle[] = [];
  private readonly shockwaves: Shockwave[] = [];
  private readonly beams: BeamEffect[] = [];
  private readonly chevrons: ChevronNode[] = [];

  private readonly padMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private readonly cursorGroup = new THREE.Group();
  private readonly cursorMat: THREE.MeshBasicMaterial;
  private readonly rangeRing: THREE.Mesh;
  private readonly rangeRingMat: THREE.MeshBasicMaterial;

  private readonly nexusCrystal = new THREE.Group();
  private readonly nexusRingA = new THREE.Mesh();
  private readonly nexusRingB = new THREE.Mesh();
  private readonly nexusLight: THREE.PointLight;
  private readonly portalRing: THREE.Mesh;
  private readonly ambientMotes: THREE.Points;

  private readonly particleGeo = new THREE.BoxGeometry(0.11, 0.11, 0.11);
  private readonly shockwaveGeo = new THREE.PlaneGeometry(2, 2);
  private readonly beamGeo = new THREE.CylinderGeometry(0.038, 0.038, 1, 6);
  private readonly pulseBoltGeo = new THREE.CapsuleGeometry(0.065, 0.24, 4, 8);
  private readonly mortarShellGeo = new THREE.SphereGeometry(0.14, 12, 10);

  private readonly pulseBoltMat = new THREE.MeshBasicMaterial({ color: 0x7dd3fc });
  private readonly mortarShellMat = new THREE.MeshStandardMaterial({
    color: 0xffb347,
    emissive: 0xf97316,
    emissiveIntensity: 1.5,
    roughness: 0.25,
    metalness: 0.35,
  });

  private readonly ringTextureCyan: THREE.CanvasTexture;
  private readonly ringTextureAmber: THREE.CanvasTexture;
  private readonly ringTextureFrost: THREE.CanvasTexture;

  private visualTime = 0;
  private nexusHitFlash = 0;
  private cameraShake = 0;
  private cursorWorldPos = new THREE.Vector3();
  private cameraBasePos = new THREE.Vector3(0, 15.6, 13.4);
  private cameraLookAt = new THREE.Vector3(0, -0.3, 0.45);
  private lastHighlightedPadKey: string | null = null;
  private disposed = false;

  constructor(container: HTMLElement, renderTier: RenderTier = resolveRenderTier()) {
    this.container = container;
    this.renderTier = renderTier;

    this.renderer = new THREE.WebGLRenderer({
      antialias: this.renderTier.antialias,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(clampPixelRatio(window.devicePixelRatio, this.renderTier));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = this.renderTier.shadowMapType;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = createSkyBackdropTexture();
    this.scene.fog = new THREE.FogExp2(0xd8e0e6, 0.0115);

    this.camera = new THREE.PerspectiveCamera(34, 16 / 9, 0.5, 90);

    this.ringTextureCyan = createRingTexture('#38bdf8');
    this.ringTextureAmber = createRingTexture('#f59e0b');
    this.ringTextureFrost = createRingTexture('#5eead4');

    // Lighting rig: warm sunlit key + crisp sky/slate hemisphere + cool metallic rim
    const hemi = new THREE.HemisphereLight(0xfff9ed, 0x526275, 0.96);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff1d4, 2.2);
    sun.position.set(11.5, 19.5, 10.5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(this.renderTier.shadowMapSize, this.renderTier.shadowMapSize);
    sun.shadow.camera.near = 4;
    sun.shadow.camera.far = 42;
    const shadowBound = 12.2;
    sun.shadow.camera.left = -shadowBound;
    sun.shadow.camera.right = shadowBound;
    sun.shadow.camera.top = shadowBound;
    sun.shadow.camera.bottom = -shadowBound;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0x7dd3fc, 0.55);
    rim.position.set(-12, 9, -11);
    this.scene.add(rim);

    // Build static diorama board
    this.buildBoard();
    this.portalRing = this.buildSpawnGate();
    this.nexusLight = this.buildCoreNexus();
    this.ambientMotes = this.buildAmbientMotes();

    // Tactical 3D selector cursor ring + range preview ring
    this.cursorMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.92,
    });
    this.buildCursorFrame();
    const initialPos = gridToWorld(4, 2);
    this.cursorWorldPos.set(initialPos.x, 0.23, initialPos.z);
    this.cursorGroup.position.copy(this.cursorWorldPos);
    this.scene.add(this.cursorGroup);

    this.rangeRingMat = new THREE.MeshBasicMaterial({
      map: this.ringTextureCyan,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.rangeRing = new THREE.Mesh(this.shockwaveGeo, this.rangeRingMat);
    this.rangeRing.rotation.x = -Math.PI / 2;
    this.rangeRing.position.y = 0.22;
    this.rangeRing.visible = false;
    this.scene.add(this.rangeRing);

    this.resize();
  }

  private buildBoard(): void {
    const boardW = GRID_COLS * CELL_SIZE;
    const boardH = GRID_ROWS * CELL_SIZE;

    const sandstoneTex = createSandstoneTexture();
    const padTex = createBuildPadTexture();
    const pathTex = createPathTexture();
    const chevronTex = createChevronTexture();

    // Main elevated sandstone diorama slab
    const slabGeo = new THREE.BoxGeometry(boardW + 0.72, 0.72, boardH + 0.72);
    const slabMat = new THREE.MeshStandardMaterial({
      map: sandstoneTex,
      roughness: 0.86,
      metalness: 0.04,
    });
    const slab = new THREE.Mesh(slabGeo, slabMat);
    slab.position.set(0, -0.38, 0);
    slab.receiveShadow = true;
    slab.castShadow = true;
    this.scene.add(slab);

    // Beveled dark slate tabletop frame rim
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x2a3444,
      roughness: 0.58,
      metalness: 0.24,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xd4a259,
      roughness: 0.34,
      metalness: 0.72,
    });

    const frameThickness = 0.36;
    const frameHeight = 0.84;
    const northSouthGeo = new THREE.BoxGeometry(boardW + 1.44, frameHeight, frameThickness);
    const eastWestGeo = new THREE.BoxGeometry(frameThickness, frameHeight, boardH + 0.72);

    const northBar = new THREE.Mesh(northSouthGeo, trimMat);
    northBar.position.set(0, -0.34, -(boardH / 2 + 0.54));
    northBar.castShadow = true;
    northBar.receiveShadow = true;
    this.scene.add(northBar);

    const southBar = new THREE.Mesh(northSouthGeo, trimMat);
    southBar.position.set(0, -0.34, boardH / 2 + 0.54);
    southBar.castShadow = true;
    southBar.receiveShadow = true;
    this.scene.add(southBar);

    const westBar = new THREE.Mesh(eastWestGeo, trimMat);
    westBar.position.set(-(boardW / 2 + 0.54), -0.34, 0);
    westBar.castShadow = true;
    westBar.receiveShadow = true;
    this.scene.add(westBar);

    const eastBar = new THREE.Mesh(eastWestGeo, trimMat);
    eastBar.position.set(boardW / 2 + 0.54, -0.34, 0);
    eastBar.castShadow = true;
    eastBar.receiveShadow = true;
    this.scene.add(eastBar);

    // Brass corner brackets
    const cornerGeo = new THREE.BoxGeometry(0.56, 0.9, 0.56);
    const cornerOffsets: Array<[number, number]> = [
      [-(boardW / 2 + 0.54), -(boardH / 2 + 0.54)],
      [boardW / 2 + 0.54, -(boardH / 2 + 0.54)],
      [-(boardW / 2 + 0.54), boardH / 2 + 0.54],
      [boardW / 2 + 0.54, boardH / 2 + 0.54],
    ];
    for (const [cx, cz] of cornerOffsets) {
      const cap = new THREE.Mesh(cornerGeo, brassMat);
      cap.position.set(cx, -0.33, cz);
      cap.castShadow = true;
      cap.receiveShadow = true;
      this.scene.add(cap);
    }

    // Lower floating tabletop plinth for warm depth
    const plinthGeo = new THREE.BoxGeometry(boardW + 0.2, 0.5, boardH + 0.2);
    const plinthMat = new THREE.MeshStandardMaterial({
      color: 0x1e2633,
      roughness: 0.72,
      metalness: 0.18,
    });
    const plinth = new THREE.Mesh(plinthGeo, plinthMat);
    plinth.position.set(0, -0.96, 0);
    plinth.receiveShadow = true;
    this.scene.add(plinth);

    // Build individual tactical pads and recessed path tiles
    const padGeo = new THREE.BoxGeometry(CELL_SIZE * 0.9, 0.16, CELL_SIZE * 0.9);
    const padCollarGeo = new THREE.BoxGeometry(CELL_SIZE * 0.96, 0.08, CELL_SIZE * 0.96);
    const padCollarMat = new THREE.MeshStandardMaterial({
      color: 0x998468,
      roughness: 0.85,
      metalness: 0.05,
    });

    for (let row = 0; row < GRID_ROWS; row += 1) {
      for (let col = 0; col < GRID_COLS; col += 1) {
        if (!isBuildableCell(col, row)) continue;
        const pos = gridToWorld(col, row);

        const collar = new THREE.Mesh(padCollarGeo, padCollarMat);
        collar.position.set(pos.x, 0.02, pos.z);
        collar.receiveShadow = true;
        this.scene.add(collar);

        const padMat = new THREE.MeshStandardMaterial({
          map: padTex,
          roughness: 0.74,
          metalness: 0.06,
          emissive: new THREE.Color(0x000000),
          emissiveIntensity: 0,
        });
        const pad = new THREE.Mesh(padGeo, padMat);
        pad.position.set(pos.x, 0.08, pos.z);
        pad.receiveShadow = true;
        pad.castShadow = true;
        this.scene.add(pad);
        this.padMaterials.set(`${col},${row}`, padMat);
      }
    }

    // Recessed cobblestone path tiles + glowing directional chevrons
    const pathTileGeo = new THREE.BoxGeometry(CELL_SIZE * 0.99, 0.05, CELL_SIZE * 0.99);
    const pathTileMat = new THREE.MeshStandardMaterial({
      map: pathTex,
      roughness: 0.82,
      metalness: 0.12,
    });
    const chevronGeo = new THREE.PlaneGeometry(0.58, 0.58);

    for (let i = 0; i < PATH_CELLS.length; i += 1) {
      const cell = PATH_CELLS[i];
      const pos = gridToWorld(cell.col, cell.row);

      const tile = new THREE.Mesh(pathTileGeo, pathTileMat);
      tile.position.set(pos.x, -0.005, pos.z);
      tile.receiveShadow = true;
      this.scene.add(tile);

      if (i > 0 && i < PATH_CELLS.length - 1) {
        const next = PATH_CELLS[i + 1];
        const dx = next.col - cell.col;
        const dz = next.row - cell.row;
        const mat = new THREE.MeshBasicMaterial({
          map: chevronTex,
          transparent: true,
          opacity: 0.45,
          depthWrite: false,
        });
        const chev = new THREE.Mesh(chevronGeo, mat);
        chev.rotation.x = -Math.PI / 2;
        // Chevron texture points -Z (up in canvas); rotate around Z to face (dx, dz)
        chev.rotation.z = Math.atan2(-dx, -dz);
        chev.position.set(pos.x, 0.032, pos.z);
        this.scene.add(chev);
        this.chevrons.push({ mesh: chev, mat, phase: i * 0.48 });
      }
    }

    // Decorative miniature tabletop diorama props
    for (const prop of PROP_CELLS) {
      const pos = gridToWorld(prop.col, prop.row);
      const group = this.createPropMesh(prop.kind, prop.col * 7 + prop.row * 13);
      group.position.set(pos.x, 0.02, pos.z);
      this.scene.add(group);
    }
  }

  private createPropMesh(kind: PropKind, seed: number): THREE.Group {
    const group = new THREE.Group();
    const baseStoneMat = new THREE.MeshStandardMaterial({
      color: 0xc8b493,
      roughness: 0.88,
      metalness: 0.04,
    });

    const baseTile = new THREE.Mesh(
      new THREE.BoxGeometry(CELL_SIZE * 0.88, 0.1, CELL_SIZE * 0.88),
      baseStoneMat,
    );
    baseTile.position.y = 0.03;
    baseTile.receiveShadow = true;
    group.add(baseTile);

    if (kind === 'pine') {
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4b32, roughness: 0.9 });
      const leafMatA = new THREE.MeshStandardMaterial({ color: 0x3b6e52, roughness: 0.82 });
      const leafMatB = new THREE.MeshStandardMaterial({ color: 0x4b8562, roughness: 0.8 });

      const offsets = [
        { x: -0.16, z: -0.12, scale: 1.05 },
        { x: 0.2, z: 0.16, scale: 0.78 },
      ];
      for (const tree of offsets) {
        const tGroup = new THREE.Group();
        tGroup.position.set(tree.x, 0.08, tree.z);
        tGroup.scale.setScalar(tree.scale);

        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 0.28, 6), trunkMat);
        trunk.position.y = 0.14;
        trunk.castShadow = true;
        tGroup.add(trunk);

        const tier1 = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.46, 7), leafMatA);
        tier1.position.y = 0.44;
        tier1.castShadow = true;
        tGroup.add(tier1);

        const tier2 = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.38, 7), leafMatB);
        tier2.position.y = 0.72;
        tier2.castShadow = true;
        tGroup.add(tier2);

        const tier3 = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.28, 7), leafMatA);
        tier3.position.y = 0.95;
        tier3.castShadow = true;
        tGroup.add(tier3);

        group.add(tGroup);
      }
    } else if (kind === 'boulder') {
      const rockMatA = new THREE.MeshStandardMaterial({ color: 0x8f8272, roughness: 0.92 });
      const rockMatB = new THREE.MeshStandardMaterial({ color: 0x73695e, roughness: 0.92 });

      const mainRock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.32, 0), rockMatA);
      mainRock.position.set(-0.08, 0.24, -0.05);
      mainRock.scale.set(1.15, 0.78, 0.95);
      mainRock.rotation.set(0.3, seed * 0.7, 0.2);
      mainRock.castShadow = true;
      mainRock.receiveShadow = true;
      group.add(mainRock);

      const sideRock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.2, 0), rockMatB);
      sideRock.position.set(0.24, 0.18, 0.18);
      sideRock.scale.set(1.0, 0.72, 1.1);
      sideRock.rotation.set(0.5, seed * 1.1, 0.1);
      sideRock.castShadow = true;
      group.add(sideRock);
    } else {
      const pillarMat = new THREE.MeshStandardMaterial({ color: 0xdfd2ba, roughness: 0.78 });
      const trimMat = new THREE.MeshStandardMaterial({
        color: 0xc2934c,
        roughness: 0.42,
        metalness: 0.55,
      });

      const plinth = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.16, 0.62), pillarMat);
      plinth.position.y = 0.16;
      plinth.castShadow = true;
      plinth.receiveShadow = true;
      group.add(plinth);

      const colA = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.56, 8), pillarMat);
      colA.position.set(-0.16, 0.5, -0.14);
      colA.castShadow = true;
      group.add(colA);

      const colB = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 0.34, 8), pillarMat);
      colB.position.set(0.18, 0.39, 0.16);
      colB.castShadow = true;
      group.add(colB);

      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 0.28), trimMat);
      cap.position.set(-0.16, 0.8, -0.14);
      cap.castShadow = true;
      group.add(cap);
    }

    return group;
  }

  private buildSpawnGate(): THREE.Mesh {
    const startCell = PATH_CELLS[0];
    const pos = gridToWorld(startCell.col, startCell.row);
    const gate = new THREE.Group();
    gate.position.set(pos.x - 0.12, 0.02, pos.z);

    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.62,
      metalness: 0.25,
    });
    const runeMat = new THREE.MeshStandardMaterial({
      color: 0xfb7185,
      emissive: 0xf43f5e,
      emissiveIntensity: 1.5,
      roughness: 0.3,
    });

    const pillarGeo = new THREE.BoxGeometry(0.26, 1.15, 0.26);
    const leftPillar = new THREE.Mesh(pillarGeo, stoneMat);
    leftPillar.position.set(0, 0.58, -0.46);
    leftPillar.castShadow = true;
    gate.add(leftPillar);

    const rightPillar = new THREE.Mesh(pillarGeo, stoneMat);
    rightPillar.position.set(0, 0.58, 0.46);
    rightPillar.castShadow = true;
    gate.add(rightPillar);

    const lintel = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.22, 1.24), stoneMat);
    lintel.position.set(0, 1.22, 0);
    lintel.castShadow = true;
    gate.add(lintel);

    const runeBar = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.07, 0.72), runeMat);
    runeBar.position.set(0, 1.22, 0);
    gate.add(runeBar);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.34, 0.045, 10, 24),
      new THREE.MeshStandardMaterial({
        color: 0xfda4af,
        emissive: 0xf43f5e,
        emissiveIntensity: 1.8,
        roughness: 0.2,
      }),
    );
    ring.position.set(0.06, 0.58, 0);
    ring.rotation.y = Math.PI / 2;
    gate.add(ring);

    const portalLight = new THREE.PointLight(0xfb7185, 2.2, 4.2);
    portalLight.position.set(0.35, 0.72, 0);
    gate.add(portalLight);

    this.scene.add(gate);
    return ring;
  }

  private buildCoreNexus(): THREE.PointLight {
    const endCell = PATH_CELLS[PATH_CELLS.length - 1];
    const pos = gridToWorld(endCell.col, endCell.row);
    const nexus = new THREE.Group();
    nexus.position.set(pos.x, 0.02, pos.z);

    const marbleMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.46,
      metalness: 0.14,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xeab308,
      roughness: 0.3,
      metalness: 0.78,
    });

    const baseLower = new THREE.Mesh(new THREE.CylinderGeometry(0.54, 0.62, 0.18, 8), marbleMat);
    baseLower.position.y = 0.09;
    baseLower.castShadow = true;
    baseLower.receiveShadow = true;
    nexus.add(baseLower);

    const baseUpper = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.48, 0.14, 8), brassMat);
    baseUpper.position.y = 0.24;
    baseUpper.castShadow = true;
    nexus.add(baseUpper);

    // Floating multi-faceted crystal core
    const crystalMat = new THREE.MeshStandardMaterial({
      color: 0x7dd3fc,
      emissive: 0x0ea5e9,
      emissiveIntensity: 1.55,
      roughness: 0.12,
      metalness: 0.22,
    });
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.34, 0), crystalMat);
    core.scale.set(0.85, 1.48, 0.85);
    core.castShadow = true;
    this.nexusCrystal.add(core);

    const innerGlow = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.18, 0),
      new THREE.MeshBasicMaterial({ color: 0xe0f2fe }),
    );
    innerGlow.scale.set(0.85, 1.4, 0.85);
    this.nexusCrystal.add(innerGlow);

    this.nexusCrystal.position.y = 0.94;
    nexus.add(this.nexusCrystal);

    // Orbiting brass sanctuary rings
    this.nexusRingA.geometry = new THREE.TorusGeometry(0.5, 0.032, 8, 28);
    this.nexusRingA.material = brassMat;
    this.nexusRingA.position.y = 0.92;
    nexus.add(this.nexusRingA);

    this.nexusRingB.geometry = new THREE.TorusGeometry(0.39, 0.026, 8, 24);
    this.nexusRingB.material = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x38bdf8,
      emissiveIntensity: 1.1,
      roughness: 0.2,
    });
    this.nexusRingB.position.y = 0.92;
    nexus.add(this.nexusRingB);

    const light = new THREE.PointLight(0x38bdf8, 3.2, 6.0);
    light.position.set(0, 1.1, 0);
    nexus.add(light);

    this.scene.add(nexus);
    return light;
  }

  private buildAmbientMotes(): THREE.Points {
    const count = 48;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = (Math.random() - 0.5) * 18;
      positions[i * 3 + 1] = 0.8 + Math.random() * 5.2;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 13;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xfff7e0,
      size: 0.11,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const points = new THREE.Points(geo, mat);
    this.scene.add(points);
    return points;
  }

  private buildCursorFrame(): void {
    const half = CELL_SIZE * 0.48;
    const thickness = 0.07;
    const height = 0.08;
    const armLen = CELL_SIZE * 0.34;

    const corners: Array<[number, number, number, number]> = [
      [-half, -half, 1, 1],
      [half, -half, -1, 1],
      [-half, half, 1, -1],
      [half, half, -1, -1],
    ];

    for (const [cx, cz, dx, dz] of corners) {
      const barX = new THREE.Mesh(
        new THREE.BoxGeometry(armLen, height, thickness),
        this.cursorMat,
      );
      barX.position.set(cx + (dx * armLen) / 2, 0, cz);
      this.cursorGroup.add(barX);

      const barZ = new THREE.Mesh(
        new THREE.BoxGeometry(thickness, height, armLen),
        this.cursorMat,
      );
      barZ.position.set(cx, 0, cz + (dz * armLen) / 2);
      this.cursorGroup.add(barZ);
    }

    const baseFill = new THREE.Mesh(
      new THREE.PlaneGeometry(CELL_SIZE * 0.88, CELL_SIZE * 0.88),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
      }),
    );
    baseFill.rotation.x = -Math.PI / 2;
    baseFill.position.y = -0.02;
    this.cursorGroup.add(baseFill);
  }

  private createTowerVisual(type: TowerType, level: 1 | 2 | 3): TowerVisual {
    const group = new THREE.Group();
    const turretPivot = new THREE.Group();
    const recoilGroup = new THREE.Group();
    let crystalMesh: THREE.Object3D | null = null;
    let orbitMesh: THREE.Object3D | null = null;
    const muzzleOffset = new THREE.Vector3(0, 0.78, 0.56);

    const slateMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.54,
      metalness: 0.38,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xe5b156,
      roughness: 0.3,
      metalness: 0.78,
    });

    if (type === 'pulse') {
      const cobaltMat = new THREE.MeshStandardMaterial({
        color: 0x1d4ed8,
        roughness: 0.36,
        metalness: 0.52,
      });
      const cyanGlowMat = new THREE.MeshStandardMaterial({
        color: 0x7dd3fc,
        emissive: 0x0ea5e9,
        emissiveIntensity: 1.55,
        roughness: 0.2,
      });
      const barrelMat = new THREE.MeshStandardMaterial({
        color: 0xcbd5e1,
        roughness: 0.26,
        metalness: 0.82,
      });

      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.48, 0.34, 8), slateMat);
      base.position.y = 0.17;
      base.castShadow = true;
      base.receiveShadow = true;
      group.add(base);

      const collar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.32, 0.37, 0.16, 8),
        level >= 2 ? brassMat : cobaltMat,
      );
      collar.position.y = 0.4;
      collar.castShadow = true;
      group.add(collar);

      turretPivot.position.y = 0.58;
      group.add(turretPivot);

      const housing = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.3, 0.5), cobaltMat);
      housing.castShadow = true;
      turretPivot.add(housing);

      const coreStrip = new THREE.Mesh(new THREE.BoxGeometry(0.47, 0.08, 0.32), cyanGlowMat);
      coreStrip.position.y = 0.03;
      turretPivot.add(coreStrip);

      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.24, 0.22), slateMat);
      fin.position.set(0, 0.18, -0.16);
      fin.castShadow = true;
      turretPivot.add(fin);

      turretPivot.add(recoilGroup);
      const barrelOffsets = level === 3 ? [-0.14, 0, 0.14] : [-0.11, 0.11];
      for (const bx of barrelOffsets) {
        const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.056, 0.56, 8), barrelMat);
        barrel.rotation.x = Math.PI / 2;
        barrel.position.set(bx, 0.02, 0.36);
        barrel.castShadow = true;
        recoilGroup.add(barrel);

        const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.07, 8), cyanGlowMat);
        tip.rotation.x = Math.PI / 2;
        tip.position.set(bx, 0.02, 0.62);
        recoilGroup.add(tip);
      }

      if (level >= 3) {
        const halo = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.028, 8, 24), cyanGlowMat);
        halo.rotation.x = Math.PI / 2;
        halo.position.y = 0.32;
        turretPivot.add(halo);
        orbitMesh = halo;
      }
      muzzleOffset.set(0, 0.62, 0.64);
    } else if (type === 'frost') {
      const alabasterMat = new THREE.MeshStandardMaterial({
        color: 0xe2eef2,
        roughness: 0.44,
        metalness: 0.18,
      });
      const tealMat = new THREE.MeshStandardMaterial({
        color: 0x0f766e,
        roughness: 0.38,
        metalness: 0.42,
      });
      const iceMat = new THREE.MeshStandardMaterial({
        color: 0x99f6e4,
        emissive: 0x14b8a6,
        emissiveIntensity: 1.5,
        roughness: 0.12,
        metalness: 0.2,
      });

      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.48, 0.28, 6), alabasterMat);
      base.position.y = 0.14;
      base.castShadow = true;
      base.receiveShadow = true;
      group.add(base);

      const mid = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.34, 0.24, 6), tealMat);
      mid.position.y = 0.38;
      mid.castShadow = true;
      group.add(mid);

      // 3 containment prongs
      for (let i = 0; i < 3; i += 1) {
        const angle = (i / 3) * Math.PI * 2;
        const prong = new THREE.Mesh(
          new THREE.BoxGeometry(0.08, 0.42, 0.1),
          level >= 2 ? brassMat : slateMat,
        );
        prong.position.set(Math.sin(angle) * 0.24, 0.64, Math.cos(angle) * 0.24);
        prong.rotation.y = angle;
        prong.rotation.x = -0.22;
        prong.castShadow = true;
        group.add(prong);
      }

      const crystalGroup = new THREE.Group();
      crystalGroup.position.y = 0.92;
      const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.25, 0), iceMat);
      crystal.scale.set(0.82, 1.48, 0.82);
      crystal.castShadow = true;
      crystalGroup.add(crystal);

      if (level >= 3) {
        const crown = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), iceMat);
        crown.position.y = 0.36;
        crown.scale.set(0.9, 1.2, 0.9);
        crystalGroup.add(crown);
      }

      group.add(crystalGroup);
      crystalMesh = crystalGroup;

      if (level >= 2) {
        const orbit = new THREE.Group();
        orbit.position.y = 0.88;
        const shardCount = level === 3 ? 4 : 3;
        for (let i = 0; i < shardCount; i += 1) {
          const a = (i / shardCount) * Math.PI * 2;
          const shard = new THREE.Mesh(new THREE.OctahedronGeometry(0.085, 0), iceMat);
          shard.position.set(Math.cos(a) * 0.36, 0, Math.sin(a) * 0.36);
          orbit.add(shard);
        }
        group.add(orbit);
        orbitMesh = orbit;
      }

      turretPivot.position.y = 0.92;
      group.add(turretPivot);
      turretPivot.add(recoilGroup);
      muzzleOffset.set(0, 0.94, 0);
    } else {
      // Mortar Cannon (amber / brass)
      const bunkerMat = new THREE.MeshStandardMaterial({
        color: 0x3b3f4a,
        roughness: 0.64,
        metalness: 0.36,
      });
      const amberMat = new THREE.MeshStandardMaterial({
        color: 0xd97706,
        roughness: 0.36,
        metalness: 0.62,
      });
      const emberMat = new THREE.MeshStandardMaterial({
        color: 0xfde047,
        emissive: 0xf97316,
        emissiveIntensity: 1.5,
        roughness: 0.25,
      });

      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.52, 0.32, 6), bunkerMat);
      base.position.y = 0.16;
      base.castShadow = true;
      base.receiveShadow = true;
      group.add(base);

      const trimRing = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.48, 0.08, 6), amberMat);
      trimRing.position.y = 0.32;
      group.add(trimRing);

      turretPivot.position.y = 0.44;
      group.add(turretPivot);

      const yokeLeft = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.32, 0.38), brassMat);
      yokeLeft.position.set(-0.22, 0.14, 0);
      yokeLeft.castShadow = true;
      turretPivot.add(yokeLeft);

      const yokeRight = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.32, 0.38), brassMat);
      yokeRight.position.set(0.22, 0.14, 0);
      yokeRight.castShadow = true;
      turretPivot.add(yokeRight);

      if (level >= 2) {
        const drumGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.24, 10);
        const drumL = new THREE.Mesh(drumGeo, amberMat);
        drumL.rotation.z = Math.PI / 2;
        drumL.position.set(-0.34, 0.1, -0.05);
        drumL.castShadow = true;
        turretPivot.add(drumL);

        const drumR = new THREE.Mesh(drumGeo, amberMat);
        drumR.rotation.z = Math.PI / 2;
        drumR.position.set(0.34, 0.1, -0.05);
        drumR.castShadow = true;
        turretPivot.add(drumR);
      }

      const barrelAngleGroup = new THREE.Group();
      barrelAngleGroup.position.set(0, 0.18, 0);
      barrelAngleGroup.rotation.x = -0.78;
      turretPivot.add(barrelAngleGroup);
      barrelAngleGroup.add(recoilGroup);

      const tube = new THREE.Mesh(
        new THREE.CylinderGeometry(0.17, 0.22, 0.68, 12),
        level === 3 ? brassMat : bunkerMat,
      );
      tube.position.y = 0.26;
      tube.castShadow = true;
      recoilGroup.add(tube);

      const muzzleBand = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.11, 12), amberMat);
      muzzleBand.position.y = 0.56;
      recoilGroup.add(muzzleBand);

      const bore = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.125, 0.04, 12), emberMat);
      bore.position.y = 0.61;
      recoilGroup.add(bore);

      muzzleOffset.set(0, 1.02, 0.34);
    }

    // Small level pips on front of base
    for (let i = 0; i < level; i += 1) {
      const pip = new THREE.Mesh(
        new THREE.SphereGeometry(0.055, 8, 8),
        new THREE.MeshBasicMaterial({ color: level === 3 ? 0xfde047 : 0x7dd3fc }),
      );
      const offset = (i - (level - 1) / 2) * 0.15;
      pip.position.set(offset, 0.14, 0.46);
      group.add(pip);
    }

    return {
      group,
      turretPivot,
      recoilGroup,
      crystalMesh,
      orbitMesh,
      muzzleOffset,
      level,
      type,
      popProgress: 0,
    };
  }

  private createEnemyVisual(kind: EnemyKind): EnemyVisual {
    const group = new THREE.Group();
    const bodyGroup = new THREE.Group();
    group.add(bodyGroup);

    const tintMats: THREE.MeshStandardMaterial[] = [];
    const baseEmissives: THREE.Color[] = [];
    const baseEmissiveIntensities: number[] = [];
    const orbitChildren: THREE.Object3D[] = [];

    const registerMat = (mat: THREE.MeshStandardMaterial) => {
      tintMats.push(mat);
      baseEmissives.push(mat.emissive.clone());
      baseEmissiveIntensities.push(mat.emissiveIntensity);
      return mat;
    };

    let barHeight = 0.85;

    if (kind === 'scout') {
      const hullMat = registerMat(
        new THREE.MeshStandardMaterial({
          color: 0xf43f5e,
          emissive: 0x881337,
          emissiveIntensity: 0.35,
          roughness: 0.34,
          metalness: 0.45,
        }),
      );
      const wingMat = registerMat(
        new THREE.MeshStandardMaterial({
          color: 0xfb923c,
          emissive: 0x7c2d12,
          emissiveIntensity: 0.25,
          roughness: 0.4,
          metalness: 0.4,
        }),
      );

      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.66, 4), hullMat);
      nose.rotation.x = Math.PI / 2;
      nose.position.y = 0.26;
      nose.castShadow = true;
      bodyGroup.add(nose);

      const wings = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.06, 0.24), wingMat);
      wings.position.set(0, 0.24, -0.06);
      wings.castShadow = true;
      bodyGroup.add(wings);

      const thruster = new THREE.Mesh(
        new THREE.SphereGeometry(0.08, 8, 8),
        new THREE.MeshBasicMaterial({ color: 0xfde047 }),
      );
      thruster.position.set(0, 0.25, -0.34);
      bodyGroup.add(thruster);
      barHeight = 0.72;
    } else if (kind === 'swarm') {
      const shardMat = registerMat(
        new THREE.MeshStandardMaterial({
          color: 0xa855f7,
          emissive: 0x581c87,
          emissiveIntensity: 0.45,
          roughness: 0.28,
          metalness: 0.4,
        }),
      );
      const core = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.14, 0),
        new THREE.MeshBasicMaterial({ color: 0xfbbf24 }),
      );
      core.position.y = 0.28;
      bodyGroup.add(core);

      for (let i = 0; i < 3; i += 1) {
        const a = (i / 3) * Math.PI * 2;
        const unit = new THREE.Mesh(new THREE.OctahedronGeometry(0.13, 0), shardMat);
        unit.position.set(Math.cos(a) * 0.22, 0.28 + (i % 2) * 0.08, Math.sin(a) * 0.22);
        unit.castShadow = true;
        bodyGroup.add(unit);
        orbitChildren.push(unit);
      }
      barHeight = 0.68;
    } else if (kind === 'bruiser') {
      const armorMat = registerMat(
        new THREE.MeshStandardMaterial({
          color: 0x293241,
          emissive: 0x1e293b,
          emissiveIntensity: 0.2,
          roughness: 0.46,
          metalness: 0.62,
        }),
      );
      const magmaMat = registerMat(
        new THREE.MeshStandardMaterial({
          color: 0xef4444,
          emissive: 0xdc2626,
          emissiveIntensity: 1.25,
          roughness: 0.25,
        }),
      );

      const hull = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.48, 0.56), armorMat);
      hull.position.y = 0.32;
      hull.castShadow = true;
      bodyGroup.add(hull);

      const visor = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.12, 0.46), magmaMat);
      visor.position.set(0, 0.34, 0.07);
      bodyGroup.add(visor);

      const shoulderL = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.36, 0.44), armorMat);
      shoulderL.position.set(-0.34, 0.34, -0.02);
      shoulderL.castShadow = true;
      bodyGroup.add(shoulderL);

      const shoulderR = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.36, 0.44), armorMat);
      shoulderR.position.set(0.34, 0.34, -0.02);
      shoulderR.castShadow = true;
      bodyGroup.add(shoulderR);
      barHeight = 0.94;
    } else {
      // Citadel Dreadnought Boss
      const obsidianMat = registerMat(
        new THREE.MeshStandardMaterial({
          color: 0x1e2430,
          emissive: 0x3b1313,
          emissiveIntensity: 0.35,
          roughness: 0.36,
          metalness: 0.72,
        }),
      );
      const goldMat = registerMat(
        new THREE.MeshStandardMaterial({
          color: 0xf59e0b,
          emissive: 0xb45309,
          emissiveIntensity: 0.45,
          roughness: 0.26,
          metalness: 0.84,
        }),
      );
      const coreMat = registerMat(
        new THREE.MeshStandardMaterial({
          color: 0xfb923c,
          emissive: 0xf97316,
          emissiveIntensity: 1.7,
          roughness: 0.2,
        }),
      );

      const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.68, 0.78), obsidianMat);
      chassis.position.y = 0.44;
      chassis.castShadow = true;
      bodyGroup.add(chassis);

      const band = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.14, 0.82), coreMat);
      band.position.y = 0.46;
      bodyGroup.add(band);

      const crown = new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 0), goldMat);
      crown.position.y = 0.96;
      crown.castShadow = true;
      bodyGroup.add(crown);
      orbitChildren.push(crown);

      const halo = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.04, 8, 24), goldMat);
      halo.rotation.x = Math.PI / 2;
      halo.position.y = 0.82;
      bodyGroup.add(halo);
      barHeight = 1.38;
    }

    // Slowed frost ring at feet
    const frostRing = new THREE.Mesh(
      this.shockwaveGeo,
      new THREE.MeshBasicMaterial({
        map: this.ringTextureFrost,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    frostRing.rotation.x = -Math.PI / 2;
    frostRing.position.y = 0.06;
    frostRing.scale.setScalar(kind === 'boss' ? 0.66 : 0.42);
    frostRing.visible = false;
    group.add(frostRing);

    // Floating billboarded health bar
    const hpBarGroup = new THREE.Group();
    hpBarGroup.position.y = barHeight;
    const barW = kind === 'boss' ? 0.94 : kind === 'bruiser' ? 0.68 : 0.52;
    const barH = kind === 'boss' ? 0.11 : 0.08;

    const bg = new THREE.Mesh(
      new THREE.PlaneGeometry(barW + 0.05, barH + 0.04),
      new THREE.MeshBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.82 }),
    );
    hpBarGroup.add(bg);

    const hpFillMat = new THREE.MeshBasicMaterial({ color: 0x34d399 });
    const hpFillGeo = new THREE.PlaneGeometry(barW, barH);
    hpFillGeo.translate(barW / 2, 0, 0);
    const hpFill = new THREE.Mesh(hpFillGeo, hpFillMat);
    hpFill.position.set(-barW / 2, 0, 0.005);
    hpBarGroup.add(hpFill);
    group.add(hpBarGroup);

    return {
      group,
      bodyGroup,
      hpBarGroup,
      hpFill,
      hpFillMat,
      frostRing,
      tintMats,
      baseEmissives,
      baseEmissiveIntensities,
      orbitChildren,
    };
  }

  private spawnParticles(
    worldX: number,
    worldY: number,
    worldZ: number,
    colorHex: number,
    count: number,
    speed: number,
    scale = 1,
  ): void {
    for (let i = 0; i < count; i += 1) {
      const mat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: 1,
      });
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.position.set(worldX, worldY, worldZ);
      const s = scale * (0.65 + Math.random() * 0.75);
      mesh.scale.setScalar(s);

      const theta = Math.random() * Math.PI * 2;
      const elev = 0.35 + Math.random() * 0.85;
      const spd = speed * (0.55 + Math.random() * 0.75);

      this.scene.add(mesh);
      this.particles.push({
        mesh,
        vx: Math.cos(theta) * spd,
        vy: elev * spd,
        vz: Math.sin(theta) * spd,
        rx: (Math.random() - 0.5) * 10,
        ry: (Math.random() - 0.5) * 10,
        age: 0,
        life: 0.34 + Math.random() * 0.32,
        startScale: s,
        gravity: 9.2,
      });
    }
  }

  private spawnShockwave(
    worldX: number,
    worldZ: number,
    texture: THREE.CanvasTexture,
    startScale: number,
    endScale: number,
    life: number,
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(this.shockwaveGeo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(worldX, 0.12, worldZ);
    mesh.scale.setScalar(startScale);
    this.scene.add(mesh);

    this.shockwaves.push({
      mesh,
      mat,
      age: 0,
      life,
      startScale,
      endScale,
    });
  }

  private spawnBeam(
    from: THREE.Vector3,
    to: THREE.Vector3,
    colorHex: number,
    life = 0.2,
  ): void {
    const dir = new THREE.Vector3().subVectors(to, from);
    const len = Math.max(0.05, dir.length());
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.88,
    });
    const mesh = new THREE.Mesh(this.beamGeo, mat);
    mesh.position.copy(from).addScaledVector(dir, 0.5);
    mesh.scale.set(1, len, 1);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    this.scene.add(mesh);
    this.beams.push({ mesh, mat, age: 0, life });
  }

  processEvents(events: readonly SimEvent[]): void {
    if (this.disposed) return;
    for (const ev of events) {
      if (ev.type === 'tower_placed') {
        const pos = gridToWorld(ev.col, ev.row);
        this.spawnShockwave(pos.x, pos.z, this.ringTextureCyan, 0.2, 0.9, 0.32);
        this.spawnParticles(pos.x, 0.36, pos.z, TOWER_DEFS[ev.towerType].accentHex, 8, 2.4, 0.9);
      } else if (ev.type === 'tower_upgraded') {
        const pos = gridToWorld(ev.col, ev.row);
        this.spawnShockwave(pos.x, pos.z, this.ringTextureAmber, 0.25, 1.15, 0.38);
        this.spawnParticles(pos.x, 0.6, pos.z, 0xfde047, 12, 3.0, 1.0);
      } else if (ev.type === 'tower_sold') {
        const pos = gridToWorld(ev.col, ev.row);
        this.spawnParticles(pos.x, 0.4, pos.z, 0xfbbf24, 10, 2.6, 0.95);
      } else if (ev.type === 'tower_fired') {
        const visual = this.towerVisuals.get(ev.towerId);
        const pos = simPosToWorld(ev.x, ev.z);
        const muzzle = visual
          ? visual.muzzleOffset
              .clone()
              .applyAxisAngle(new THREE.Vector3(0, 1, 0), visual.turretPivot.rotation.y)
              .add(new THREE.Vector3(pos.x, 0.16, pos.z))
          : new THREE.Vector3(pos.x, 0.85, pos.z);
        const flashColor = ev.towerType === 'mortar' ? 0xfb923c : 0x7dd3fc;
        this.spawnParticles(muzzle.x, muzzle.y, muzzle.z, flashColor, 4, 1.8, 0.85);
      } else if (ev.type === 'frost_pulse') {
        const pos = simPosToWorld(ev.x, ev.z);
        this.spawnShockwave(
          pos.x,
          pos.z,
          this.ringTextureFrost,
          0.3,
          ev.radius * CELL_SIZE * 0.92,
          0.42,
        );
        const origin = new THREE.Vector3(pos.x, 1.1, pos.z);
        for (const t of ev.targets) {
          const tp = simPosToWorld(t.x, t.z);
          this.spawnBeam(origin, new THREE.Vector3(tp.x, 0.35, tp.z), 0x5eead4, 0.24);
          this.spawnParticles(tp.x, 0.35, tp.z, 0x99f6e4, 5, 1.7, 0.75);
        }
      } else if (ev.type === 'mortar_impact') {
        const pos = simPosToWorld(ev.x, ev.z);
        this.spawnShockwave(
          pos.x,
          pos.z,
          this.ringTextureAmber,
          0.25,
          ev.radius * CELL_SIZE,
          0.42,
        );
        this.spawnParticles(pos.x, 0.25, pos.z, 0xf97316, 14, 4.2, 1.25);
        this.spawnParticles(pos.x, 0.32, pos.z, 0xfde047, 8, 3.0, 0.9);
        this.cameraShake = Math.max(this.cameraShake, 0.14);
      } else if (ev.type === 'enemy_killed') {
        const pos = simPosToWorld(ev.x, ev.z);
        const def = ENEMY_DEFS[ev.kind];
        this.spawnParticles(
          pos.x,
          0.32,
          pos.z,
          def.color,
          ev.kind === 'boss' ? 22 : 10,
          ev.kind === 'boss' ? 4.4 : 3.0,
          ev.kind === 'boss' ? 1.4 : 1.0,
        );
      } else if (ev.type === 'nexus_hit') {
        this.nexusHitFlash = 1;
        this.cameraShake = Math.max(this.cameraShake, 0.28);
        const endCell = PATH_CELLS[PATH_CELLS.length - 1];
        const pos = gridToWorld(endCell.col, endCell.row);
        this.spawnParticles(pos.x, 0.9, pos.z, 0xf43f5e, 14, 3.4, 1.1);
      }
    }
  }

  syncAndRender(sim: BastionSim, rawDt: number): void {
    if (this.disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));
    this.visualTime += dt;

    this.syncTowers(sim, dt);
    this.syncEnemies(sim, dt);
    this.syncProjectiles(sim, dt);
    this.syncCursorAndRange(sim, dt);
    this.updateEffects(dt);
    this.updateEnvironment(sim, dt);

    this.renderer.render(this.scene, this.camera);
  }

  private syncTowers(sim: BastionSim, dt: number): void {
    const activeIds = new Set<number>();

    for (const tower of sim.towers) {
      activeIds.add(tower.id);
      let visual = this.towerVisuals.get(tower.id);

      if (!visual || visual.level !== tower.level || visual.type !== tower.type) {
        if (visual) {
          this.scene.remove(visual.group);
          this.disposeVisualGroup(visual.group);
        }
        visual = this.createTowerVisual(tower.type, tower.level);
        const pos = gridToWorld(tower.col, tower.row);
        visual.group.position.set(pos.x, 0.16, pos.z);
        this.scene.add(visual.group);
        this.towerVisuals.set(tower.id, visual);
      }

      if (visual.popProgress < 1) {
        visual.popProgress = Math.min(1, visual.popProgress + dt * 5.2);
        const s = 1 + Math.sin(visual.popProgress * Math.PI) * 0.18 * (1 - visual.popProgress);
        const grow = 0.3 + 0.7 * visual.popProgress;
        visual.group.scale.setScalar(grow * s);
      } else {
        visual.group.scale.setScalar(1);
      }

      this.animateTower(visual, tower, sim.mode === 'title', dt);
    }

    for (const [id, visual] of this.towerVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(visual.group);
        this.disposeVisualGroup(visual.group);
        this.towerVisuals.delete(id);
      }
    }
  }

  private animateTower(visual: TowerVisual, tower: TowerState, attractMode: boolean, dt: number): void {
    const targetYaw = attractMode ? Math.sin(this.visualTime * 0.8 + tower.id) * 0.65 : tower.aimAngle;
    const diff = Math.atan2(
      Math.sin(targetYaw - visual.turretPivot.rotation.y),
      Math.cos(targetYaw - visual.turretPivot.rotation.y),
    );
    visual.turretPivot.rotation.y += diff * Math.min(1, dt * 14);

    if (tower.type === 'pulse') {
      visual.recoilGroup.position.z = -tower.recoil * 0.12;
    } else if (tower.type === 'mortar') {
      visual.recoilGroup.position.y = -tower.recoil * 0.14;
    }

    if (visual.crystalMesh) {
      visual.crystalMesh.rotation.y += dt * (1.8 + tower.recoil * 4.0);
      visual.crystalMesh.position.y = 0.92 + Math.sin(this.visualTime * 3.1 + tower.id) * 0.06;
    }
    if (visual.orbitMesh) {
      visual.orbitMesh.rotation.y -= dt * 2.2;
    }
  }

  private syncEnemies(sim: BastionSim, dt: number): void {
    const activeIds = new Set<number>();

    for (const enemy of sim.enemies) {
      if (!enemy.alive) continue;
      activeIds.add(enemy.id);

      let visual = this.enemyVisuals.get(enemy.id);
      if (!visual) {
        visual = this.createEnemyVisual(enemy.kind);
        this.scene.add(visual.group);
        this.enemyVisuals.set(enemy.id, visual);
      }

      this.updateEnemyVisual(visual, enemy, dt);
    }

    for (const [id, visual] of this.enemyVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(visual.group);
        this.disposeVisualGroup(visual.group);
        this.enemyVisuals.delete(id);
      }
    }
  }

  private disposeVisualGroup(group: THREE.Object3D): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      // shockwaveGeo is shared by all rings/effects, so it must not be disposed here.
      if (obj.geometry !== this.shockwaveGeo) {
        geometries.add(obj.geometry);
      }
      if (Array.isArray(obj.material)) {
        for (const mat of obj.material) {
          materials.add(mat);
        }
      } else {
        materials.add(obj.material as THREE.Material);
      }
    });
    for (const geometry of geometries) {
      geometry.dispose();
    }
    for (const material of materials) {
      material.dispose();
    }
  }

  private updateEnemyVisual(visual: EnemyVisual, enemy: EnemyState, dt: number): void {
    const pos = simPosToWorld(enemy.x, enemy.z);
    const bob =
      enemy.kind === 'swarm'
        ? Math.sin(this.visualTime * 9 + enemy.id) * 0.06
        : enemy.kind === 'scout'
          ? Math.sin(this.visualTime * 7 + enemy.id) * 0.035
          : Math.abs(Math.sin(this.visualTime * 4.5 + enemy.id)) * 0.03;

    visual.group.position.set(pos.x, 0.03 + bob, pos.z);
    visual.bodyGroup.rotation.y = enemy.heading;

    for (let i = 0; i < visual.orbitChildren.length; i += 1) {
      visual.orbitChildren[i].rotation.y += dt * 3.2;
      visual.orbitChildren[i].rotation.x += dt * 1.8;
    }

    const slowed = enemy.slowTimer > 0;
    visual.frostRing.visible = slowed;
    if (slowed) {
      visual.frostRing.rotation.z += dt * 1.8;
    }

    for (let i = 0; i < visual.tintMats.length; i += 1) {
      const mat = visual.tintMats[i];
      const base = visual.baseEmissives[i];
      if (enemy.hitFlash > 0.15) {
        mat.emissive.setHex(0xffffff);
        mat.emissiveIntensity = 0.8 + enemy.hitFlash * 0.8;
      } else if (slowed) {
        mat.emissive.setHex(0x2dd4bf);
        mat.emissiveIntensity = 0.72;
      } else {
        mat.emissive.copy(base);
        mat.emissiveIntensity = visual.baseEmissiveIntensities[i];
      }
    }

    const ratio = Math.max(0.01, Math.min(1, enemy.hp / Math.max(1, enemy.maxHp)));
    visual.hpFill.scale.x = ratio;
    if (ratio > 0.55) {
      visual.hpFillMat.color.setHex(0x34d399);
    } else if (ratio > 0.28) {
      visual.hpFillMat.color.setHex(0xfbbf24);
    } else {
      visual.hpFillMat.color.setHex(0xf43f5e);
    }
    visual.hpBarGroup.quaternion.copy(this.camera.quaternion);
  }

  private syncProjectiles(sim: BastionSim, dt: number): void {
    const activeIds = new Set<number>();

    for (const proj of sim.projectiles) {
      if (!proj.alive) continue;
      activeIds.add(proj.id);

      let mesh = this.projectileVisuals.get(proj.id);
      if (!mesh) {
        mesh = new THREE.Mesh(
          proj.kind === 'mortar' ? this.mortarShellGeo : this.pulseBoltGeo,
          proj.kind === 'mortar' ? this.mortarShellMat : this.pulseBoltMat,
        );
        mesh.castShadow = proj.kind === 'mortar';
        this.scene.add(mesh);
        this.projectileVisuals.set(proj.id, mesh);
      }

      const pos = simPosToWorld(proj.x, proj.z);
      mesh.position.set(pos.x, proj.y, pos.z);

      if (proj.kind === 'pulse') {
        const targetPos = simPosToWorld(proj.targetX, proj.targetZ);
        const yaw = Math.atan2(targetPos.x - pos.x, targetPos.z - pos.z);
        mesh.rotation.set(Math.PI / 2, 0, -yaw);
      } else {
        mesh.rotation.x += dt * 6;
        mesh.rotation.y += dt * 4;
      }
    }

    for (const [id, mesh] of this.projectileVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(mesh);
        this.projectileVisuals.delete(id);
      }
    }
  }

  private syncCursorAndRange(sim: BastionSim, dt: number): void {
    const { col, row } = sim.cursor;
    const targetWorld = gridToWorld(col, row);
    const desired = new THREE.Vector3(targetWorld.x, 0.24, targetWorld.z);
    this.cursorWorldPos.lerp(desired, Math.min(1, dt * 24));
    this.cursorGroup.position.copy(this.cursorWorldPos);

    const pulse = 1 + Math.sin(this.visualTime * 5.2) * 0.035;
    this.cursorGroup.scale.setScalar(pulse);

    const towerAtCursor = sim.getTowerAt(col, row);
    const buildable = sim.canPlaceAt(col, row);
    const selectedDef = TOWER_DEFS[sim.selectedTowerType];
    const canAfford = sim.gold >= selectedDef.cost;

    if (towerAtCursor) {
      this.cursorMat.color.setHex(0x34d399);
    } else if (buildable && canAfford) {
      this.cursorMat.color.setHex(selectedDef.accentHex);
    } else if (buildable) {
      this.cursorMat.color.setHex(0xfbbf24);
    } else {
      this.cursorMat.color.setHex(0xf43f5e);
    }

    // Subtle emissive highlight on the hovered buildable pad
    const nextPadKey = buildable ? `${col},${row}` : null;
    if (this.lastHighlightedPadKey && this.lastHighlightedPadKey !== nextPadKey) {
      const oldMat = this.padMaterials.get(this.lastHighlightedPadKey);
      if (oldMat) {
        oldMat.emissive.setHex(0x000000);
        oldMat.emissiveIntensity = 0;
      }
    }
    if (nextPadKey) {
      const padMat = this.padMaterials.get(nextPadKey);
      if (padMat) {
        padMat.emissive.setHex(selectedDef.accentHex);
        padMat.emissiveIntensity = 0.22;
      }
    }
    this.lastHighlightedPadKey = nextPadKey;

    // Range preview ring for either selected tower or buildable pad under cursor
    const selectedTower = sim.getTowerById(sim.selectedTowerId) ?? towerAtCursor;
    if (selectedTower) {
      const spec = sim.getTowerLevelSpec(selectedTower);
      const tPos = gridToWorld(selectedTower.col, selectedTower.row);
      this.rangeRing.visible = true;
      this.rangeRing.position.set(tPos.x, 0.22, tPos.z);
      this.rangeRing.scale.setScalar(spec.range * CELL_SIZE);
      this.rangeRingMat.map =
        selectedTower.type === 'frost'
          ? this.ringTextureFrost
          : selectedTower.type === 'mortar'
            ? this.ringTextureAmber
            : this.ringTextureCyan;
      this.rangeRingMat.opacity = 0.62;
    } else if (buildable && sim.mode === 'playing') {
      const spec = selectedDef.levels[0];
      this.rangeRing.visible = true;
      this.rangeRing.position.set(targetWorld.x, 0.22, targetWorld.z);
      this.rangeRing.scale.setScalar(spec.range * CELL_SIZE);
      this.rangeRingMat.map =
        sim.selectedTowerType === 'frost'
          ? this.ringTextureFrost
          : sim.selectedTowerType === 'mortar'
            ? this.ringTextureAmber
            : this.ringTextureCyan;
      this.rangeRingMat.opacity = canAfford ? 0.42 : 0.2;
    } else {
      this.rangeRing.visible = false;
    }
  }

  private updateEffects(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i -= 1) {
      const p = this.particles[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.scene.remove(p.mesh);
        (p.mesh.material as THREE.Material).dispose();
        this.particles.splice(i, 1);
        continue;
      }
      const progress = p.age / p.life;
      p.vy -= p.gravity * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y = Math.max(0.06, p.mesh.position.y + p.vy * dt);
      p.mesh.position.z += p.vz * dt;
      p.mesh.rotation.x += p.rx * dt;
      p.mesh.rotation.y += p.ry * dt;
      p.mesh.scale.setScalar(p.startScale * (1 - progress * 0.8));
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = 1 - progress;
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i -= 1) {
      const sw = this.shockwaves[i];
      sw.age += dt;
      if (sw.age >= sw.life) {
        this.scene.remove(sw.mesh);
        sw.mat.dispose();
        this.shockwaves.splice(i, 1);
        continue;
      }
      const t = sw.age / sw.life;
      const eased = 1 - (1 - t) * (1 - t);
      const scale = sw.startScale + (sw.endScale - sw.startScale) * eased;
      sw.mesh.scale.setScalar(scale);
      sw.mat.opacity = 0.85 * (1 - t);
    }

    for (let i = this.beams.length - 1; i >= 0; i -= 1) {
      const b = this.beams[i];
      b.age += dt;
      if (b.age >= b.life) {
        this.scene.remove(b.mesh);
        b.mat.dispose();
        this.beams.splice(i, 1);
        continue;
      }
      const t = b.age / b.life;
      b.mat.opacity = 0.88 * (1 - t);
    }
  }

  private updateEnvironment(sim: BastionSim, dt: number): void {
    // Animate directional glowing chevrons flowing toward the Nexus
    for (const node of this.chevrons) {
      const wave = 0.5 + 0.5 * Math.sin(this.visualTime * 3.6 - node.phase);
      node.mat.opacity = 0.24 + wave * 0.62;
    }

    // Animate Spawn Portal ring
    this.portalRing.rotation.x += dt * 1.4;
    this.portalRing.scale.setScalar(1 + Math.sin(this.visualTime * 3.2) * 0.05);

    // Animate Core Crystal Nexus
    this.nexusCrystal.rotation.y += dt * 1.35;
    this.nexusCrystal.position.y = 0.96 + Math.sin(this.visualTime * 2.5) * 0.09;
    this.nexusRingA.rotation.x = Math.PI * 0.35 + Math.sin(this.visualTime * 1.2) * 0.25;
    this.nexusRingA.rotation.y += dt * 1.1;
    this.nexusRingB.rotation.z += dt * 1.65;
    this.nexusRingB.rotation.x = Math.PI * 0.55;

    if (this.nexusHitFlash > 0) {
      this.nexusHitFlash = Math.max(0, this.nexusHitFlash - dt * 2.5);
      this.nexusLight.color.setHex(0xf43f5e);
      this.nexusLight.intensity = 4.6;
    } else {
      this.nexusLight.color.setHex(0x38bdf8);
      this.nexusLight.intensity = 2.9 + Math.sin(this.visualTime * 3.0) * 0.45;
    }

    // Gentle floating sunlit dust motes
    this.ambientMotes.rotation.y = this.visualTime * 0.03;

    // Gentle attract orbit on title screen; crisp tactical lock during play
    const swayX = sim.mode === 'title' ? Math.sin(this.visualTime * 0.36) * 0.85 : 0;
    const swayZ = sim.mode === 'title' ? Math.cos(this.visualTime * 0.28) * 0.35 : 0;

    if (this.cameraShake > 0) {
      this.cameraShake = Math.max(0, this.cameraShake - dt * 1.4);
    }
    const shakeX = this.cameraShake > 0 ? (Math.random() - 0.5) * this.cameraShake : 0;
    const shakeY = this.cameraShake > 0 ? (Math.random() - 0.5) * this.cameraShake * 0.7 : 0;

    this.camera.position.set(
      this.cameraBasePos.x + swayX + shakeX,
      this.cameraBasePos.y + shakeY,
      this.cameraBasePos.z + swayZ,
    );
    this.camera.lookAt(this.cameraLookAt);
  }

  pickCellFromClient(clientX: number, clientY: number): GridCoord | null {
    if (this.disposed) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.boardPlane, hit)) {
      return null;
    }
    return worldToGrid(hit.x, hit.z);
  }

  resize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    const aspect = width / height;

    this.camera.aspect = aspect;
    // Dynamically frame the 12x8 board cleanly for widescreen desktop AND narrow mobile
    const scaleFactor = aspect < 1.35 ? 1.35 / aspect : 1.0;
    this.cameraBasePos.set(0, 16.3 * scaleFactor, 13.8 * scaleFactor);
    this.cameraLookAt.set(0, -0.3, 0.72);
    // Push the far plane out with the zoomed-out camera so the far edge of the board is not clipped.
    this.camera.far = Math.max(90, this.cameraBasePos.distanceTo(this.cameraLookAt) + 20);
    this.camera.updateProjectionMatrix();

    this.renderer.setPixelRatio(clampPixelRatio(window.devicePixelRatio, this.renderTier));
    this.renderer.setSize(width, height, false);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    disposeSceneResources(this.scene, {
      geometries: [
        this.particleGeo,
        this.shockwaveGeo,
        this.beamGeo,
        this.pulseBoltGeo,
        this.mortarShellGeo,
      ],
      materials: [
        this.pulseBoltMat,
        this.mortarShellMat,
        this.cursorMat,
        this.rangeRingMat,
        ...this.padMaterials.values(),
      ],
      textures: [
        this.ringTextureCyan,
        this.ringTextureAmber,
        this.ringTextureFrost,
      ],
    });

    this.towerVisuals.clear();
    this.enemyVisuals.clear();
    this.projectileVisuals.clear();
    this.particles.length = 0;
    this.shockwaves.length = 0;
    this.beams.length = 0;
    this.chevrons.length = 0;
    this.padMaterials.clear();
    this.lastHighlightedPadKey = null;

    releaseWebGLRenderer(this.renderer);
  }
}
