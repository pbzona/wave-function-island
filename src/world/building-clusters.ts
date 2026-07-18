import type { SeedKind, SemanticSeed } from './types';

const DIRECTIONS = [
  { x: 0, z: 1 },
  { x: 1, z: 0 },
  { x: 0, z: -1 },
  { x: -1, z: 0 },
] as const;

export interface BuildingCluster {
  id: number;
  kind: SeedKind;
  members: SemanticSeed[];
  focal: SemanticSeed;
}

export interface HarborFrontage {
  id: string;
  clusterId: number;
  rotation: number;
  members: SemanticSeed[];
  focal: SemanticSeed;
}

export interface BuildingGroups {
  clusters: BuildingCluster[];
  clusterBySeedId: Map<number, BuildingCluster>;
  harborFrontages: HarborFrontage[];
}

function positionKey(x: number, z: number): string {
  return `${x},${z}`;
}

function comparePosition(a: SemanticSeed, b: SemanticSeed): number {
  return a.z - b.z || a.x - b.x || a.id - b.id;
}

function centeredMember(members: readonly SemanticSeed[]): SemanticSeed {
  const positions = new Set(members.map((member) => positionKey(member.x, member.z)));
  const boundaryMembers = members.filter((member) => DIRECTIONS.some(
    (direction) => !positions.has(positionKey(member.x + direction.x, member.z + direction.z)),
  ));
  const candidates = boundaryMembers.length > 0 ? boundaryMembers : members;
  const centerX = members.reduce((sum, member) => sum + member.x, 0) / members.length;
  const centerZ = members.reduce((sum, member) => sum + member.z, 0) / members.length;
  return [...candidates].sort((a, b) => {
    const aDistance = (a.x - centerX) ** 2 + (a.z - centerZ) ** 2;
    const bDistance = (b.x - centerX) ** 2 + (b.z - centerZ) ** 2;
    return aDistance - bDistance || comparePosition(a, b);
  })[0];
}

function buildHarborFrontages(cluster: BuildingCluster): HarborFrontage[] {
  if (cluster.kind !== 'harbor') return [];
  const byPosition = new Map(cluster.members.map((member) => [positionKey(member.x, member.z), member]));
  const unvisited = new Set(cluster.members.map((member) => member.id));
  const frontages: HarborFrontage[] = [];

  while (unvisited.size > 0) {
    const start = cluster.members.find((member) => unvisited.has(member.id));
    if (!start) break;
    const rotation = ((start.rotation % DIRECTIONS.length) + DIRECTIONS.length) % DIRECTIONS.length;
    const direction = DIRECTIONS[rotation];
    const tangent = { x: direction.z, z: -direction.x };
    const queue = [start];
    const members: SemanticSeed[] = [];
    unvisited.delete(start.id);

    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) break;
      members.push(current);
      for (const side of [-1, 1]) {
        const neighbor = byPosition.get(positionKey(current.x + tangent.x * side, current.z + tangent.z * side));
        if (!neighbor || !unvisited.has(neighbor.id)) continue;
        const neighborRotation = ((neighbor.rotation % DIRECTIONS.length) + DIRECTIONS.length) % DIRECTIONS.length;
        if (neighborRotation !== rotation) continue;
        unvisited.delete(neighbor.id);
        queue.push(neighbor);
      }
    }

    members.sort(comparePosition);
    frontages.push({
      id: `${cluster.id}:${rotation}:${Math.min(...members.map((member) => member.id))}`,
      clusterId: cluster.id,
      rotation,
      members,
      focal: centeredMember(members),
    });
  }

  return frontages.sort((a, b) => a.rotation - b.rotation || comparePosition(a.members[0], b.members[0]));
}

export function contextUnitCount(memberCount: number): number {
  return Math.min(4, Math.ceil(memberCount / 3));
}

export function groupBuildings(seeds: readonly SemanticSeed[]): BuildingGroups {
  const ordered = [...seeds].sort((a, b) => a.id - b.id || comparePosition(a, b));
  const byPosition = new Map(ordered.map((seed) => [positionKey(seed.x, seed.z), seed]));
  const unvisited = new Set(ordered.map((seed) => seed.id));
  const clusters: BuildingCluster[] = [];
  const clusterBySeedId = new Map<number, BuildingCluster>();

  while (unvisited.size > 0) {
    const start = ordered.find((seed) => unvisited.has(seed.id));
    if (!start) break;
    const queue = [start];
    const members: SemanticSeed[] = [];
    unvisited.delete(start.id);

    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) break;
      members.push(current);
      for (const direction of DIRECTIONS) {
        const neighbor = byPosition.get(positionKey(current.x + direction.x, current.z + direction.z));
        if (!neighbor || neighbor.kind !== start.kind || !unvisited.has(neighbor.id)) continue;
        unvisited.delete(neighbor.id);
        queue.push(neighbor);
      }
    }

    members.sort(comparePosition);
    const cluster: BuildingCluster = {
      id: Math.min(...members.map((member) => member.id)),
      kind: start.kind,
      members,
      focal: centeredMember(members),
    };
    clusters.push(cluster);
    for (const member of members) clusterBySeedId.set(member.id, cluster);
  }

  clusters.sort((a, b) => a.id - b.id || a.kind.localeCompare(b.kind));
  return {
    clusters,
    clusterBySeedId,
    harborFrontages: clusters.flatMap(buildHarborFrontages),
  };
}
