/// <reference lib="webworker" />

import { generateWorld } from './generator';
import type { WorkerGenerateRequest, WorkerGenerateResponse } from './types';

const workerScope: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

workerScope.onmessage = (event: MessageEvent<WorkerGenerateRequest>) => {
  if (event.data.type !== 'generate') return;
  const world = generateWorld(event.data.intent, event.data.previousWorld, event.data.previousIntent);
  const response: WorkerGenerateResponse = {
    type: 'generated',
    revision: event.data.revision,
    world,
  };
  workerScope.postMessage(response);
};

export {};
