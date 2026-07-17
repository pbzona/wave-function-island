import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BUILDING_FLOOR_HEIGHT, compileArchitecture, orientGableFootprint } from '../world/architecture';
import { hashCoordinates, hashUnit } from '../world/random';
import {
  BASE_LAND_HEIGHT,
  CELL_SIZE,
  CellRole,
  ROLE_LABELS,
  TerrainType,
  TERRAIN_LEVEL_HEIGHT,
  cellIndex,
  seedFloors,
  type SeedKind,
  type SemanticSeed,
  type ToolKind,
  type WfcTraceEvent,
  type WorldIntent,
  type WorldSnapshot,
} from '../world/types';

const TAU = Math.PI * 2;
const WALL_COLORS = [0xf6dfb5, 0xed9a79, 0xb9d9b9, 0xf4cfc3, 0xdfbd75, 0xd8d0b8];
const ROOF_COLORS = [0xc74f46, 0xd2763f, 0x3f7778, 0x74506c, 0xb65d4d];
const LEAF_COLORS = [0x4f8b5d, 0x699f63, 0x3f7760, 0x86aa60];
const TOOL_COLORS: Record<SeedKind, number> = {
  home: 0xf2a06f,
  market: 0xf3c95b,
  harbor: 0x4ca7b0,
  tower: 0x8b6f9e,
};

const ROLE_COLORS: Record<CellRole, number> = {
  [CellRole.Water]: 0x54bfc3,
  [CellRole.Open]: 0xb9d97c,
  [CellRole.Garden]: 0x75bd72,
  [CellRole.Trees]: 0x387f5a,
  [CellRole.Rock]: 0x858779,
  [CellRole.Path]: 0xe1c48a,
  [CellRole.Plaza]: 0xf1ac72,
  [CellRole.Home]: 0xf2d8a3,
  [CellRole.Shop]: 0xe97f6f,
  [CellRole.Warehouse]: 0xb78362,
  [CellRole.Dock]: 0x5ca6ad,
};

const CARDINAL_DIRECTIONS = [
  { x: 0, z: 1 },
  { x: 1, z: 0 },
  { x: 0, z: -1 },
  { x: -1, z: 0 },
] as const;

interface InstanceSpec {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  rx?: number;
  ry?: number;
  rz?: number;
  color?: number;
}

interface ModuleBuckets {
  bodies: InstanceSpec[];
  gableRoofs: InstanceSpec[];
  hipRoofs: InstanceSpec[];
  towerBodies: InstanceSpec[];
  towerRoofs: InstanceSpec[];
  windows: InstanceSpec[];
  wood: InstanceSpec[];
  awnings: InstanceSpec[];
  trunks: InstanceSpec[];
  leaves: InstanceSpec[];
  rocks: InstanceSpec[];
  shadows: InstanceSpec[];
  flags: InstanceSpec[];
}

export interface InspectStatus {
  current: number;
  total: number;
  playing: boolean;
  event?: WfcTraceEvent;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function createGableGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const vertices = new Float32Array([
    -0.5, -0.5, -0.5, 0, 0.5, -0.5, 0.5, -0.5, -0.5,
    0.5, -0.5, 0.5, 0, 0.5, 0.5, -0.5, -0.5, 0.5,
    -0.5, -0.5, -0.5, -0.5, -0.5, 0.5, 0, 0.5, 0.5,
    -0.5, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5, -0.5,
    0.5, -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5,
    0.5, -0.5, -0.5, 0, 0.5, 0.5, 0.5, -0.5, 0.5,
    -0.5, -0.5, 0.5, -0.5, -0.5, -0.5, 0.5, -0.5, -0.5,
    -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5,
  ]);
  geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function createHipGeometry(): THREE.ConeGeometry {
  const geometry = new THREE.ConeGeometry(0.707, 1, 4);
  geometry.rotateY(Math.PI * 0.25);
  return geometry;
}

function rotateOffset(x: number, z: number, rotation: number): { x: number; z: number } {
  const angle = rotation * Math.PI * 0.5;
  return {
    x: x * Math.cos(angle) + z * Math.sin(angle),
    z: -x * Math.sin(angle) + z * Math.cos(angle),
  };
}

function createBuckets(): ModuleBuckets {
  return {
    bodies: [],
    gableRoofs: [],
    hipRoofs: [],
    towerBodies: [],
    towerRoofs: [],
    windows: [],
    wood: [],
    awnings: [],
    trunks: [],
    leaves: [],
    rocks: [],
    shadows: [],
    flags: [],
  };
}

function stackBodyHeight(kind: SeedKind, floors: number): number {
  if (kind === 'tower') return 1.18 + (floors - 1) * 0.68;
  return floors * 0.72 + (kind === 'home' ? 0.16 : 0.06);
}

function roleBuildingKind(role: CellRole): SeedKind | undefined {
  if (role === CellRole.Home) return 'home';
  if (role === CellRole.Shop) return 'market';
  if (role === CellRole.Warehouse) return 'harbor';
  return undefined;
}

export class IslandRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.OrthographicCamera;
  readonly controls: OrbitControls;
  onInspectStatus?: (status: InspectStatus) => void;

  private readonly scene = new THREE.Scene();
  private readonly worldGroup = new THREE.Group();
  private readonly settlementGroup = new THREE.Group();
  private readonly inspectGroup = new THREE.Group();
  private readonly cursorGroup = new THREE.Group();
  private readonly ghostModel = new THREE.Group();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();

  private readonly boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  private readonly gableGeometry = createGableGeometry();
  private readonly hipGeometry = createHipGeometry();
  private readonly towerGeometry = new THREE.CylinderGeometry(0.5, 0.56, 1, 9);
  private readonly towerRoofGeometry = new THREE.ConeGeometry(0.62, 1, 9);
  private readonly trunkGeometry = new THREE.CylinderGeometry(0.5, 0.58, 1, 6);
  private readonly leafGeometry = new THREE.IcosahedronGeometry(0.5, 1);
  private readonly rockGeometry = new THREE.DodecahedronGeometry(0.5, 0);
  private readonly shadowGeometry = new THREE.CircleGeometry(0.5, 20);
  private readonly ringGeometry = new THREE.TorusGeometry(CELL_SIZE * 0.46, 0.035, 8, 32);

  private readonly terrainMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    roughness: 0.96,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  private readonly moduleMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true });
  private readonly roofMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.94, flatShading: true });
  private readonly windowMaterial = new THREE.MeshStandardMaterial({ color: 0x315a62, roughness: 0.35, metalness: 0.05 });
  private readonly pathMaterial = new THREE.MeshStandardMaterial({ color: 0xe0c58c, roughness: 1 });
  private readonly woodMaterial = new THREE.MeshStandardMaterial({ color: 0x8e694c, roughness: 1 });
  private readonly shadowMaterial = new THREE.MeshBasicMaterial({ color: 0x244e48, transparent: true, opacity: 0.16, depthWrite: false });
  private readonly inspectMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.72, depthWrite: false });
  private readonly pickMaterial = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });
  private readonly cursorMaterial = new THREE.MeshBasicMaterial({ color: TOOL_COLORS.home, transparent: true, opacity: 0.78, depthWrite: false });
  private readonly ghostMaterial = new THREE.MeshBasicMaterial({ color: TOOL_COLORS.home, transparent: true, opacity: 0.34, depthWrite: false });
  private readonly ghostRoofMaterial = new THREE.MeshBasicMaterial({ color: ROOF_COLORS[0], transparent: true, opacity: 0.42, depthWrite: false });

  private waterMaterial: THREE.ShaderMaterial;
  private terrainMesh?: THREE.Mesh;
  private buildingPickMesh?: THREE.InstancedMesh;
  private inspectMesh?: THREE.InstancedMesh;
  private cursorRing: THREE.Mesh;
  private world?: WorldSnapshot;
  private intent?: WorldIntent;
  private buildingPickCells: Array<{ x: number; z: number }> = [];
  private inspectCells: number[] = [];
  private inspectProgress = 0;
  private inspectPlaying = true;
  private inspectEnabled = false;
  private lastInspectAdvance = 0;
  private revealStartedAt = 0;
  private ghostSignature = '';
  private animationFrame = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));

    this.camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 180);
    this.camera.position.set(12.5, 14.5, 17.5);
    this.camera.lookAt(0, 0.5, 0);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enablePan = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.minPolarAngle = 0.52;
    this.controls.maxPolarAngle = 1.18;
    this.controls.minZoom = 0.64;
    this.controls.maxZoom = 2.25;
    this.controls.target.set(0, 0.45, 0);
    this.controls.zoomToCursor = true;

    this.scene.background = new THREE.Color(0x91d8d2);
    this.scene.fog = new THREE.FogExp2(0x91d8d2, 0.018);
    this.scene.add(new THREE.HemisphereLight(0xfff2d2, 0x397a78, 2.6));
    const sunlight = new THREE.DirectionalLight(0xffe5b0, 3.25);
    sunlight.position.set(-9, 16, 8);
    this.scene.add(sunlight);
    const fill = new THREE.DirectionalLight(0x8edfe3, 0.8);
    fill.position.set(12, 7, -10);
    this.scene.add(fill);

    const seabed = new THREE.Mesh(
      new THREE.PlaneGeometry(120, 120),
      new THREE.MeshBasicMaterial({ color: 0x52b4b7 }),
    );
    seabed.rotation.x = -Math.PI * 0.5;
    seabed.position.y = -0.42;
    this.scene.add(seabed);

    const water = this.createWater();
    this.waterMaterial = water.material as THREE.ShaderMaterial;
    this.scene.add(water);

    this.worldGroup.add(this.settlementGroup);
    this.scene.add(this.worldGroup, this.inspectGroup, this.cursorGroup);
    this.inspectGroup.visible = false;
    this.cursorGroup.visible = false;

    this.cursorRing = new THREE.Mesh(this.ringGeometry, this.cursorMaterial);
    this.cursorRing.rotation.x = Math.PI * 0.5;
    this.cursorRing.renderOrder = 12;
    this.cursorGroup.add(this.cursorRing, this.ghostModel);

    this.resize();
    window.addEventListener('resize', this.resize);
    this.animationFrame = requestAnimationFrame(this.renderFrame);
  }

  private readonly resize = (): void => {
    const width = Math.max(this.canvas.clientWidth, 1);
    const height = Math.max(this.canvas.clientHeight, 1);
    const aspect = width / height;
    const baseViewHeight = clamp(19 - Math.min(width, height) / 180, 14.5, 18.5);
    const viewHeight = Math.max(baseViewHeight, 21 / aspect);
    this.camera.left = (-viewHeight * aspect) / 2;
    this.camera.right = (viewHeight * aspect) / 2;
    this.camera.top = viewHeight / 2;
    this.camera.bottom = -viewHeight / 2;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, width < 700 ? 1.45 : 1.75));
  };

  private createWater(): THREE.Mesh {
    const geometry = new THREE.PlaneGeometry(120, 120, 72, 72);
    geometry.rotateX(-Math.PI * 0.5);
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: true,
      uniforms: { uTime: { value: 0 } },
      vertexShader: `
        uniform float uTime;
        varying vec3 vWorldPosition;
        varying float vWave;
        void main() {
          vec3 transformed = position;
          float wave = sin((position.x + position.z) * 0.34 + uTime * 0.85) * 0.027;
          wave += sin(position.x * 0.19 - position.z * 0.27 - uTime * 0.58) * 0.018;
          transformed.y += wave;
          vec4 worldPosition = modelMatrix * vec4(transformed, 1.0);
          vWorldPosition = worldPosition.xyz;
          vWave = wave;
          gl_Position = projectionMatrix * viewMatrix * worldPosition;
        }
      `,
      fragmentShader: `
        varying vec3 vWorldPosition;
        varying float vWave;
        void main() {
          float broad = sin(vWorldPosition.x * 0.13 + vWorldPosition.z * 0.17) * 0.5 + 0.5;
          float glint = smoothstep(0.025, 0.046, vWave);
          vec3 deep = vec3(0.18, 0.61, 0.65);
          vec3 light = vec3(0.34, 0.78, 0.77);
          vec3 color = mix(deep, light, broad * 0.38 + glint * 0.24);
          gl_FragColor = vec4(color, 0.94);
        }
      `,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.y = 0;
    mesh.renderOrder = -2;
    return mesh;
  }

  setWorld(world: WorldSnapshot, intent: WorldIntent): void {
    const revealWholeIsland = !this.world || this.world.worldSeed !== world.worldSeed;
    this.world = world;
    this.intent = intent;
    if (this.terrainMesh) {
      this.worldGroup.remove(this.terrainMesh);
      this.terrainMesh.geometry.dispose();
    }
    this.terrainMesh = this.createTerrainMesh(world);
    this.worldGroup.add(this.terrainMesh);
    this.clearGroup(this.settlementGroup);
    this.buildPaths(world, intent);
    this.buildSettlement(world, intent);
    this.buildPicking(world, intent);
    this.buildInspectOverlay(world);
    this.revealStartedAt = revealWholeIsland ? performance.now() : 0;
    this.worldGroup.position.y = revealWholeIsland ? -0.08 : 0;
    if (this.inspectEnabled) this.restartInspect();
  }

  private clearGroup(group: THREE.Group): void {
    for (const child of [...group.children]) {
      child.traverse((descendant) => {
        if (descendant instanceof THREE.InstancedMesh) descendant.dispose();
      });
      group.remove(child);
    }
  }

  private cellPosition(x: number, z: number, world: WorldSnapshot): { x: number; z: number } {
    return {
      x: (x - (world.width - 1) / 2) * CELL_SIZE,
      z: (z - (world.height - 1) / 2) * CELL_SIZE,
    };
  }

  private vertexPosition(vx: number, vz: number, world: WorldSnapshot): { x: number; z: number } {
    const jitterX = (hashUnit(vx, vz, world.worldSeed ^ 0x18ac53) - 0.5) * CELL_SIZE * 0.14;
    const jitterZ = (hashUnit(vx, vz, world.worldSeed ^ 0x94f20d) - 0.5) * CELL_SIZE * 0.14;
    return {
      x: (vx - world.width / 2) * CELL_SIZE + jitterX,
      z: (vz - world.height / 2) * CELL_SIZE + jitterZ,
    };
  }

  private createTerrainMesh(world: WorldSnapshot): THREE.Mesh {
    const positions: number[] = [];
    const colors: number[] = [];
    const topBases: Record<TerrainType, THREE.Color> = {
      [TerrainType.Water]: new THREE.Color(0x4baeb3),
      [TerrainType.Beach]: new THREE.Color(0xd9bb75),
      [TerrainType.Grass]: new THREE.Color(0x78a95f),
      [TerrainType.Rock]: new THREE.Color(0x8b897a),
    };
    const sideBases: Record<TerrainType, THREE.Color> = {
      [TerrainType.Water]: new THREE.Color(0x3d8d93),
      [TerrainType.Beach]: new THREE.Color(0x9c7954),
      [TerrainType.Grass]: new THREE.Color(0x557753),
      [TerrainType.Rock]: new THREE.Color(0x66675f),
    };

    const pushTriangle = (
      a: { x: number; y: number; z: number },
      b: { x: number; y: number; z: number },
      c: { x: number; y: number; z: number },
      color: THREE.Color,
    ): void => {
      for (const point of [a, b, c]) {
        positions.push(point.x, point.y, point.z);
        colors.push(color.r, color.g, color.b);
      }
    };

    for (let z = 0; z < world.height; z += 1) {
      for (let x = 0; x < world.width; x += 1) {
        const index = cellIndex(x, z, world.width);
        if (!world.land[index]) continue;
        const elevation = world.heights[index];
        const northWest = this.vertexPosition(x, z, world);
        const northEast = this.vertexPosition(x + 1, z, world);
        const southEast = this.vertexPosition(x + 1, z + 1, world);
        const southWest = this.vertexPosition(x, z + 1, world);
        const corners = [northWest, northEast, southEast, southWest].map((point) => ({ ...point, y: elevation }));
        const terrain = world.terrain[index] as TerrainType;
        const topColor = topBases[terrain].clone().offsetHSL(
          (hashUnit(x, z, world.worldSeed ^ 55) - 0.5) * 0.018,
          0,
          (hashUnit(x, z, world.worldSeed ^ 99) - 0.5) * 0.07,
        );
        pushTriangle(corners[0], corners[3], corners[2], topColor);
        pushTriangle(corners[0], corners[2], corners[1], topColor);

        const edges = [
          { direction: CARDINAL_DIRECTIONS[2], a: 0, b: 1 },
          { direction: CARDINAL_DIRECTIONS[1], a: 1, b: 2 },
          { direction: CARDINAL_DIRECTIONS[0], a: 2, b: 3 },
          { direction: CARDINAL_DIRECTIONS[3], a: 3, b: 0 },
        ];
        for (const edge of edges) {
          const nx = x + edge.direction.x;
          const nz = z + edge.direction.z;
          const inBounds = nx >= 0 && nz >= 0 && nx < world.width && nz < world.height;
          const neighbor = inBounds ? cellIndex(nx, nz, world.width) : -1;
          const neighborHeight = neighbor >= 0 && world.land[neighbor] ? world.heights[neighbor] : 0.02;
          if (neighborHeight >= elevation - 0.015) continue;
          const a = corners[edge.a];
          const b = corners[edge.b];
          const currentLevel = world.terrainLevels[index];
          const neighborLevel = neighbor >= 0 && world.land[neighbor] ? world.terrainLevels[neighbor] : -1;
          const breaks: number[] = [neighborHeight];
          if (neighborLevel < 0 && BASE_LAND_HEIGHT > neighborHeight) breaks.push(BASE_LAND_HEIGHT);
          for (let level = Math.max(1, neighborLevel + 1); level <= currentLevel; level += 1) {
            breaks.push(BASE_LAND_HEIGHT + level * TERRAIN_LEVEL_HEIGHT);
          }
          if (breaks[breaks.length - 1] < elevation - 0.001) breaks.push(elevation);
          for (let segment = 0; segment < breaks.length - 1; segment += 1) {
            const bottom = breaks[segment];
            const top = breaks[segment + 1];
            const topA = { x: a.x, y: top, z: a.z };
            const topB = { x: b.x, y: top, z: b.z };
            const bottomA = { x: a.x, y: bottom, z: a.z };
            const bottomB = { x: b.x, y: bottom, z: b.z };
            const sideTerrain = currentLevel > Math.max(neighborLevel, 0) ? TerrainType.Rock : terrain;
            const sideColor = sideBases[sideTerrain].clone().offsetHSL(
              0,
              0,
              (hashUnit(x, z, world.worldSeed ^ edge.a ^ segment * 97) - 0.5) * 0.08,
            );
            pushTriangle(topA, bottomA, bottomB, sideColor);
            pushTriangle(topA, bottomB, topB, sideColor);
          }
        }
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, this.terrainMaterial);
    mesh.renderOrder = 1;
    return mesh;
  }

  private createInstances(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    items: readonly InstanceSpec[],
    group = this.settlementGroup,
  ): THREE.InstancedMesh | undefined {
    if (items.length === 0) return undefined;
    const mesh = new THREE.InstancedMesh(geometry, material, items.length);
    const hasInstanceColors = items.some((item) => item.color !== undefined);
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      this.dummy.position.set(item.x, item.y, item.z);
      this.dummy.rotation.set(item.rx ?? 0, item.ry ?? 0, item.rz ?? 0);
      this.dummy.scale.set(item.sx, item.sy, item.sz);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(index, this.dummy.matrix);
      if (hasInstanceColors) mesh.setColorAt(index, this.color.setHex(item.color ?? 0xffffff));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.frustumCulled = false;
    group.add(mesh);
    return mesh;
  }

  private buildPaths(world: WorldSnapshot, intent: WorldIntent): void {
    const items: InstanceSpec[] = [];
    const seedCells = new Set(intent.seeds.map((seed) => cellIndex(seed.x, seed.z, world.width)));
    const connects = (x: number, z: number): boolean => {
      if (x < 0 || z < 0 || x >= world.width || z >= world.height) return false;
      const index = cellIndex(x, z, world.width);
      return seedCells.has(index) || world.roles[index] === CellRole.Path || world.roles[index] === CellRole.Plaza;
    };

    for (let z = 0; z < world.height; z += 1) {
      for (let x = 0; x < world.width; x += 1) {
        const index = cellIndex(x, z, world.width);
        if (!world.land[index]) continue;
        const position = this.cellPosition(x, z, world);
        const elevation = world.heights[index] + 0.025;
        if (world.roles[index] === CellRole.Plaza) {
          items.push({ x: position.x, y: elevation, z: position.z, sx: CELL_SIZE * 0.86, sy: 0.045, sz: CELL_SIZE * 0.86 });
          continue;
        }
        if (world.roles[index] !== CellRole.Path) continue;
        items.push({ x: position.x, y: elevation, z: position.z, sx: CELL_SIZE * 0.43, sy: 0.045, sz: CELL_SIZE * 0.43 });
        for (const direction of CARDINAL_DIRECTIONS) {
          if (!connects(x + direction.x, z + direction.z)) continue;
          const horizontal = direction.x !== 0;
          items.push({
            x: position.x + direction.x * CELL_SIZE * 0.31,
            y: elevation,
            z: position.z + direction.z * CELL_SIZE * 0.31,
            sx: horizontal ? CELL_SIZE * 0.66 : CELL_SIZE * 0.28,
            sy: 0.045,
            sz: horizontal ? CELL_SIZE * 0.28 : CELL_SIZE * 0.66,
          });
        }
      }
    }
    this.createInstances(this.boxGeometry, this.pathMaterial, items);
  }

  private buildSettlement(world: WorldSnapshot, intent: WorldIntent): void {
    const modules = createBuckets();
    const architecture = compileArchitecture(world, intent);
    const occupiedCells = new Set(architecture.stacks.map((stack) => stack.cell));
    const componentSizes = new Map(architecture.components.map((component) => [component.id, component.stacks.length]));
    const componentColors = new Map(
      architecture.components.map((component) => [
        component.id,
        WALL_COLORS[hashCoordinates(component.id, world.worldSeed, 0x61a7) % WALL_COLORS.length],
      ]),
    );

    for (const stack of architecture.stacks) {
      const position = this.cellPosition(stack.x, stack.z, world);
      const ground = world.heights[stack.cell];
      const bodyHeight = stack.floors * BUILDING_FLOOR_HEIGHT;
      const componentSize = componentSizes.get(stack.componentId) ?? 1;
      const color = stack.kind === 'tower' ? 0xd5caa9 : componentColors.get(stack.componentId) ?? WALL_COLORS[0];
      const inset = CELL_SIZE * 0.1;
      const cliffSouth = Number((stack.terrainInsetMask & (1 << 0)) !== 0);
      const cliffEast = Number((stack.terrainInsetMask & (1 << 1)) !== 0);
      const cliffNorth = Number((stack.terrainInsetMask & (1 << 2)) !== 0);
      const cliffWest = Number((stack.terrainInsetMask & (1 << 3)) !== 0);
      modules.shadows.push({
        x: position.x,
        y: ground + 0.012,
        z: position.z,
        sx: CELL_SIZE * 0.86,
        sy: CELL_SIZE * 0.86,
        sz: 1,
        rx: -Math.PI * 0.5,
      });
      const body = {
        x: position.x + (cliffWest - cliffEast) * inset * 0.5,
        y: ground + bodyHeight / 2,
        z: position.z + (cliffNorth - cliffSouth) * inset * 0.5,
        sx: CELL_SIZE - (cliffEast + cliffWest) * inset,
        sy: bodyHeight,
        sz: CELL_SIZE - (cliffSouth + cliffNorth) * inset,
        color,
      };
      if (stack.kind === 'tower' && componentSize === 1) modules.towerBodies.push(body);
      else modules.bodies.push(body);
    }

    for (const roof of architecture.roofs) {
      const start = this.cellPosition(roof.x, roof.z, world);
      const roofInset = CELL_SIZE * 0.11;
      const cliffSouth = Number((roof.terrainInsetMask & (1 << 0)) !== 0);
      const cliffEast = Number((roof.terrainInsetMask & (1 << 1)) !== 0);
      const cliffNorth = Number((roof.terrainInsetMask & (1 << 2)) !== 0);
      const cliffWest = Number((roof.terrainInsetMask & (1 << 3)) !== 0);
      const centerX = start.x + (roof.width - 1) * CELL_SIZE * 0.5 + (cliffWest - cliffEast) * roofInset * 0.5;
      const centerZ = start.z + (roof.depth - 1) * CELL_SIZE * 0.5 + (cliffNorth - cliffSouth) * roofInset * 0.5;
      const roofWorldWidth = roof.width * CELL_SIZE * 0.98 - (cliffEast + cliffWest) * roofInset;
      const roofWorldDepth = roof.depth * CELL_SIZE * 0.98 - (cliffSouth + cliffNorth) * roofInset;
      const ground = world.heights[roof.cells[0]];
      const top = ground + roof.floors * BUILDING_FLOOR_HEIGHT;
      const roofHeight = roof.kind === 'tower' ? 0.72 : roof.kind === 'market' ? 0.46 : 0.4;
      const roofColor = roof.kind === 'harbor'
        ? 0x46797a
        : roof.kind === 'market'
          ? 0xc9564d
          : roof.kind === 'tower'
            ? 0x76516e
            : ROOF_COLORS[hashCoordinates(roof.componentId, roof.floors, world.worldSeed) % ROOF_COLORS.length];
      if (roof.kind === 'tower') {
        modules.towerRoofs.push({
          x: centerX,
          y: top + roofHeight / 2,
          z: centerZ,
          sx: roofWorldWidth * 0.82,
          sy: roofHeight,
          sz: roofWorldDepth * 0.82,
          color: roofColor,
        });
      } else if (
        (roof.kind === 'market' && roof.width === 1 && roof.depth === 1)
        || (roof.kind !== 'market' && roof.width === roof.depth && roof.width > 1 && roof.width <= 2)
      ) {
        modules.hipRoofs.push({
          x: centerX,
          y: top + roofHeight / 2,
          z: centerZ,
          sx: roofWorldWidth,
          sy: roofHeight,
          sz: roofWorldDepth,
          color: roofColor,
        });
      } else {
        const footprint = orientGableFootprint(roofWorldWidth, roofWorldDepth);
        modules.gableRoofs.push({
          x: centerX,
          y: top + roofHeight / 2,
          z: centerZ,
          sx: footprint.localWidth,
          sy: roofHeight,
          sz: footprint.localDepth,
          ry: footprint.quarterTurns * Math.PI * 0.5,
          color: roofColor,
        });
      }
      if (roof.kind === 'home' && roof.cells.length === 1) {
        modules.bodies.push({
          x: centerX + CELL_SIZE * 0.24,
          y: top + roofHeight * 0.75,
          z: centerZ,
          sx: 0.13,
          sy: 0.5,
          sz: 0.15,
          color: 0x8a5d49,
        });
      }
    }

    for (const wall of architecture.walls) {
      const stack = architecture.stacks[wall.stack];
      const direction = CARDINAL_DIRECTIONS[wall.direction];
      const tangent = { x: direction.z, z: -direction.x };
      const position = this.cellPosition(stack.x, stack.z, world);
      const ground = world.heights[stack.cell];
      const angle = wall.direction * Math.PI * 0.5;
      const faceX = position.x + direction.x * CELL_SIZE * 0.508;
      const faceZ = position.z + direction.z * CELL_SIZE * 0.508;
      const floorY = ground + wall.floor * BUILDING_FLOOR_HEIGHT;
      const isEntrance = wall.floor === 0 && wall.direction === stack.frontDirection;
      if (isEntrance) {
        const doorWidth = stack.kind === 'harbor' ? 0.38 : stack.kind === 'market' ? 0.28 : 0.2;
        modules.wood.push({ x: faceX, y: floorY + 0.23, z: faceZ, sx: doorWidth, sy: 0.46, sz: 0.055, ry: angle, color: 0x73503d });
        if (stack.kind === 'market') {
          modules.awnings.push({
            x: faceX + direction.x * 0.11,
            y: floorY + 0.55,
            z: faceZ + direction.z * 0.11,
            sx: CELL_SIZE * 0.76,
            sy: 0.08,
            sz: 0.26,
            ry: angle,
            color: TOOL_COLORS.market,
          });
        }
      }
      const windowCount = stack.kind === 'tower' ? 1 : 2;
      for (let window = 0; window < windowCount; window += 1) {
        if (isEntrance && windowCount === 1) continue;
        const offset = windowCount === 1 ? 0 : (window === 0 ? -1 : 1) * CELL_SIZE * 0.22;
        modules.windows.push({
          x: faceX + tangent.x * offset,
          y: floorY + (stack.kind === 'tower' ? 0.42 : 0.46),
          z: faceZ + tangent.z * offset,
          sx: stack.kind === 'tower' ? 0.13 : 0.17,
          sy: stack.kind === 'tower' ? 0.22 : 0.19,
          sz: 0.045,
          ry: angle,
        });
      }
    }

    for (const motif of architecture.motifs) {
      if (motif.type === 'balcony') {
        const stack = architecture.stacks[motif.stack];
        const direction = CARDINAL_DIRECTIONS[motif.direction];
        const position = this.cellPosition(stack.x, stack.z, world);
        const ground = world.heights[stack.cell];
        const angle = motif.direction * Math.PI * 0.5;
        const faceX = position.x + direction.x * CELL_SIZE * 0.56;
        const faceZ = position.z + direction.z * CELL_SIZE * 0.56;
        const y = ground + motif.floor * BUILDING_FLOOR_HEIGHT + 0.18;
        modules.awnings.push({ x: faceX, y, z: faceZ, sx: CELL_SIZE * 0.5, sy: 0.08, sz: 0.3, ry: angle, color: 0xc99867 });
        modules.wood.push({
          x: faceX + direction.x * 0.13,
          y: y + 0.17,
          z: faceZ + direction.z * 0.13,
          sx: CELL_SIZE * 0.5,
          sy: 0.2,
          sz: 0.035,
          ry: angle,
          color: 0x76533f,
        });
      } else if (motif.type === 'bridge') {
        const x = motif.cell % world.width;
        const z = Math.floor(motif.cell / world.width);
        const position = this.cellPosition(x, z, world);
        const horizontal = CARDINAL_DIRECTIONS[motif.direction].x !== 0;
        const bridgeRoof = orientGableFootprint(horizontal ? 0.94 : 0.5, horizontal ? 0.5 : 0.94);
        const y = world.heights[motif.cell] + BUILDING_FLOOR_HEIGHT * 1.48;
        const color = componentColors.get(architecture.stacks[motif.from].componentId) ?? WALL_COLORS[0];
        modules.bodies.push({
          x: position.x,
          y,
          z: position.z,
          sx: horizontal ? CELL_SIZE * 1.12 : CELL_SIZE * 0.52,
          sy: 0.42,
          sz: horizontal ? CELL_SIZE * 0.52 : CELL_SIZE * 1.12,
          color,
        });
        modules.gableRoofs.push({
          x: position.x,
          y: y + 0.34,
          z: position.z,
          sx: bridgeRoof.localWidth * CELL_SIZE,
          sy: 0.26,
          sz: bridgeRoof.localDepth * CELL_SIZE,
          ry: bridgeRoof.quarterTurns * Math.PI * 0.5,
          color: ROOF_COLORS[hashCoordinates(motif.cell, world.worldSeed, 0x88a1) % ROOF_COLORS.length],
        });
      } else if (motif.type === 'courtyard') {
        const x = motif.cell % world.width;
        const z = Math.floor(motif.cell / world.width);
        const position = this.cellPosition(x, z, world);
        const ground = world.heights[motif.cell];
        for (const offset of [-0.22, 0.22]) {
          modules.leaves.push({
            x: position.x + offset * CELL_SIZE,
            y: ground + 0.18,
            z: position.z - offset * CELL_SIZE * 0.6,
            sx: 0.34,
            sy: 0.32,
            sz: 0.34,
            color: offset < 0 ? 0x699f63 : 0x86aa60,
          });
        }
      } else if (motif.type === 'retaining') {
        const stack = architecture.stacks[motif.stack];
        const direction = CARDINAL_DIRECTIONS[motif.direction];
        const position = this.cellPosition(stack.x, stack.z, world);
        const angle = motif.direction * Math.PI * 0.5;
        const height = Math.min(
          stack.floors * BUILDING_FLOOR_HEIGHT,
          stack.cliffLevels[motif.direction] * TERRAIN_LEVEL_HEIGHT,
        );
        modules.bodies.push({
          x: position.x + direction.x * CELL_SIZE * 0.45,
          y: world.heights[stack.cell] + height * 0.5,
          z: position.z + direction.z * CELL_SIZE * 0.45,
          sx: CELL_SIZE * 0.88,
          sy: height,
          sz: 0.14,
          ry: angle,
          color: 0x77766d,
        });
      } else {
        const stack = architecture.stacks[motif.stack];
        const position = this.cellPosition(stack.x, stack.z, world);
        const top = world.heights[stack.cell] + stack.floors * BUILDING_FLOOR_HEIGHT + 0.72;
        modules.trunks.push({ x: position.x, y: top, z: position.z, sx: 0.04, sy: 0.82, sz: 0.04, color: 0x6a4938 });
        modules.flags.push({
          x: position.x + 0.18,
          y: top + 0.22,
          z: position.z,
          sx: 0.36,
          sy: 0.2,
          sz: 0.035,
          color: TOOL_COLORS[stack.kind],
        });
      }
    }

    for (const seed of intent.seeds) {
      if (seed.kind !== 'harbor' || seed.landmark === false) continue;
      const position = this.cellPosition(seed.x, seed.z, world);
      this.addHarborPier(modules, seed, position.x, position.z);
    }

    for (let z = 0; z < world.height; z += 1) {
      for (let x = 0; x < world.width; x += 1) {
        const index = cellIndex(x, z, world.width);
        if (!world.land[index]) continue;
        const position = this.cellPosition(x, z, world);
        const ground = world.heights[index];
        if (occupiedCells.has(index)) continue;
        const role = world.roles[index] as CellRole;
        if (role === CellRole.Trees || role === CellRole.Garden) {
          this.addGreenery(modules, role, x, z, position.x, position.z, ground, world.worldSeed);
        } else if (role === CellRole.Rock) {
          this.addRocks(modules, x, z, position.x, position.z, ground, world.worldSeed);
        } else if (role === CellRole.Dock) {
          this.addCellDock(modules, world, x, z, position.x, position.z, ground);
        }
      }
    }

    this.createInstances(this.shadowGeometry, this.shadowMaterial, modules.shadows);
    this.createInstances(this.boxGeometry, this.moduleMaterial, modules.bodies);
    this.createInstances(this.gableGeometry, this.roofMaterial, modules.gableRoofs);
    this.createInstances(this.hipGeometry, this.roofMaterial, modules.hipRoofs);
    this.createInstances(this.towerGeometry, this.moduleMaterial, modules.towerBodies);
    this.createInstances(this.towerRoofGeometry, this.roofMaterial, modules.towerRoofs);
    this.createInstances(this.boxGeometry, this.windowMaterial, modules.windows);
    this.createInstances(this.boxGeometry, this.woodMaterial, modules.wood);
    this.createInstances(this.boxGeometry, this.moduleMaterial, modules.awnings);
    this.createInstances(this.trunkGeometry, this.woodMaterial, modules.trunks);
    this.createInstances(this.leafGeometry, this.moduleMaterial, modules.leaves);
    this.createInstances(this.rockGeometry, this.moduleMaterial, modules.rocks);
    this.createInstances(this.boxGeometry, this.moduleMaterial, modules.flags);
  }

  private buildPicking(world: WorldSnapshot, intent: WorldIntent): void {
    const seedByCell = new Map(intent.seeds.map((seed) => [cellIndex(seed.x, seed.z, world.width), seed]));
    const picks: InstanceSpec[] = [];
    this.buildingPickCells = [];
    for (let z = 0; z < world.height; z += 1) {
      for (let x = 0; x < world.width; x += 1) {
        const index = cellIndex(x, z, world.width);
        const seed = seedByCell.get(index);
        const role = world.roles[index] as CellRole;
        if (!seed && role !== CellRole.Home && role !== CellRole.Shop && role !== CellRole.Warehouse) continue;
        const position = this.cellPosition(x, z, world);
        const height = seed ? stackBodyHeight(seed.kind, seedFloors(seed)) + 0.55 : 1.15;
        picks.push({
          x: position.x,
          y: world.heights[index] + height / 2,
          z: position.z,
          sx: CELL_SIZE * 0.94,
          sy: height,
          sz: CELL_SIZE * 0.94,
        });
        this.buildingPickCells.push({ x, z });
      }
    }
    this.buildingPickMesh = this.createInstances(this.boxGeometry, this.pickMaterial, picks);
  }

  private addHarborPier(modules: ModuleBuckets, landmark: SemanticSeed, x: number, z: number): void {
    const angle = landmark.rotation * Math.PI * 0.5;
    const direction = CARDINAL_DIRECTIONS[landmark.rotation % 4];
    for (let segment = 0; segment < 3; segment += 1) {
      const distance = CELL_SIZE * (0.63 + segment * 0.62);
      const centerX = x + direction.x * distance;
      const centerZ = z + direction.z * distance;
      modules.wood.push({ x: centerX, y: 0.2, z: centerZ, sx: CELL_SIZE * 0.72, sy: 0.13, sz: CELL_SIZE * 0.72, ry: angle, color: 0x916b48 });
      for (const side of [-1, 1]) {
        const offset = rotateOffset(side * CELL_SIZE * 0.31, 0, landmark.rotation);
        modules.trunks.push({ x: centerX + offset.x, y: 0.03, z: centerZ + offset.z, sx: 0.09, sy: 0.62, sz: 0.09, color: 0x76533c });
      }
    }
  }

  private addGreenery(
    modules: ModuleBuckets,
    role: CellRole,
    cellX: number,
    cellZ: number,
    x: number,
    z: number,
    ground: number,
    seed: number,
  ): void {
    const count = role === CellRole.Trees ? 1 + Math.floor(hashUnit(cellX, cellZ, seed ^ 31) * 2) : 2;
    for (let item = 0; item < count; item += 1) {
      const angle = hashUnit(cellX + item * 7, cellZ, seed ^ 82) * TAU;
      const radius = role === CellRole.Trees ? 0.22 : 0.29;
      const offsetX = Math.cos(angle) * CELL_SIZE * radius;
      const offsetZ = Math.sin(angle) * CELL_SIZE * radius;
      const height = role === CellRole.Trees ? 0.5 + hashUnit(cellX, cellZ + item, seed ^ 93) * 0.28 : 0.22;
      if (role === CellRole.Trees) {
        modules.trunks.push({ x: x + offsetX, y: ground + height * 0.42, z: z + offsetZ, sx: 0.1, sy: height * 0.84, sz: 0.1, color: 0x75533e });
      }
      const leafColor = LEAF_COLORS[Math.floor(hashUnit(cellX + item, cellZ, seed ^ 47) * LEAF_COLORS.length)];
      modules.leaves.push({
        x: x + offsetX,
        y: ground + (role === CellRole.Trees ? height + 0.28 : 0.17),
        z: z + offsetZ,
        sx: role === CellRole.Trees ? 0.62 : 0.34,
        sy: role === CellRole.Trees ? 0.82 : 0.3,
        sz: role === CellRole.Trees ? 0.62 : 0.34,
        ry: angle,
        color: leafColor,
      });
    }
  }

  private addRocks(modules: ModuleBuckets, cellX: number, cellZ: number, x: number, z: number, ground: number, seed: number): void {
    const count = 1 + Math.floor(hashUnit(cellX, cellZ, seed ^ 0x17a) * 2);
    for (let item = 0; item < count; item += 1) {
      const angle = hashUnit(cellX, cellZ + item * 3, seed ^ 0x891) * TAU;
      const size = 0.28 + hashUnit(cellX + item, cellZ, seed ^ 0x221) * 0.24;
      modules.rocks.push({
        x: x + Math.cos(angle) * CELL_SIZE * 0.22,
        y: ground + size * 0.32,
        z: z + Math.sin(angle) * CELL_SIZE * 0.22,
        sx: size * 1.2,
        sy: size * 0.72,
        sz: size,
        ry: angle,
        color: item % 2 ? 0x8b897d : 0x73766d,
      });
    }
  }

  private addCellDock(
    modules: ModuleBuckets,
    world: WorldSnapshot,
    cellX: number,
    cellZ: number,
    x: number,
    z: number,
    ground: number,
  ): void {
    let rotation = 0;
    for (let directionIndex = 0; directionIndex < CARDINAL_DIRECTIONS.length; directionIndex += 1) {
      const direction = CARDINAL_DIRECTIONS[directionIndex];
      const nx = cellX + direction.x;
      const nz = cellZ + direction.z;
      if (nx < 0 || nz < 0 || nx >= world.width || nz >= world.height || !world.land[cellIndex(nx, nz, world.width)]) {
        rotation = directionIndex;
        break;
      }
    }
    const direction = CARDINAL_DIRECTIONS[rotation];
    modules.wood.push({
      x: x + direction.x * CELL_SIZE * 0.36,
      y: Math.min(ground + 0.05, 0.24),
      z: z + direction.z * CELL_SIZE * 0.36,
      sx: CELL_SIZE * 0.68,
      sy: 0.12,
      sz: CELL_SIZE * 0.8,
      ry: rotation * Math.PI * 0.5,
      color: 0x936a49,
    });
  }

  private buildInspectOverlay(world: WorldSnapshot): void {
    this.clearGroup(this.inspectGroup);
    this.inspectMesh = undefined;
    this.inspectCells = [];
    for (let index = 0; index < world.land.length; index += 1) {
      if (world.land[index] && world.changedMask[index]) this.inspectCells.push(index);
    }
    if (this.inspectCells.length === 0) return;
    const mesh = new THREE.InstancedMesh(this.boxGeometry, this.inspectMaterial, this.inspectCells.length);
    for (let instance = 0; instance < this.inspectCells.length; instance += 1) {
      const index = this.inspectCells[instance];
      const x = index % world.width;
      const z = Math.floor(index / world.width);
      const position = this.cellPosition(x, z, world);
      this.dummy.position.set(position.x, world.heights[index] + 0.085, position.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(CELL_SIZE * 0.88, 0.035, CELL_SIZE * 0.88);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(instance, this.dummy.matrix);
      mesh.setColorAt(instance, this.color.setHex(0x6f5c9c));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.renderOrder = 10;
    mesh.frustumCulled = false;
    this.inspectMesh = mesh;
    this.inspectGroup.add(mesh);
    this.inspectGroup.visible = this.inspectEnabled;
    this.updateInspectColors();
  }

  setInspectEnabled(enabled: boolean): void {
    this.inspectEnabled = enabled;
    this.inspectGroup.visible = enabled;
    if (enabled) this.restartInspect();
  }

  toggleInspectPlayback(): void {
    if (!this.inspectEnabled || !this.world) return;
    this.inspectPlaying = !this.inspectPlaying;
    this.lastInspectAdvance = performance.now();
    this.notifyInspectStatus();
  }

  stepInspect(): void {
    if (!this.inspectEnabled || !this.world) return;
    this.inspectPlaying = false;
    this.inspectProgress = Math.min(this.world.trace.length, this.inspectProgress + 1);
    this.updateInspectColors();
    this.notifyInspectStatus();
  }

  restartInspect(): void {
    if (!this.world) return;
    this.inspectProgress = 0;
    this.inspectPlaying = true;
    this.lastInspectAdvance = performance.now();
    this.updateInspectColors();
    this.notifyInspectStatus();
  }

  private updateInspectColors(): void {
    if (!this.inspectMesh || !this.world) return;
    for (let instance = 0; instance < this.inspectCells.length; instance += 1) {
      const cell = this.inspectCells[instance];
      const order = this.world.collapseOrder[cell];
      let color = 0x6f5c9c;
      if (order >= 0 && order < this.inspectProgress) color = ROLE_COLORS[this.world.roles[cell] as CellRole];
      if (order === this.inspectProgress - 1) color = 0xffe08b;
      this.inspectMesh.setColorAt(instance, this.color.setHex(color));
    }
    if (this.inspectMesh.instanceColor) this.inspectMesh.instanceColor.needsUpdate = true;
  }

  private notifyInspectStatus(): void {
    if (!this.world) return;
    this.onInspectStatus?.({
      current: this.inspectProgress,
      total: this.world.trace.length,
      playing: this.inspectPlaying,
      event: this.inspectProgress > 0 ? this.world.trace[this.inspectProgress - 1] : undefined,
    });
  }

  clientToCell(clientX: number, clientY: number): { x: number; z: number } | undefined {
    if (!this.world) return undefined;
    const rectangle = this.canvas.getBoundingClientRect();
    this.pointer.set(((clientX - rectangle.left) / rectangle.width) * 2 - 1, -((clientY - rectangle.top) / rectangle.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const terrainHit = this.terrainMesh ? this.raycaster.intersectObject(this.terrainMesh, false)[0] : undefined;
    const buildingHit = this.buildingPickMesh ? this.raycaster.intersectObject(this.buildingPickMesh, false)[0] : undefined;
    if (buildingHit && buildingHit.instanceId !== undefined && (!terrainHit || buildingHit.distance < terrainHit.distance)) {
      return this.buildingPickCells[buildingHit.instanceId];
    }
    const point = terrainHit?.point ?? new THREE.Vector3();
    if (!terrainHit && !this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.02), point)) return undefined;
    const x = Math.round(point.x / CELL_SIZE + (this.world.width - 1) / 2);
    const z = Math.round(point.z / CELL_SIZE + (this.world.height - 1) / 2);
    if (x < 0 || z < 0 || x >= this.world.width || z >= this.world.height) return undefined;
    return { x, z };
  }

  setHover(x: number, z: number, tool: ToolKind, rotation: number, valid: boolean): void {
    if (!this.world) return;
    const index = cellIndex(x, z, this.world.width);
    const position = this.cellPosition(x, z, this.world);
    const existing = this.intent?.seeds.find((seed) => seed.x === x && seed.z === z);
    const generatedKind = roleBuildingKind(this.world.roles[index] as CellRole);
    const displayTool = tool === 'erase' ? tool : existing?.kind ?? generatedKind ?? tool;
    const displayRotation = existing?.rotation ?? rotation;
    let ground = this.world.land[index] ? this.world.heights[index] : 0.16;
    if (existing) ground += stackBodyHeight(existing.kind, seedFloors(existing)) + 0.18;
    else if (generatedKind) ground += 0.96;
    this.cursorGroup.position.set(position.x, ground + 0.06, position.z);
    this.cursorGroup.visible = true;
    const color = valid ? (displayTool === 'erase' ? 0xd85f57 : TOOL_COLORS[displayTool]) : 0xc64e4a;
    this.cursorMaterial.color.setHex(color);
    this.ghostMaterial.color.setHex(color);
    this.ghostRoofMaterial.color.setHex(valid && displayTool !== 'erase' ? ROOF_COLORS[['home', 'market', 'harbor', 'tower'].indexOf(displayTool)] : 0xc64e4a);
    this.cursorRing.scale.setScalar(valid ? 1 : 0.88);

    const signature = `${displayTool}-${displayRotation}`;
    if (signature !== this.ghostSignature) {
      this.ghostSignature = signature;
      this.clearGroup(this.ghostModel);
      if (displayTool !== 'erase') this.buildGhost(displayTool, displayRotation);
    }
    this.ghostModel.visible = displayTool !== 'erase';
  }

  clearHover(): void {
    this.cursorGroup.visible = false;
  }

  private buildGhost(tool: SeedKind, rotation: number): void {
    const bodyHeight = tool === 'tower' ? 1.65 : tool === 'market' ? 0.72 : 0.82;
    const bodyGeometry = tool === 'tower' ? this.towerGeometry : this.boxGeometry;
    const body = new THREE.Mesh(bodyGeometry, this.ghostMaterial);
    body.position.y = bodyHeight / 2;
    body.scale.set(tool === 'tower' ? CELL_SIZE * 0.64 : CELL_SIZE * 0.76, bodyHeight, tool === 'tower' ? CELL_SIZE * 0.64 : CELL_SIZE * 0.66);
    this.ghostModel.add(body);
    const roofGeometry = tool === 'market' || tool === 'tower' ? (tool === 'tower' ? this.towerRoofGeometry : this.hipGeometry) : this.gableGeometry;
    const roof = new THREE.Mesh(roofGeometry, this.ghostRoofMaterial);
    roof.position.y = bodyHeight + 0.22;
    roof.scale.set(CELL_SIZE * 0.85, 0.44, CELL_SIZE * 0.78);
    this.ghostModel.add(roof);
    this.ghostModel.rotation.y = rotation * Math.PI * 0.5;
  }

  private readonly renderFrame = (time: number): void => {
    this.waterMaterial.uniforms.uTime.value = time * 0.001;
    this.controls.update();
    if (this.revealStartedAt > 0) {
      const reveal = clamp((time - this.revealStartedAt) / 360, 0, 1);
      const eased = 1 - (1 - reveal) ** 3;
      this.worldGroup.position.y = -0.08 * (1 - eased);
      if (reveal >= 1) this.revealStartedAt = 0;
    }
    if (this.inspectEnabled && this.inspectPlaying && this.world && time - this.lastInspectAdvance > 52) {
      this.lastInspectAdvance = time;
      this.inspectProgress = Math.min(this.world.trace.length, this.inspectProgress + 1);
      if (this.inspectProgress >= this.world.trace.length) this.inspectPlaying = false;
      this.updateInspectColors();
      this.notifyInspectStatus();
    }
    this.renderer.render(this.scene, this.camera);
    this.animationFrame = requestAnimationFrame(this.renderFrame);
  };

  getCurrentRoleLabel(): string | undefined {
    if (!this.world || this.inspectProgress === 0) return undefined;
    return ROLE_LABELS[this.world.trace[this.inspectProgress - 1].state];
  }

  dispose(): void {
    cancelAnimationFrame(this.animationFrame);
    window.removeEventListener('resize', this.resize);
    this.controls.dispose();
    this.renderer.dispose();
  }
}
