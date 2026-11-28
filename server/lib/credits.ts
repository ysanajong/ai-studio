import type { Env } from '../types';
import { id, now } from './util';

/**
 * Atomically deduct credits. Returns false if balance is insufficient.
 * The conditional UPDATE guarantees the balance never goes negative under concurrent requests.
 */
export async function spendCredits(env: Env, userId: string, amount: number, ref: string): Promise<boolean> {
  const res = await env.DB.prepare('UPDATE users SET credits = credits - ?1 WHERE id = ?2 AND credits >= ?1')
    .bind(amount, userId)
    .run();
  if (!res.meta.changes) return false;
  await env.DB.prepare('INSERT INTO credit_ledger (id,user_id,amount,reason,ref,created_at) VALUES (?,?,?,?,?,?)')
    .bind(id('tx_'), userId, -amount, 'generation', `spend:${ref}`, now())
    .run();
  return true;
}

/** Idempotent grant: the unique `ref` guarantees a given event only credits once. */
export async function grantCredits(env: Env, userId: string, amount: number, reason: string, ref: string): Promise<boolean> {
  const ins = await env.DB.prepare(
    'INSERT OR IGNORE INTO credit_ledger (id,user_id,amount,reason,ref,created_at) VALUES (?,?,?,?,?,?)',
  )
    .bind(id('tx_'), userId, amount, reason, ref, now())
    .run();
  if (!ins.meta.changes) return false;
  await env.DB.prepare('UPDATE users SET credits = credits + ? WHERE id = ?').bind(amount, userId).run();
  return true;
}

/** Refund a failed generation exactly once. */
export async function refundGeneration(env: Env, genId: string): Promise<void> {
  const row = await env.DB.prepare(
    'UPDATE generations SET refunded = 1 WHERE id = ? AND refunded = 0 RETURNING user_id, cost',
  )
    .bind(genId)
    .first<{ user_id: string; cost: number }>();
  if (row && row.cost > 0) await grantCredits(env, row.user_id, row.cost, 'refund', `refund:${genId}`);
}
