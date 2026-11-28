import { useRef, useState } from 'react';
import { redirect } from 'react-router';
import type { Route } from './+types/settings';
import Avatar from '~/components/Avatar';
import { api, timeAgo, uploadImage, type BridgeConnection, type Me } from '~/lib/api';
import { callApi, getJson } from '~/lib/api.server';
import { useRefresh } from '~/lib/auth';

export const meta: Route.MetaFunction = () => [{ title: 'Settings — Atelier' }];

interface LedgerItem {
  amount: number;
  reason: string;
  createdAt: number;
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const res = await callApi(context, request, '/api/auth/me');
  if (res.status === 401) throw redirect('/login?next=/settings');
  const me = (await res.json()) as Me;
  const [ledger, bridges] = await Promise.all([
    getJson<{ items: LedgerItem[] }>(context, request, '/api/auth/me/ledger'),
    getJson<{ items: BridgeConnection[] }>(context, request, '/api/bridge/connections'),
  ]);
  return { me, ledger: ledger.items, bridges: bridges.items, origin: new URL(request.url).origin };
}

export default function Settings({ loaderData: { me, ledger, bridges, origin } }: Route.ComponentProps) {
  const refresh = useRefresh();
  const [displayName, setDisplayName] = useState(me.displayName ?? '');
  const [bio, setBio] = useState(me.bio ?? '');
  const [avatar, setAvatar] = useState<{ key: string; url: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const save = async () => {
    setError('');
    try {
      await api('/auth/me', { method: 'PATCH', json: { displayName, bio, avatarKey: avatar?.key } });
      refresh();
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="page narrow">
      <h1>Settings</h1>
      <div className="panel form">
        <div className="avatar-edit">
          <Avatar name={me.username} url={avatar?.url ?? me.avatarUrl} size={72} />
          <button className="btn ghost sm" onClick={() => fileRef.current?.click()}>Change avatar</button>
          <input
            ref={fileRef}
            type="file"
            hidden
            accept="image/png,image/jpeg,image/webp"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                setAvatar(await uploadImage(f));
              } catch (err) {
                setError((err as Error).message);
              }
            }}
          />
        </div>
        <label className="field-label" htmlFor="dn">Display name</label>
        <input id="dn" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={48} />
        <label className="field-label" htmlFor="bio">Bio</label>
        <textarea id="bio" rows={3} value={bio} onChange={(e) => setBio(e.target.value)} maxLength={280} />
        <label className="field-label">Email</label>
        <input value={me.email} disabled />
        {error && <div className="alert">{error}</div>}
        <button className="btn" onClick={save}>{saved ? 'Saved ✓' : 'Save changes'}</button>
      </div>

      <ComfyConnections initial={bridges} origin={origin} isAdmin={me.isAdmin} />

      <h2 className="section-title">Credits · {me.credits.toLocaleString('en-US')}</h2>
      <div className="panel">
        <table className="ledger">
          <tbody>
            {ledger.map((l, i) => (
              <tr key={i}>
                <td className="cap">{l.reason}</td>
                <td className={l.amount > 0 ? 'pos' : 'neg'}>{l.amount > 0 ? `+${l.amount}` : l.amount}</td>
                <td className="muted" suppressHydrationWarning>{timeAgo(l.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ComfyConnections({ initial, origin, isAdmin }: { initial: BridgeConnection[]; origin: string; isAdmin: boolean }) {
  const [items, setItems] = useState(initial);
  const [name, setName] = useState('');
  const [platform, setPlatform] = useState(false);
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const reload = () => api<{ items: BridgeConnection[] }>('/bridge/connections').then((r) => setItems(r.items));
  const command = created ? `python atelier_bridge.py --server ${origin} --token ${created.token}` : '';

  const create = async () => {
    setError('');
    try {
      const r = await api<{ name: string; token: string }>('/bridge/connections', {
        method: 'POST',
        json: { name: name || undefined, platform },
      });
      setCreated(r);
      setName('');
      reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const revoke = async (id: string) => {
    if (!confirm('Revoke this connection? The bridge using it will stop working.')) return;
    await api(`/bridge/connections/${id}`, { method: 'DELETE' });
    reload();
  };

  return (
    <>
      <h2 className="section-title" id="comfyui">ComfyUI connections</h2>
      <div className="panel form">
        <p className="muted small">
          Run generations on your own GPU, for free, through a ComfyUI running on your computer. The bridge only makes
          outbound connections, so you don't need port forwarding or to expose ComfyUI.
        </p>
        <ol className="steps">
          <li>Start ComfyUI as usual (default <code>http://127.0.0.1:8188</code>).</li>
          <li>
            Download <a href="/atelier_bridge.txt" download="atelier_bridge.py">atelier_bridge.py</a> (Python 3.9+, no
            dependencies), or <code>curl -o atelier_bridge.py {origin}/atelier_bridge.txt</code>.
          </li>
          <li>Create a connection below and run the command it shows.</li>
        </ol>

        {items.length > 0 && (
          <table className="ledger bridges">
            <tbody>
              {items.map((b) => (
                <tr key={b.id}>
                  <td>
                    <span className={`dot ${b.online ? 'online' : ''}`} /> <strong>{b.name}</strong>
                    {b.platform && <span className="chip">platform pool</span>}
                    <div className="muted small" suppressHydrationWarning>
                      {b.online ? 'Online' : b.lastSeenAt ? `Last seen ${timeAgo(b.lastSeenAt)}` : 'Never connected'}
                      {b.info?.device ? ` · ${b.info.device}` : ''}
                      {b.info?.vram_gb ? ` · ${b.info.vram_gb} GB` : ''}
                      {b.info?.comfyui ? ` · ComfyUI ${b.info.comfyui}` : ''}
                    </div>
                  </td>
                  <td>
                    <button className="btn ghost sm danger" onClick={() => revoke(b.id)}>Revoke</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {created ? (
          <div className="token-box">
            <div className="field-label">Run this on the machine with ComfyUI</div>
            <pre className="mono">{command}</pre>
            <div className="actions">
              <button
                className="btn sm"
                onClick={() => navigator.clipboard.writeText(command).then(() => setCopied(true))}
              >
                {copied ? 'Copied ✓' : 'Copy command'}
              </button>
              <button className="btn ghost sm" onClick={() => { setCreated(null); setCopied(false); }}>Done</button>
            </div>
            <p className="muted small">This token is shown only once. Treat it like a password.</p>
          </div>
        ) : (
          <div className="inline-form">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. Desktop 4090" maxLength={48} aria-label="Connection name" />
            {isAdmin && (
              <label className="toggle">
                <input type="checkbox" checked={platform} onChange={(e) => setPlatform(e.target.checked)} />
                <span>Platform pool</span>
              </label>
            )}
            <button className="btn" onClick={create}>Create connection</button>
          </div>
        )}
        {error && <div className="alert">{error}</div>}
      </div>
    </>
  );
}
