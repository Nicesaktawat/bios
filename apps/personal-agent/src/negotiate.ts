const STEP = 10_000n;
const MAX_ROUNDS = 6;

export type Round = { bid: bigint; counter?: bigint };

/** Opening bid as a percentage of the group price. The member picks the style. */
export const STYLES = { quick: 96n, balanced: 92n, firm: 86n } as const;
export type Style = keyof typeof STYLES;

/** Fixed rule: open below the group price, move halfway each round, never bid above the ceiling. */
export async function negotiate<T>(
  groupPrice: bigint, ceiling: bigint, style: Style, ask: (bid: bigint) => Promise<{ deal: T } | { counter: bigint }>,
): Promise<{ deal: T; rounds: Round[] }> {
  const cap = groupPrice < ceiling ? groupPrice : ceiling;
  const rounds: Round[] = [];
  let bid = groupPrice * STYLES[style] / 100n / STEP * STEP;
  if (bid > cap) bid = cap;
  while (rounds.length < MAX_ROUNDS) {
    const answer = await ask(bid);
    if ("deal" in answer) {
      rounds.push({ bid });
      return { deal: answer.deal, rounds };
    }
    const { counter } = answer;
    rounds.push({ bid, counter });
    // One round is kept to take the lab's last price.
    const close = counter - bid <= STEP || rounds.length >= MAX_ROUNDS - 1;
    const next = close ? counter : (bid + counter) / 2n / STEP * STEP;
    if (next > cap) {
      if (bid === cap) break;
      bid = cap;
    } else {
      bid = next > bid ? next : counter;
      if (bid > cap) break;
    }
  }
  throw new Error("No price within your limit");
}
