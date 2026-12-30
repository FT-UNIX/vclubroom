// Types for soak-verdict.mjs (#829), for its test.
export const WARM_UP_S: number;
export const MAX_GROWTH_MB_PER_HOUR: number;
export function usedMb(stat: string): number | null;
export function samples(csv: string): [number, number][];
export function growthPerHour(points: [number, number][], warmUp?: number): number | null;
export function verdict(points: [number, number][], restarts: number, oomKilled: boolean):
  { pass: boolean; peak: number; growth: number | null; samples: number; reasons: string[] };
