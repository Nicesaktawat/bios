export const MAX_COUNTERS = 5;
const STEP = 10_000n; // 0.01 USDC

/**
 * Fixed rule: accept anything at or above the current ask, otherwise meet the member halfway.
 * The ask never goes below the floor. Any LLM layered on top later must still go through this.
 */
export function respond(state: { ask: bigint; counters: number }, target: bigint, floor: bigint) {
  if (target >= state.ask) return { accept: true as const, price: state.ask };
  if (state.counters >= MAX_COUNTERS) return { accept: false as const, ask: state.ask, counters: state.counters };
  const half = ((state.ask + target) / 2n + STEP - 1n) / STEP * STEP;
  const ask = half < floor ? floor : half > state.ask ? state.ask : half;
  return { accept: false as const, ask, counters: state.counters + 1 };
}
