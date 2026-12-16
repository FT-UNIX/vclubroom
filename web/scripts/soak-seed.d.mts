// Types for soak-seed.mjs (#829), for its test.
export function totp(base32: string, at?: number): string;
export function writeSeed(file: string, values: Record<string, string>): void;
export class SeedError extends Error { constructor(step: string, status?: number); }
