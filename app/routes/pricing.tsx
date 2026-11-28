import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import type { Route } from './+types/pricing';
import { api, type Pack } from '~/lib/api';
import { getJson } from '~/lib/api.server';
import { useMe } from '~/lib/auth';

export const meta: Route.MetaFunction = () => [
  { title: 'Pricing — Atelier' },
  { name: 'description', content: 'Pay-as-you-go credits. No subscription, credits never expire.' },
];

export async function loader({ request, context }: Route.LoaderArgs) {
  return getJson<{ items: Pack[]; enabled: boolean }>(context, request, '/api/billing/packs');
}

export default function Pricing({ loaderData: { items: packs, enabled } }: Route.ComponentProps) {
  const me = useMe();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const buy = async (packId: string) => {
    if (!me) return nav('/signup?next=/pricing');
    setBusy(packId);
    setError('');
    try {
      const { url } = await api<{ url: string }>('/billing/checkout', { method: 'POST', json: { packId } });
      window.location.href = url;
    } catch (e) {
      setError((e as Error).message);
      setBusy('');
    }
  };

  return (
    <div className="page">
      <div className="page-head center">
        <h1>Simple, pay-as-you-go credits</h1>
        <p className="lead">No subscription. Credits never expire. Failed jobs are refunded automatically.</p>
        {sp.get('success') && <div className="alert ok">Payment received. Your credits have been added.</div>}
        {error && <div className="alert">{error}</div>}
      </div>
      <div className="pricing">
        {packs.map((p) => (
          <div key={p.id} className={`panel price-card ${p.popular ? 'popular' : ''}`}>
            {p.popular && <span className="badge">Most popular</span>}
            <h3>{p.name}</h3>
            <div className="price">${(p.priceCents / 100).toFixed(0)}</div>
            <div className="muted">{p.credits.toLocaleString('en-US')} credits</div>
            <ul>
              <li>≈ {Math.floor(p.credits / 2).toLocaleString('en-US')} FLUX images</li>
              <li>≈ {Math.floor(p.credits / 10).toLocaleString('en-US')} video clips</li>
              <li>Commercial use per model license</li>
            </ul>
            <button className="btn block" disabled={!enabled || busy === p.id} onClick={() => buy(p.id)}>
              {!enabled ? 'Coming soon' : busy === p.id ? 'Redirecting…' : 'Buy credits'}
            </button>
          </div>
        ))}
      </div>
      <div className="panel cost-table">
        <h3>What things cost</h3>
        <table>
          <tbody>
            <tr><td>SDXL image</td><td>1 credit</td></tr>
            <tr><td>FLUX.1 schnell image</td><td>2 credits</td></tr>
            <tr><td>LTX-Video clip (~4s)</td><td>10 credits</td></tr>
            <tr><td>Wan 2.1 clip (~5s)</td><td>12 credits</td></tr>
          </tbody>
        </table>
        <p className="muted small">Larger resolutions and longer clips cost proportionally more. The exact price is shown before you generate.</p>
      </div>
    </div>
  );
}
