import { useRef } from 'react';
import { Link } from 'react-router';
import type { Generation } from '~/lib/api';
import Avatar from './Avatar';
import LikeButton from './LikeButton';

/** Feed tile. Videos show a poster and play muted on hover. */
export default function MediaCard({ gen, showAuthor = true }: { gen: Generation; showAuthor?: boolean }) {
  const out = gen.outputs[0];
  const vref = useRef<HTMLVideoElement>(null);
  const ratio = out?.width && out?.height ? `${out.width} / ${out.height}` : '1 / 1';

  return (
    <article className="card">
      <Link to={`/g/${gen.id}`} className="card-media" style={{ aspectRatio: ratio }}>
        {out?.type === 'video' ? (
          <video
            ref={vref}
            src={out.url}
            poster={out.thumbUrl ?? undefined}
            muted
            loop
            playsInline
            preload="none"
            onMouseEnter={() => vref.current?.play().catch(() => {})}
            onMouseLeave={() => vref.current?.pause()}
          />
        ) : out ? (
          <img src={out.thumbUrl ?? out.url} alt={gen.prompt} loading="lazy" />
        ) : (
          <div className="card-empty">{gen.status}</div>
        )}
        {gen.kind === 'video' && <span className="badge">▶ Video</span>}
        {gen.outputs.length > 1 && <span className="badge right">{gen.outputs.length}</span>}
      </Link>
      <div className="card-overlay">
        <p className="card-prompt">{gen.prompt}</p>
        <div className="card-meta">
          {showAuthor && gen.author ? (
            <Link to={`/u/${gen.author.username}`} className="card-author">
              <Avatar name={gen.author.username} url={gen.author.avatarUrl} size={20} />
              {gen.author.displayName}
            </Link>
          ) : (
            <span className="muted small">{gen.modelName}</span>
          )}
          <LikeButton gen={gen} compact />
        </div>
      </div>
    </article>
  );
}
