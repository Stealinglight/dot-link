import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { Bridge } from './bridge.ts';
import { activationRecordSchema } from './sharing-activation.ts';
import { subscriptionArguments } from './subscription-response-error.ts';

// Read the old snapshot for identity checks and rollback. There is deliberately
// no sender, challenge, renewal or activation of a dedicated callback here.
const subscription = z.object({ id: z.string(), url: z.string(), secret: z.string(), expiresAt: z.number(),
  receipt: z.string().uuid().optional(), sharingChoice: z.string().uuid().optional() });
const leaseHistoryLimit = 16;
const leaseEvent = z.object({
  at: z.number(), kind: z.enum(['created', 'renewed', 'registration_failed', 'renewal_failed', 'unsubscribed', 'callback_gone']),
  requestedAt: z.number().optional(), requestedTtlMs: z.number().int().positive().nullable().optional(),
  expiresAt: z.number().optional(),
  reason: z.enum(['challenge_failed', 'verification_busy', 'subscription_conflict', 'subscription_changed', 'subscription_expired', 'internal_error']).optional(),
});

export const previousNotificationFields = {
  subscription: subscription.optional(),
  leaseHistory: z.array(leaseEvent).max(leaseHistoryLimit).optional(),
  legacyRecipient: z.string().nullable().optional(),
};
const previous = z.object(previousNotificationFields);
type Previous = z.infer<typeof previous>;

const previousActivation = activationRecordSchema.extend({
  reminder: z.object({id: z.string().uuid(), createdAt: z.string().datetime()}).optional(),
});

export function matchesPreviousRecipient(path: string, bridge: Bridge, state: Previous & {
  notifications: {audience?: string; received_at?: string}[];
}, choice: string) {
  const old = state.subscription;
  if (!old || old.sharingChoice !== choice) return true;
  if (!old.receipt) return false;
  try {
    const file = join(dirname(path), 'notification-sharing-activation.json');
    const request = previousActivation.parse(JSON.parse(readFileSync(file, 'utf8')));
    if (request.delivery !== 'complete' && request.delivery !== 'accepted' && !request.reminder) return false;
    const destination = bridge.inputDestination();
    if (!destination || request.key !== createHash('sha256').update(
      JSON.stringify(['notification-input-v1', choice, destination.id])).digest('hex')) return false;
    // A renewed URL after an unsubscribe is a new recipient. Require the
    // current conversation to have covered the earlier notification grant.
    const grant = state.leaseHistory?.find(e => e.kind === 'created' || e.kind === 'renewed');
    const first = state.notifications.find(n => n.audience === old.receipt && n.received_at);
    const anchor = Math.min(grant?.at ?? Infinity, first?.received_at ? Date.parse(first.received_at) : Infinity,
      Date.parse(request.createdAt), old.expiresAt);
    return !!bridge.notificationAudience(anchor);
  } catch { return false; }
}

const stop = z.object({
  name: z.literal('notification.created'),
  arguments: z.object({session_id: z.literal('personal-g2')}).strict(),
  delivery: z.object({mode:z.literal('webhook'), url:z.string().max(2048)}).strict(),
});

// A delayed stop applies to the original choice, never to a new opt-in.
export function previousStop(input: unknown, state: Previous, choice: string | undefined, now: number) {
  const p = subscriptionArguments(stop, input);
  const old = state.subscription;
  if (!old || old.url !== p.delivery.url) return;
  const event = {kind: 'unsubscribed' as const, at: now, expiresAt: old.expiresAt};
  return {subscription: undefined, activationStoppedFor: old.sharingChoice ?? choice,
    leaseHistory: [...(state.leaseHistory ?? []), event].slice(-leaseHistoryLimit)};
}
