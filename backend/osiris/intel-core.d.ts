// Types for the intel resolver module (intel-core.js).
//
// The route handlers guard with `ALLOWED_TYPES.has(type)` before indexing
// RESOLVERS, but that is a runtime check TS cannot follow — inferring the map
// from JS gives it six exact keys and no index signature. Declaring the map as
// string-keyed is what the guard already guarantees.

export interface IntelNode {
  id: string;
  label?: string;
  type?: string;
  [key: string]: unknown;
}

export interface IntelLink {
  source: string;
  target: string;
  label?: string;
  [key: string]: unknown;
}

export interface ResolveResult {
  nodes: IntelNode[];
  links: IntelLink[];
}

export type Resolver = (
  id: string,
  properties?: Record<string, string>,
) => Promise<ResolveResult>;

export const RESOLVERS: Record<string, Resolver>;
export const ALLOWED_TYPES: Set<string>;

export function isRateLimited(ip: string, limit?: number, windowMs?: number): boolean;
export function sanitizeId(id: string): string;

/** Lazily loads the OpenSanctions index; safe to call on every request. */
export function ensureSanctions(): Promise<unknown>;

export function intelStatus(): {
  sanctions_entries: number;
  sanctions_loaded_at: string | null;
  wikidata_cache_size: number;
};
