import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { Route } from './+types/generation';
import Avatar from '~/components/Avatar';
import LikeButton from '~/components/LikeButton';
import { api, timeAgo, type Generation } from '~/lib/api';
import { getJson } from '~/lib/api.server';
import { useMe } from '~/lib/auth';

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const gen = await getJson<Generation>(context, request, `/api/generations/${encodeURIComponent(params.id)}`);
  return { gen, origin: new URL(request.url).origin };
}

/** Rich link previews (Discord, X, Slack, iMessage) for shared creations. */
export const meta: Route.MetaFunction = ({ loaderData: data }) => {
  if (!data) return [{ title: 'Not found — Atelier' }];
  const { gen, origin } = data;
  const title = `${gen.prompt.slice(0, 70)}${gen.prompt.length > 70 ? '…' : ''} — Atelier`;
  const desc = `Made with ${gen.modelName}${gen.author ? ` by @${gen.author.username}` : ''} on Atelier.`;
  const out = gen.outputs[0];
  const tags: ReturnType<Route.MetaFunction> = [
    { title },
    { name: 'description', content: desc },
    { property: 'og:title', content: title },
    { property: 'og:description', content: desc },
    { property: 'og:url', content: `${origin}/g/${gen.id}` },
    { name: 'twitter:card', content: 'summary_large_image' },
  ];
  const image = out?.thumbUrl ?? (out?.type === 'image' ? out.url : null);
  if (image) tags.push({ property: 'og:image', content: origin + image });
  if (out?.type === 'video') {
    tags.push({ property: 'og:type', content: 'video.other' }, { property: 'og:video', content: origin + out.url });
  }
  return tags;
};

export default function GenerationPage({ loaderData }: Route.ComponentProps) {
  const me = useMe();
  const nav = useNavigate();
  const [g, setG] = useState(loaderData.gen);
  const [active, setActive] = useState(0);
  const [copied, setCopied] = useState(false);

  const isOwner = !!me && g.author?.username === me.username;
  const out = g.outputs[active];

  const togglePublic = async () =>
    setG(await api<Generation>(`/generations/${g.id}`, { method: 'PATCH', json: { isPublic: !g.isPublic } }));
  const remove = async () => {
    if (!confirm('Delete this creation permanently?')) return;
    await api(`/generations/${g.id}`, { method: 'DELETE' });
    nav('/library');
  };
  const copyPrompt = () =>
    navigator.clipboard.writeText(g.prompt).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });

  return (
    <div className="page detail">
      <div className="detail-media">
        {out?.type === 'video' ? (
          <video key={out.url} src={out.url} poster={out.thumbUrl ?? undefined} controls autoPlay muted loop playsInline />
        ) : out ? (
          <img src={out.url} alt={g.prompt} width={out.width} height={out.height} />
        ) : (
          <div className="empty">{g.status === 'failed' ? g.error : `Status: ${g.status}`}</div>
        )}
        {g.outputs.length > 1 && (
          <div className="thumbs">
            {g.outputs.map((o, i) => (
              <button key={i} className={i === active ? 'on' : ''} onClick={() => setActive(i)} aria-label={`Output ${i + 1}`}>
                <img src={o.thumbUrl ?? o.url} alt="" />
              </button>
            ))}
          </div>
        )}
      </div>

      <aside className="detail-side panel">
        {g.author && (
          <Link to={`/u/${g.author.username}`} className="author-row">
            <Avatar name={g.author.username} url={g.author.avatarUrl} size={36} />
            <div>
              <strong>{g.author.displayName}</strong>
              <div className="muted small" suppressHydrationWarning>
                @{g.author.username} · {timeAgo(g.createdAt)}
              </div>
            </div>
          </Link>
        )}

        <div className="field-label">
          Prompt <button className="link-btn" onClick={copyPrompt}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
        <p className="prompt-text">{g.prompt}</p>
        {g.negativePrompt && (
          <>
            <div className="field-label">Negative prompt</div>
            <p className="prompt-text muted">{g.negativePrompt}</p>
          </>
        )}
        {g.inputUrl && (
          <>
            <div className="field-label">Input image</div>
            <img className="input-thumb" src={g.inputUrl} alt="" />
          </>
        )}

        <dl className="params">
          <dt>Model</dt>
          <dd><Link to={`/models/${g.modelId}`}>{g.modelName}</Link></dd>
          <dt>Size</dt>
          <dd>{out?.width && out?.height ? `${out.width}×${out.height}` : `${g.params.width}×${g.params.height}`}</dd>
          {g.onOwnHardware && (
            <>
              <dt>Ran on</dt>
              <dd>Creator's own GPU (ComfyUI)</dd>
            </>
          )}
          {g.task !== 'custom' && (
            <>
              <dt>Steps</dt>
              <dd>{g.params.steps}</dd>
              <dt>Guidance</dt>
              <dd>{g.params.guidance}</dd>
              <dt>Seed</dt>
              <dd>{g.params.seed}</dd>
            </>
          )}
          {g.task !== 'custom' && g.params.frames ? (
            <>
              <dt>Frames</dt>
              <dd>{g.params.frames} @ {g.params.fps}fps</dd>
            </>
          ) : null}
        </dl>

        <div className="actions">
          {g.isPublic && <LikeButton gen={g} />}
          <Link to={`/create?remix=${g.id}`} className="btn">Remix</Link>
          {out && <a className="btn ghost" href={out.url} download>Download</a>}
        </div>
        {isOwner && (
          <div className="actions owner">
            <button className="btn ghost sm" onClick={togglePublic}>{g.isPublic ? 'Make private' : 'Publish to Explore'}</button>
            <button className="btn ghost sm danger" onClick={remove}>Delete</button>
          </div>
        )}
      </aside>
    </div>
  );
}
