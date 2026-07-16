import './styles.css';
import { IslandRenderer, type InspectStatus } from './render/IslandRenderer';
import {
  CellRole,
  GRID_SIZE,
  ROLE_LABELS,
  SEED_LABELS,
  cellIndex,
  isSeedKind,
  seedFloors,
  type SeedKind,
  type SemanticSeed,
  type ToolKind,
  type WorkerGenerateResponse,
  type WorldIntent,
  type WorldSnapshot,
} from './world/types';

const DIRECTIONS = [
  { x: 0, z: 1 },
  { x: 1, z: 0 },
  { x: 0, z: -1 },
  { x: -1, z: 0 },
] as const;

const MAX_BUILDING_FLOORS = 5;
const MAX_TOWER_FLOORS = 7;

interface HistoryEntry {
  intent: WorldIntent;
  nextSeedId: number;
  world?: WorldSnapshot;
}

function element<T extends HTMLElement>(selector: string): T {
  const result = document.querySelector<T>(selector);
  if (!result) throw new Error(`Missing required element: ${selector}`);
  return result;
}

function randomSeed(): number {
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  return values[0];
}

function cloneSeeds(seeds: readonly SemanticSeed[]): SemanticSeed[] {
  return seeds.map((seed) => ({ ...seed }));
}

function cloneIntent(intent: WorldIntent): WorldIntent {
  return {
    worldSeed: intent.worldSeed,
    seeds: cloneSeeds(intent.seeds),
    suppressedInfill: [...(intent.suppressedInfill ?? [])],
  };
}

function maximumFloors(kind: SeedKind): number {
  return kind === 'tower' ? MAX_TOWER_FLOORS : MAX_BUILDING_FLOORS;
}

function infillKind(role: CellRole): SeedKind | undefined {
  if (role === CellRole.Home) return 'home';
  if (role === CellRole.Shop) return 'market';
  if (role === CellRole.Warehouse) return 'harbor';
  return undefined;
}

class IslandApp {
  private readonly app = element<HTMLElement>('#app');
  private readonly canvas = element<HTMLCanvasElement>('#island-canvas');
  private readonly renderer = new IslandRenderer(this.canvas);
  private readonly worker = new Worker(new URL('./world/generator.worker.ts', import.meta.url), { type: 'module' });
  private readonly toolButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-tool]')];
  private readonly undoButton = element<HTMLButtonElement>('#undo-button');
  private readonly redoButton = element<HTMLButtonElement>('#redo-button');
  private readonly inspectButton = element<HTMLButtonElement>('#inspect-button');
  private readonly newButton = element<HTMLButtonElement>('#new-button');
  private readonly inspectPanel = element<HTMLElement>('#inspect-panel');
  private readonly inspectCounter = element<HTMLElement>('#inspect-counter');
  private readonly inspectDescription = element<HTMLElement>('#inspect-description');
  private readonly inspectPlayButton = element<HTMLButtonElement>('#inspect-play-button');
  private readonly inspectStepButton = element<HTMLButtonElement>('#inspect-step-button');
  private readonly inspectRestartButton = element<HTMLButtonElement>('#inspect-restart-button');
  private readonly statusMessage = element<HTMLElement>('#status-message');
  private readonly loadingCard = element<HTMLElement>('#loading-card');
  private readonly gestureHint = element<HTMLElement>('#gesture-hint');

  private selectedTool: ToolKind = 'home';
  private history: HistoryEntry[] = [{
    intent: { worldSeed: randomSeed(), seeds: [], suppressedInfill: [] },
    nextSeedId: 1,
  }];
  private historyIndex = 0;
  private revision = 0;
  private currentWorld?: WorldSnapshot;
  private hoverCell?: { x: number; z: number };
  private pointerStart?: { id: number; x: number; y: number; cancelled: boolean };
  private readonly activePointers = new Set<number>();
  private inspectEnabled = false;
  private isGenerating = false;
  private statusTimeout = 0;
  private newConfirmationUntil = 0;

  constructor() {
    this.worker.onmessage = this.handleWorkerMessage;
    this.worker.onerror = () => {
      this.isGenerating = false;
      this.app.classList.remove('is-solving');
      this.loadingCard.textContent = 'The island generator could not start. Refresh to try again.';
      this.loadingCard.classList.remove('is-hidden');
      this.loadingCard.classList.add('is-error');
      this.updateButtons();
    };
    this.renderer.onInspectStatus = this.updateInspectStatus;
    this.bindControls();
    this.updateButtons();
    this.requestGeneration();
  }

  private get seeds(): SemanticSeed[] {
    return this.history[this.historyIndex].intent.seeds;
  }

  private get suppressedInfill(): number[] {
    return this.history[this.historyIndex].intent.suppressedInfill ?? [];
  }

  private currentIntent(): WorldIntent {
    return cloneIntent(this.history[this.historyIndex].intent);
  }

  private bindControls(): void {
    for (const button of this.toolButtons) {
      button.addEventListener('click', () => {
        const tool = button.dataset.tool;
        if (tool === 'erase' || (tool && isSeedKind(tool))) this.selectTool(tool);
      });
    }
    this.undoButton.addEventListener('click', this.undo);
    this.redoButton.addEventListener('click', this.redo);
    this.newButton.addEventListener('click', this.createNewIsland);
    this.inspectButton.addEventListener('click', this.toggleInspect);
    this.inspectPlayButton.addEventListener('click', () => this.renderer.toggleInspectPlayback());
    this.inspectStepButton.addEventListener('click', () => this.renderer.stepInspect());
    this.inspectRestartButton.addEventListener('click', () => this.renderer.restartInspect());

    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('pointercancel', this.handlePointerCancel);
    this.canvas.addEventListener('pointerleave', () => {
      if (!this.pointerStart) {
        this.hoverCell = undefined;
        this.renderer.clearHover();
      }
    });
    this.renderer.controls.addEventListener('start', () => this.canvas.classList.add('is-dragging'));
    this.renderer.controls.addEventListener('end', () => {
      this.canvas.classList.remove('is-dragging');
      if (this.hoverCell) this.updateHover(this.hoverCell);
    });
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('beforeunload', () => this.renderer.dispose(), { once: true });

    if (matchMedia('(pointer: coarse)').matches) {
      this.gestureHint.innerHTML = '<span>Tap to build</span><span>Drag to orbit</span><span>Pinch to zoom</span>';
    }
  }

  private requestGeneration(previous?: HistoryEntry): void {
    this.revision += 1;
    this.isGenerating = true;
    this.app.classList.add('is-solving');
    this.app.setAttribute('aria-busy', 'true');
    this.updateButtons();
    this.worker.postMessage({
      type: 'generate',
      revision: this.revision,
      intent: this.currentIntent(),
      previousIntent: previous ? cloneIntent(previous.intent) : undefined,
      previousWorld: previous?.world,
    });
  }

  private readonly handleWorkerMessage = (event: MessageEvent<WorkerGenerateResponse>): void => {
    if (event.data.type !== 'generated' || event.data.revision !== this.revision) return;
    this.currentWorld = event.data.world;
    this.history[this.historyIndex].world = event.data.world;
    this.renderer.setWorld(event.data.world, this.currentIntent());
    this.isGenerating = false;
    this.app.classList.remove('is-solving');
    this.app.setAttribute('aria-busy', 'false');
    this.loadingCard.classList.add('is-hidden');
    if (this.hoverCell) this.updateHover(this.hoverCell);
    this.updateButtons();
  };

  private selectTool(tool: ToolKind): void {
    this.selectedTool = tool;
    for (const button of this.toolButtons) {
      const selected = button.dataset.tool === tool;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    this.app.dataset.tool = tool;
    if (this.hoverCell) this.updateHover(this.hoverCell);
  }

  private placementStatus(cell: { x: number; z: number }): { valid: boolean; reason: string } {
    if (this.isGenerating) return { valid: false, reason: 'The island is still settling.' };
    if (!this.currentWorld) return { valid: false, reason: 'The shoreline is still forming.' };
    const index = cellIndex(cell.x, cell.z, this.currentWorld.width);
    const existing = this.seeds.find((seed) => seed.x === cell.x && seed.z === cell.z);
    const generatedKind = infillKind(this.currentWorld.roles[index] as CellRole);
    if (this.selectedTool === 'erase') {
      return existing || generatedKind
        ? { valid: true, reason: '' }
        : { valid: false, reason: 'There is no building to remove here.' };
    }
    if (existing) {
      return seedFloors(existing) < maximumFloors(existing.kind)
        ? { valid: true, reason: '' }
        : { valid: false, reason: `${SEED_LABELS[existing.kind]} has reached its height limit.` };
    }
    if (generatedKind) {
      return { valid: true, reason: '' };
    }
    if (cell.x < 2 || cell.z < 2 || cell.x >= GRID_SIZE - 2 || cell.z >= GRID_SIZE - 2) {
      return { valid: false, reason: 'That is beyond the charted water.' };
    }
    if (this.seeds.length >= 64) return { valid: false, reason: 'This island has reached its landmark limit.' };
    if (this.currentWorld.terrainLevels[index] > 0) {
      return { valid: false, reason: 'Raised terrain is a natural feature for now.' };
    }
    if (DIRECTIONS.some((direction) => {
      const nx = cell.x + direction.x;
      const nz = cell.z + direction.z;
      return nx >= 0
        && nz >= 0
        && nx < this.currentWorld!.width
        && nz < this.currentWorld!.height
        && this.currentWorld!.terrainLevels[cellIndex(nx, nz, this.currentWorld!.width)] > 0;
    })) {
      return { valid: false, reason: 'Buildings need one clear cell beside a cliff.' };
    }
    if (this.currentWorld.harborAccessMask[index]) {
      return { valid: false, reason: 'Keep this water clear so the harbor can reach the open sea.' };
    }
    if (this.selectedTool === 'harbor') {
      let adjacentLand = false;
      let adjacentWater = false;
      for (const direction of DIRECTIONS) {
        const nx = cell.x + direction.x;
        const nz = cell.z + direction.z;
        if (nx < 0 || nz < 0 || nx >= this.currentWorld.width || nz >= this.currentWorld.height) {
          adjacentWater = true;
          continue;
        }
        if (this.currentWorld.land[cellIndex(nx, nz, this.currentWorld.width)]) adjacentLand = true;
        else adjacentWater = true;
      }
      if (!adjacentLand || !adjacentWater) {
        return { valid: false, reason: 'Harbors must sit directly on an existing shoreline.' };
      }
      const rotation = this.rotationFor(cell, 'harbor');
      const front = DIRECTIONS[rotation];
      if (this.seeds.some((seed) => seed.x === cell.x + front.x && seed.z === cell.z + front.z)) {
        return { valid: false, reason: 'The harbor needs clear water in front of its pier.' };
      }
    }
    if (this.currentWorld.land[index]) return { valid: true, reason: '' };

    let nearestLand = Number.POSITIVE_INFINITY;
    for (let worldIndex = 0; worldIndex < this.currentWorld.land.length; worldIndex += 1) {
      if (!this.currentWorld.land[worldIndex]) continue;
      const x = worldIndex % this.currentWorld.width;
      const z = Math.floor(worldIndex / this.currentWorld.width);
      nearestLand = Math.min(nearestLand, Math.hypot(cell.x - x, cell.z - z));
    }
    return nearestLand <= 3.35
      ? { valid: true, reason: '' }
      : { valid: false, reason: 'Build closer to the existing shore so the island can reach it.' };
  }

  private rotationFor(cell: { x: number; z: number }, kind: SeedKind): number {
    if (!this.currentWorld) return 0;
    const center = (this.currentWorld.width - 1) / 2;
    let vectorX = center - cell.x;
    let vectorZ = center - cell.z;
    if (kind === 'harbor') {
      vectorX = cell.x - center;
      vectorZ = cell.z - center;
    } else if (this.seeds.length > 0) {
      const nearest = [...this.seeds].sort(
        (a, b) => Math.hypot(cell.x - a.x, cell.z - a.z) - Math.hypot(cell.x - b.x, cell.z - b.z),
      )[0];
      vectorX = nearest.x - cell.x;
      vectorZ = nearest.z - cell.z;
    }

    const length = Math.max(Math.hypot(vectorX, vectorZ), 0.001);
    let bestRotation = 0;
    let bestScore = -Infinity;
    for (let rotation = 0; rotation < DIRECTIONS.length; rotation += 1) {
      const direction = DIRECTIONS[rotation];
      let score = (direction.x * vectorX + direction.z * vectorZ) / length;
      if (kind === 'harbor') {
        const nx = cell.x + direction.x;
        const nz = cell.z + direction.z;
        if (nx < 0 || nz < 0 || nx >= this.currentWorld.width || nz >= this.currentWorld.height) score += 2;
        else if (!this.currentWorld.land[cellIndex(nx, nz, this.currentWorld.width)]) score += 2;
      }
      if (score > bestScore) {
        bestScore = score;
        bestRotation = rotation;
      }
    }
    return bestRotation;
  }

  private updateHover(cell: { x: number; z: number }): void {
    this.hoverCell = cell;
    const status = this.placementStatus(cell);
    const rotation = this.selectedTool === 'erase' ? 0 : this.rotationFor(cell, this.selectedTool);
    this.renderer.setHover(cell.x, cell.z, this.selectedTool, rotation, status.valid);
    this.canvas.dataset.placement = status.valid ? 'valid' : 'invalid';
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    this.activePointers.add(event.pointerId);
    if (this.activePointers.size === 1) {
      this.pointerStart = { id: event.pointerId, x: event.clientX, y: event.clientY, cancelled: false };
    } else if (this.pointerStart) {
      this.pointerStart.cancelled = true;
    }
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.pointerStart?.id === event.pointerId && Math.hypot(event.clientX - this.pointerStart.x, event.clientY - this.pointerStart.y) > 7) {
      this.pointerStart.cancelled = true;
    }
    const cell = this.renderer.clientToCell(event.clientX, event.clientY);
    if (!cell) {
      this.hoverCell = undefined;
      this.renderer.clearHover();
      return;
    }
    this.updateHover(cell);
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    const start = this.pointerStart;
    this.activePointers.delete(event.pointerId);
    if (start?.id === event.pointerId) this.pointerStart = undefined;
    if (!start || start.id !== event.pointerId || event.button !== 0) return;
    if (start.cancelled || this.activePointers.size > 0) return;
    const cell = this.renderer.clientToCell(event.clientX, event.clientY);
    if (cell) this.activateCell(cell);
  };

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    this.activePointers.delete(event.pointerId);
    if (this.pointerStart?.id === event.pointerId) this.pointerStart = undefined;
  };

  private activateCell(cell: { x: number; z: number }): void {
    const status = this.placementStatus(cell);
    if (!status.valid) {
      this.showStatus(status.reason);
      this.app.classList.remove('placement-denied');
      requestAnimationFrame(() => this.app.classList.add('placement-denied'));
      return;
    }
    if (!this.currentWorld) return;
    const index = cellIndex(cell.x, cell.z, this.currentWorld.width);
    const existing = this.seeds.find((seed) => seed.x === cell.x && seed.z === cell.z);
    const generatedKind = infillKind(this.currentWorld.roles[index] as CellRole);
    const currentEntry = this.history[this.historyIndex];

    if (this.selectedTool === 'erase') {
      if (existing) {
        const floors = seedFloors(existing);
        if (floors > 1) {
          const nextSeeds = this.seeds.map((seed) => seed.id === existing.id ? { ...seed, floors: floors - 1 } : { ...seed });
          this.commitState(nextSeeds, this.suppressedInfill, currentEntry.nextSeedId, false);
          this.showStatus(`${SEED_LABELS[existing.kind]} lowered to ${floors - 1} ${floors - 1 === 1 ? 'floor' : 'floors'}.`);
        } else {
          const nextSeeds = this.seeds.filter((seed) => seed.id !== existing.id);
          const suppressCell = existing.landmark === false;
          const nextSuppressed = suppressCell
            ? [...new Set([...this.suppressedInfill, index])]
            : this.suppressedInfill;
          this.commitState(nextSeeds, nextSuppressed, currentEntry.nextSeedId, true);
          this.showStatus(`${SEED_LABELS[existing.kind]} removed. The neighborhood is settling again.`);
        }
      } else if (generatedKind) {
        this.commitState(this.seeds, [...new Set([...this.suppressedInfill, index])], currentEntry.nextSeedId, true);
        this.showStatus('Generated building removed.');
      }
      return;
    }

    if (existing) {
      const floors = seedFloors(existing) + 1;
      const nextSeeds = this.seeds.map((seed) => seed.id === existing.id ? { ...seed, floors } : { ...seed });
      this.commitState(nextSeeds, this.suppressedInfill, currentEntry.nextSeedId, false);
      this.showStatus(`${SEED_LABELS[existing.kind]} raised to ${floors} floors.`);
      return;
    }

    if (generatedKind) {
      const promoted: SemanticSeed = {
        id: currentEntry.nextSeedId,
        kind: generatedKind,
        x: cell.x,
        z: cell.z,
        rotation: this.rotationFor(cell, generatedKind),
        floors: 2,
        landmark: false,
      };
      this.commitState([...this.seeds, promoted], this.suppressedInfill, currentEntry.nextSeedId + 1, false);
      this.showStatus(`${SEED_LABELS[generatedKind]} pinned and raised to 2 floors.`);
      return;
    }

    const landmark: SemanticSeed = {
      id: currentEntry.nextSeedId,
      kind: this.selectedTool,
      x: cell.x,
      z: cell.z,
      rotation: this.rotationFor(cell, this.selectedTool),
      floors: 1,
      landmark: true,
    };
    this.commitState(
      [...this.seeds, landmark],
      this.suppressedInfill.filter((suppressed) => suppressed !== index),
      currentEntry.nextSeedId + 1,
      true,
    );
    this.gestureHint.classList.add('is-hidden');
    this.showStatus(`${SEED_LABELS[landmark.kind]} placed. Its neighborhood is taking shape.`);
  }

  private commitState(nextSeeds: SemanticSeed[], suppressedInfill: number[], nextSeedId: number, regenerate: boolean): void {
    const previous = this.history[this.historyIndex];
    this.history = this.history.slice(0, this.historyIndex + 1);
    const next: HistoryEntry = {
      intent: {
        worldSeed: previous.intent.worldSeed,
        seeds: cloneSeeds(nextSeeds),
        suppressedInfill: [...suppressedInfill],
      },
      nextSeedId,
      world: regenerate ? undefined : previous.world,
    };
    this.history.push(next);
    this.historyIndex += 1;
    if (regenerate) {
      this.requestGeneration(previous);
    } else if (next.world) {
      this.currentWorld = next.world;
      this.renderer.setWorld(next.world, this.currentIntent());
      if (this.hoverCell) this.updateHover(this.hoverCell);
    }
    this.updateButtons();
  }

  private restoreHistoryEntry(): void {
    const entry = this.history[this.historyIndex];
    if (entry.world) {
      this.currentWorld = entry.world;
      this.renderer.setWorld(entry.world, this.currentIntent());
      if (this.hoverCell) this.updateHover(this.hoverCell);
    } else {
      this.requestGeneration();
    }
  }

  private readonly undo = (): void => {
    if (this.isGenerating || this.historyIndex <= 0) return;
    this.historyIndex -= 1;
    this.restoreHistoryEntry();
    this.updateButtons();
    this.showStatus('Undone.');
  };

  private readonly redo = (): void => {
    if (this.isGenerating || this.historyIndex >= this.history.length - 1) return;
    this.historyIndex += 1;
    this.restoreHistoryEntry();
    this.updateButtons();
    this.showStatus('Restored.');
  };

  private readonly createNewIsland = (): void => {
    if (this.isGenerating) return;
    const now = performance.now();
    if (this.seeds.length > 0 && now > this.newConfirmationUntil) {
      this.newConfirmationUntil = now + 2400;
      this.showStatus('Click New again to leave this island.');
      return;
    }
    this.history = [{
      intent: { worldSeed: randomSeed(), seeds: [], suppressedInfill: [] },
      nextSeedId: 1,
    }];
    this.historyIndex = 0;
    this.newConfirmationUntil = 0;
    this.requestGeneration();
    this.updateButtons();
    this.showStatus('A new shoreline is taking shape.');
  };

  private readonly toggleInspect = (): void => {
    this.inspectEnabled = !this.inspectEnabled;
    this.inspectButton.setAttribute('aria-pressed', String(this.inspectEnabled));
    this.inspectButton.classList.toggle('is-active', this.inspectEnabled);
    this.inspectPanel.hidden = !this.inspectEnabled;
    this.app.classList.toggle('is-inspecting', this.inspectEnabled);
    this.renderer.setInspectEnabled(this.inspectEnabled);
  };

  private readonly updateInspectStatus = (status: InspectStatus): void => {
    this.inspectPlayButton.textContent = status.playing ? 'Pause' : 'Play';
    if (status.total === 0) {
      this.inspectCounter.textContent = 'No cells to collapse';
      return;
    }
    this.inspectCounter.textContent = `${status.current} / ${status.total} cells resolved`;
    if (!status.event) {
      this.inspectDescription.textContent = 'Purple cells still hold possibilities. The solver will begin at the lowest entropy.';
      return;
    }
    const role = ROLE_LABELS[status.event.state];
    const action = status.event.forced ? 'Propagation forced' : 'Entropy selected';
    this.inspectDescription.textContent = `${action} ${role} from ${status.event.domainSize} possible states (H ${status.event.entropy.toFixed(2)}).`;
  };

  private updateButtons(): void {
    this.undoButton.disabled = this.isGenerating || this.historyIndex <= 0;
    this.redoButton.disabled = this.isGenerating || this.historyIndex >= this.history.length - 1;
    this.newButton.disabled = this.isGenerating;
  }

  private showStatus(message: string): void {
    window.clearTimeout(this.statusTimeout);
    this.statusMessage.textContent = message;
    this.statusMessage.classList.add('is-visible');
    this.statusTimeout = window.setTimeout(() => this.statusMessage.classList.remove('is-visible'), 2400);
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    const shortcuts: Record<string, ToolKind> = { '1': 'home', '2': 'market', '3': 'harbor', '4': 'tower', '5': 'erase' };
    if (shortcuts[event.key]) {
      this.selectTool(shortcuts[event.key]);
      return;
    }
    if (event.key.toLowerCase() === 'z' && (event.metaKey || event.ctrlKey || !event.altKey)) {
      event.preventDefault();
      if (event.shiftKey) this.redo();
      else this.undo();
    } else if (event.key.toLowerCase() === 'y' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      this.redo();
    } else if (event.key.toLowerCase() === 'i') {
      this.toggleInspect();
    } else if (event.code === 'Space' && this.inspectEnabled) {
      event.preventDefault();
      this.renderer.toggleInspectPlayback();
    }
  };
}

new IslandApp();
