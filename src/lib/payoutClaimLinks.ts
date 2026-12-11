type PaidPayout = {
  payout_tx_hash: string | null;
  net_amount_usdc: number | string;
  processed_at: string | null;
};

type VestedClaim = {
  submissionId: string;
  earnedUsdc: number;
  vestsAt: string | null;
  vested: boolean;
};

/** FIFO: assign each vested claim the payout tx that likely covered it (batched wallet withdrawals). */
export function mapClaimPayoutTxHashes(
  claims: VestedClaim[],
  paidPayouts: PaidPayout[],
): Map<string, string | null> {
  const sortedClaims = [...claims]
    .filter((c) => c.vested)
    .sort((a, b) => Date.parse(String(a.vestsAt ?? 0)) - Date.parse(String(b.vestsAt ?? 0)));
  const sortedPayouts = [...paidPayouts]
    .filter((p) => p.payout_tx_hash)
    .sort((a, b) => Date.parse(String(a.processed_at ?? 0)) - Date.parse(String(b.processed_at ?? 0)));

  const result = new Map<string, string | null>();
  let payoutIdx = 0;
  let payoutRemaining = 0;
  let currentTx: string | null = null;

  for (const claim of sortedClaims) {
    let remaining = claim.earnedUsdc;
    while (remaining > 0.000_001 && payoutIdx < sortedPayouts.length) {
      if (payoutRemaining <= 0) {
        const p = sortedPayouts[payoutIdx];
        currentTx = p.payout_tx_hash as string;
        payoutRemaining = Number(p.net_amount_usdc);
        payoutIdx += 1;
      }
      const applied = Math.min(remaining, payoutRemaining);
      remaining -= applied;
      payoutRemaining -= applied;
    }
    result.set(claim.submissionId, remaining <= 0.000_001 ? currentTx : null);
  }
  return result;
}