// Typed re-export. The implementation lives in backend/osiris/ssrf-guard.js —
// see the note at the top of that file for why it is plain JS.
export {
  parseIPv4,
  validateHost,
  safeFetch,
  isRateLimited,
  getClientIp,
} from '@/backend/osiris/ssrf-guard.js';

export interface ValidationResult {
  ok: boolean;
  reason?: string;
  /** Resolved IPs (literal input or DNS answers). Empty if validation failed before resolution. */
  resolved?: string[];
}
