import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { groupBuildings } from '../world/building-clusters';
import { hashUnit } from '../world/random';
import {
  BASE_LAND_HEIGHT,
  CELL_SIZE,
  CellRole,
  GRID_SIZE,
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
import { ROOF_COLORS, TOOL_COLORS, compileVisualPlan, type InstanceSpec, type VisualPlan } from './visual-plan';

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

function stackBodyHeight(kind: SeedKind, floors: number): number {
  if (kind === 'tower') return 1.18 + (floors - 1) * 0.68;
  return floors * 0.72 + (kind === 'home' ? 0.16 : 0.06);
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
  private readonly pathMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 });
  private readonly woodMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 });
  private readonly smokeMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28, depthWrite: false });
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
  private visualPlan?: VisualPlan;
  private clothMesh?: THREE.InstancedMesh;
  private smokeMesh?: THREE.InstancedMesh;
  private clothItems: InstanceSpec[] = [];
  private smokeItems: InstanceSpec[] = [];
  private buildingPickCells: Array<{ x: number; z: number }> = [];
  private inspectCells: number[] = [];
  private inspectProgress = 0;
  private inspectPlaying = true;
  private inspectEnabled = false;
  private lastInspectAdvance = 0;
  private revealStartedAt = 0;
  private ghostSignature = '';
  private animationFrame = 0;
  private lastFrameTime = 0;
  private readonly panKeys = new Set<string>();
  private readonly panRight = new THREE.Vector3();
  private readonly panForward = new THREE.Vector3();
  private readonly panOffset = new THREE.Vector3();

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
    this.controls.enablePan = true;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.minPolarAngle = 0.52;
    this.controls.maxPolarAngle = 1.18;
    this.controls.minZoom = 0.64;
    this.controls.maxZoom = 2.25;
    this.controls.target.set(0, 0.45, 0);
    this.controls.cursor.copy(this.controls.target);
    this.controls.maxTargetRadius = GRID_SIZE * CELL_SIZE * 0.5;
    this.controls.screenSpacePanning = false;
    this.controls.panSpeed = 0.8;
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

  private buildSettlement(world: WorldSnapshot, intent: WorldIntent): void {
    const visualPlan = compileVisualPlan(world, intent);
    this.visualPlan = visualPlan;
    const modules = visualPlan.modules;
    this.createInstances(this.boxGeometry, this.pathMaterial, visualPlan.paths);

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
    this.clothItems = modules.cloth;
    this.smokeItems = modules.smoke;
    this.clothMesh = this.createInstances(this.boxGeometry, this.moduleMaterial, modules.cloth);
    this.smokeMesh = this.createInstances(this.leafGeometry, this.smokeMaterial, modules.smoke);
    this.clothMesh?.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.smokeMesh?.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }

  private buildPicking(world: WorldSnapshot, intent: WorldIntent): void {
    const picks = (this.visualPlan ?? compileVisualPlan(world, intent)).picks;
    this.buildingPickCells = picks.map((pick) => ({
      x: pick.targetCell % world.width,
      z: Math.floor(pick.targetCell / world.width),
    }));
    this.buildingPickMesh = this.createInstances(this.boxGeometry, this.pickMaterial, picks);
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
    const displayTool = tool === 'erase' ? tool : existing?.kind ?? tool;
    const displayRotation = existing?.rotation ?? rotation;
    let civicMarket = false;
    if (displayTool === 'market' && this.intent) {
      if (existing) {
        civicMarket = groupBuildings(this.intent.seeds).clusterBySeedId.get(existing.id)?.focal.id === existing.id;
      } else {
        const candidate: SemanticSeed = {
          id: Math.max(0, ...this.intent.seeds.map((seed) => seed.id)) + 1,
          kind: 'market',
          x,
          z,
          rotation,
        };
        civicMarket = groupBuildings([...this.intent.seeds, candidate]).clusterBySeedId.get(candidate.id)?.focal.id === candidate.id;
      }
    }
    let ground = this.world.land[index] ? this.world.heights[index] : 0.16;
    const buildingPick = this.visualPlan?.picks.find((pick) => pick.targetCell === index && pick.tag !== 'market-feature-pick');
    if (existing) ground += buildingPick?.sy ?? stackBodyHeight(existing.kind, seedFloors(existing)) + 0.18;
    this.cursorGroup.position.set(position.x, ground + 0.06, position.z);
    this.cursorGroup.visible = true;
    const color = valid ? (displayTool === 'erase' ? 0xd85f57 : TOOL_COLORS[displayTool]) : 0xc64e4a;
    this.cursorMaterial.color.setHex(color);
    this.ghostMaterial.color.setHex(color);
    this.ghostRoofMaterial.color.setHex(valid && displayTool !== 'erase' ? ROOF_COLORS[['home', 'market', 'harbor', 'tower'].indexOf(displayTool)] : 0xc64e4a);
    this.cursorRing.scale.setScalar(valid ? 1 : 0.88);

    const signature = `${displayTool}-${displayRotation}-${civicMarket ? 'focal' : 'wing'}`;
    if (signature !== this.ghostSignature) {
      this.ghostSignature = signature;
      this.clearGroup(this.ghostModel);
      if (displayTool !== 'erase') this.buildGhost(displayTool, displayRotation, civicMarket);
    }
    this.ghostModel.visible = displayTool !== 'erase';
  }

  clearHover(): void {
    this.cursorGroup.visible = false;
  }

  setPanKey(code: string, active: boolean): void {
    if (!['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(code)) return;
    if (active) this.panKeys.add(code);
    else this.panKeys.delete(code);
  }

  clearPanKeys(): void {
    this.panKeys.clear();
  }

  private updateKeyboardPan(deltaTime: number): void {
    const horizontal = Number(this.panKeys.has('KeyD')) - Number(this.panKeys.has('KeyA'));
    const vertical = Number(this.panKeys.has('KeyW')) - Number(this.panKeys.has('KeyS'));
    if ((horizontal === 0 && vertical === 0) || deltaTime <= 0) return;

    this.camera.updateMatrixWorld();
    this.panRight.setFromMatrixColumn(this.camera.matrixWorld, 0).setY(0).normalize();
    this.panForward.crossVectors(this.camera.up, this.panRight).normalize();
    this.panOffset.copy(this.panRight).multiplyScalar(horizontal).addScaledVector(this.panForward, vertical);
    if (this.panOffset.lengthSq() > 1) this.panOffset.normalize();
    this.panOffset.multiplyScalar((6 / this.camera.zoom) * deltaTime);
    this.camera.position.add(this.panOffset);
    this.controls.target.add(this.panOffset);
  }

  private buildGhost(tool: SeedKind, rotation: number, civicMarket: boolean): void {
    const bodyHeight = tool === 'tower' ? 1.65 : civicMarket ? 0.88 : tool === 'market' ? 0.72 : 0.82;
    const bodyGeometry = tool === 'tower' ? this.towerGeometry : this.boxGeometry;
    const body = new THREE.Mesh(bodyGeometry, this.ghostMaterial);
    body.position.y = bodyHeight / 2;
    body.scale.set(
      tool === 'tower' ? CELL_SIZE * 0.64 : civicMarket ? CELL_SIZE * 0.9 : CELL_SIZE * 0.76,
      bodyHeight,
      tool === 'tower' ? CELL_SIZE * 0.64 : civicMarket ? CELL_SIZE * 0.82 : CELL_SIZE * 0.66,
    );
    this.ghostModel.add(body);
    const roofGeometry = tool === 'market' || tool === 'tower' ? (tool === 'tower' ? this.towerRoofGeometry : this.hipGeometry) : this.gableGeometry;
    const roof = new THREE.Mesh(roofGeometry, this.ghostRoofMaterial);
    roof.position.y = bodyHeight + 0.22;
    roof.scale.set(
      civicMarket ? CELL_SIZE * 0.98 : CELL_SIZE * 0.85,
      civicMarket ? 0.58 : 0.44,
      civicMarket ? CELL_SIZE * 0.94 : CELL_SIZE * 0.78,
    );
    this.ghostModel.add(roof);
    if (civicMarket) {
      const lantern = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
      lantern.position.y = bodyHeight + 0.64;
      lantern.scale.set(0.28, 0.2, 0.28);
      this.ghostModel.add(lantern);
      const lanternRoof = new THREE.Mesh(this.hipGeometry, this.ghostRoofMaterial);
      lanternRoof.position.y = bodyHeight + 0.83;
      lanternRoof.scale.set(0.4, 0.2, 0.4);
      this.ghostModel.add(lanternRoof);
    }
    this.ghostModel.rotation.y = rotation * Math.PI * 0.5;
  }

  private updateAmbientMotion(time: number): void {
    if (this.clothMesh) {
      for (let index = 0; index < this.clothItems.length; index += 1) {
        const item = this.clothItems[index];
        const phase = (item.motionPhase ?? 0) * Math.PI * 2;
        const flutter = Math.sin(time * 0.0024 + phase);
        let x = item.x;
        let y = item.y;
        let z = item.z;
        let sx = item.sx;
        let sy = item.sy;
        let sz = item.sz;
        if (item.motionKind === 'hanging') {
          sy = item.sy * (1 + flutter * 0.025);
          y += (item.sy - sy) * 0.5;
          sz = item.sz * (1 + Math.abs(flutter) * 0.22);
        } else if (item.motionKind === 'pennant') {
          sx = item.sx * (1 + flutter * 0.035);
          const anchorShift = (sx - item.sx) * 0.5;
          x += Math.cos(item.ry ?? 0) * anchorShift;
          z -= Math.sin(item.ry ?? 0) * anchorShift;
          sz = item.sz * (1 + flutter * 0.28);
        }
        this.dummy.position.set(x, y, z);
        this.dummy.rotation.set(item.rx ?? 0, item.ry ?? 0, item.rz ?? 0);
        this.dummy.scale.set(sx, sy, sz);
        this.dummy.updateMatrix();
        this.clothMesh.setMatrixAt(index, this.dummy.matrix);
      }
      this.clothMesh.instanceMatrix.needsUpdate = true;
    }
    if (this.smokeMesh) {
      for (let index = 0; index < this.smokeItems.length; index += 1) {
        const item = this.smokeItems[index];
        const phase = item.motionPhase ?? 0;
        const progress = (time * 0.00016 + phase) % 1;
        const life = Math.sin(progress * Math.PI);
        const scale = (0.5 + progress * 0.65) * life;
        this.dummy.position.set(
          item.x + Math.sin(time * 0.0011 + phase * Math.PI * 2) * 0.055,
          item.y + progress * 0.62,
          item.z + Math.cos(time * 0.0009 + phase * Math.PI * 2) * 0.035,
        );
        this.dummy.rotation.set(0, progress * 0.8, 0);
        this.dummy.scale.set(item.sx * scale, item.sy * scale, item.sz * scale);
        this.dummy.updateMatrix();
        this.smokeMesh.setMatrixAt(index, this.dummy.matrix);
      }
      this.smokeMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private readonly renderFrame = (time: number): void => {
    this.waterMaterial.uniforms.uTime.value = time * 0.001;
    const deltaTime = this.lastFrameTime === 0 ? 0 : Math.min((time - this.lastFrameTime) / 1000, 0.05);
    this.lastFrameTime = time;
    this.updateKeyboardPan(deltaTime);
    this.controls.update();
    this.updateAmbientMotion(time);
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
    this.clearPanKeys();
    window.removeEventListener('resize', this.resize);
    this.controls.dispose();
    this.renderer.dispose();
  }
}
