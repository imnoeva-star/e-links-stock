export const SUBSCRIPTION_GRACE_DAYS = 7;
export const SUBSCRIPTION_TRIAL_DAYS = 7;

export type SubscriptionStatus = "trialing" | "active" | "past_due" | "suspended" | "cancelled";

export type SubscriptionAccess = {
  allowed: boolean;
  effectiveStatus: SubscriptionStatus | "grace" | "expired";
  graceEndsAt: Date | null;
};

export function getSubscriptionAccess(
  subscription: {
    status: SubscriptionStatus;
    startsAt: Date;
    expiresAt: Date | null;
    graceDays: number;
  },
  now = new Date(),
): SubscriptionAccess {
  if (subscription.status === "suspended" || subscription.startsAt > now) {
    return { allowed: false, effectiveStatus: subscription.status, graceEndsAt: null };
  }

  if (!subscription.expiresAt) {
    const allowed = subscription.status === "active";
    return { allowed, effectiveStatus: allowed ? "active" : "expired", graceEndsAt: null };
  }

  const graceEndsAt = new Date(subscription.expiresAt.getTime() + subscription.graceDays * 86400000);
  const allowed = now <= graceEndsAt;
  const effectiveStatus = !allowed
    ? "expired"
    : now > subscription.expiresAt
      ? "grace"
      : subscription.status;

  return { allowed, effectiveStatus, graceEndsAt };
}
