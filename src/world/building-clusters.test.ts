import { describe, expect, it } from 'vitest';
import { contextUnitCount, groupBuildings } from './building-clusters';
import type { SemanticSeed } from './types';

describe('groupBuildings', () => {
  it('joins only cardinally adjacent buildings of the same kind', () => {
    const groups = groupBuildings([
      { id: 1, kind: 'home', x: 10, z: 10, rotation: 0 },
      { id: 2, kind: 'home', x: 11, z: 10, rotation: 0 },
      { id: 3, kind: 'home', x: 12, z: 11, rotation: 0 },
      { id: 4, kind: 'market', x: 12, z: 10, rotation: 0 },
    ]);

    expect(groups.clusters.map((cluster) => cluster.members.map((member) => member.id))).toEqual([[1, 2], [3], [4]]);
    expect(groups.clusterBySeedId.get(1)).toBe(groups.clusterBySeedId.get(2));
    expect(groups.clusterBySeedId.get(2)).not.toBe(groups.clusterBySeedId.get(4));
  });

  it('chooses the shape-centered member independently of input order', () => {
    const seeds: SemanticSeed[] = [
      { id: 8, kind: 'market', x: 12, z: 10, rotation: 0 },
      { id: 3, kind: 'market', x: 10, z: 10, rotation: 0 },
      { id: 6, kind: 'market', x: 11, z: 10, rotation: 0 },
    ];
    const forward = groupBuildings(seeds).clusters[0];
    const reverse = groupBuildings([...seeds].reverse()).clusters[0];

    expect(forward.id).toBe(3);
    expect(forward.focal.id).toBe(6);
    expect(reverse.focal.id).toBe(6);
  });

  it('keeps a shape-centered focal on an exposed cluster cell', () => {
    const seeds = Array.from({ length: 9 }, (_, index) => ({
      id: index + 1,
      kind: 'market' as const,
      x: 10 + (index % 3),
      z: 10 + Math.floor(index / 3),
      rotation: 0,
    }));
    const focal = groupBuildings(seeds).clusters[0].focal;
    expect(focal.id).toBe(2);
    expect(focal.id).not.toBe(5);
  });

  it('groups harbor frontage runs by facing direction', () => {
    const groups = groupBuildings([
      { id: 1, kind: 'harbor', x: 10, z: 10, rotation: 0 },
      { id: 2, kind: 'harbor', x: 11, z: 10, rotation: 0 },
      { id: 3, kind: 'harbor', x: 11, z: 9, rotation: 1 },
      { id: 4, kind: 'harbor', x: 11, z: 8, rotation: 1 },
    ]);

    expect(groups.clusters).toHaveLength(1);
    expect(groups.harborFrontages.map((frontage) => [frontage.rotation, frontage.members.length])).toEqual([[0, 2], [1, 2]]);
    expect(groups.harborFrontages.map((frontage) => frontage.focal.id)).toEqual([1, 4]);
  });
});

describe('contextUnitCount', () => {
  it('scales once per three members and caps at four units', () => {
    expect([1, 2, 3, 4, 6, 7, 12, 20].map(contextUnitCount)).toEqual([1, 1, 1, 2, 2, 3, 4, 4]);
  });
});
