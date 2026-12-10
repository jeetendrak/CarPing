export interface FulfilmentClaim {
  orderId: string;
  provider: string;
  providerPaymentId: string;
}

export class InMemoryFulfilmentClaimStore {
  private claims = new Map<string, FulfilmentClaim>();

  async claim(claim: FulfilmentClaim): Promise<
    { claimed: true } | { claimed: false; reason: 'already_claimed' | 'payment_reused' }
  > {
    const key = `${claim.provider}:${claim.providerPaymentId}`;
    const existing = this.claims.get(key);
    if (!existing) {
      this.claims.set(key, { ...claim });
      return { claimed: true };
    }
    if (
      existing.orderId === claim.orderId &&
      existing.provider === claim.provider &&
      existing.providerPaymentId === claim.providerPaymentId
    ) {
      return { claimed: false, reason: 'already_claimed' };
    }
    return { claimed: false, reason: 'payment_reused' };
  }
}
