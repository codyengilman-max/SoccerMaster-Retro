/**
 * Reversible visual rollout flag for the Cast 03 art update (DEVIN_PROMPT.md).
 * Enabled by default; `?cast03=0` in the URL or `setCast03Enabled(false)` reverts to legacy visuals
 * without affecting gameplay, physics, saves, progression, or story logic.
 */
let override: boolean | null = null;

export function isCast03Enabled(): boolean {
  if (override !== null) return override;
  if (typeof window !== 'undefined' && window.location?.search) {
    const v = new URLSearchParams(window.location.search).get('cast03');
    if (v === '0' || v === 'false') return false;
    if (v === '1' || v === 'true') return true;
  }
  return true;
}

export function setCast03Enabled(enabled: boolean | null): void {
  override = enabled;
}
