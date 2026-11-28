import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { requireUser } from '../lib/auth';
import { grantCredits } from '../lib/credits';
import { bad, hmacHex, timingSafeEqual } from '../lib/util';

/** Credit packs. Prices in cents (USD). Edit freely. */
export const PACKS = [
  { id: 'starter', name: 'Starter', credits: 200, priceCents: 500 },
  { id: 'creator', name: 'Creator', credits: 1000, priceCents: 2000, popular: true },
  { id: 'studio', name: 'Studio', credits: 6000, priceCents: 10000 },
] as const;

const billing = new Hono<AppEnv>();

billing.get('/packs', (c) => c.json({ items: PACKS, enabled: !!c.env.STRIPE_SECRET_KEY }));

/** Create a Stripe Checkout session. Uses the REST API directly (no SDK needed on Workers). */
billing.post('/checkout', async (c) => {
  const user = requireUser(c);
  if (!c.env.STRIPE_SECRET_KEY) bad('Payments are not configured', 503);
  const { packId } = await c.req.json<{ packId: string }>();
  const pack = PACKS.find((p) => p.id === packId);
  if (!pack) bad('Unknown pack');

  const form = new URLSearchParams({
    mode: 'payment',
    success_url: `${c.env.APP_URL}/pricing?success=1`,
    cancel_url: `${c.env.APP_URL}/pricing?canceled=1`,
    client_reference_id: user.id,
    'metadata[user_id]': user.id,
    'metadata[credits]': String(pack.credits),
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': String(pack.priceCents),
    'line_items[0][price_data][product_data][name]': `${pack.name} — ${pack.credits} credits`,
  });
  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.env.STRIPE_SECRET_KEY}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  if (!res.ok) {
    console.error('stripe', await res.text());
    bad('Could not start checkout', 502);
  }
  const session = (await res.json()) as { url: string };
  return c.json({ url: session.url });
});

/** Stripe webhook: verify signature, then grant credits idempotently on checkout.session.completed. */
billing.post('/webhook', async (c) => {
  if (!c.env.STRIPE_WEBHOOK_SECRET) bad('Not configured', 503);
  const payload = await c.req.text();
  const header = c.req.header('Stripe-Signature') ?? '';
  const parts = Object.fromEntries(header.split(',').map((kv) => kv.split('=') as [string, string]));
  const t = parts.t;
  const v1s = header.split(',').filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
  if (!t || !v1s.length || Math.abs(Date.now() / 1000 - Number(t)) > 300) bad('Bad signature', 400);
  const expected = await hmacHex(c.env.STRIPE_WEBHOOK_SECRET, `${t}.${payload}`);
  if (!v1s.some((v) => timingSafeEqual(v, expected))) bad('Bad signature', 400);

  const event = JSON.parse(payload) as {
    type: string;
    data: { object: { id: string; payment_status: string; metadata?: Record<string, string> } };
  };
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const s = event.data.object;
    if (s.payment_status === 'paid' && s.metadata?.user_id) {
      await grantCredits(c.env, s.metadata.user_id, Number(s.metadata.credits), 'purchase', `stripe:${s.id}`);
    }
  }
  return c.json({ received: true });
});

export default billing;
