/// <reference lib="webworker" />

import { generateWorld } from './generator';
import type { WorkerGenerateRequest, WorkerGenerateResponse, WorldIntent, WorldSnapshot } from './types';

const workerScope: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;
let previousIntent: WorldIntent | undefined;
let previousWorld: WorldSnapshot | undefined;

workerScope.onmessage = (event: MessageEvent<WorkerGenerateRequest>) => {
  if (event.data.type !== 'generate') return;
  const world = generateWorld(event.data.intent, previousWorld, previousIntent);
  previousIntent = {
    worldSeed: event.data.intent.worldSeed,
    seeds: event.data.intent.seeds.map((seed) => ({ ...seed })),
  };
  previousWorld = world;
  const response: WorkerGenerateResponse = {
    type: 'generated',
    revision: event.data.revision,
    world,
  };
  workerScope.postMessage(response);
};

export {};
