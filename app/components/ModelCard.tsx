import { Link } from 'react-router';
import type { Model } from '~/lib/api';

export default function ModelCard({ m }: { m: Model }) {
  return (
    <Link to={`/models/${m.id}`} className="model-card">
      <div className={`model-cover ${m.kind}`}>
        {m.coverUrl ? <img src={m.coverUrl} alt="" /> : <span className="model-glyph">{m.kind === 'video' ? '▶' : '◆'}</span>}
        <span className="badge">{m.kind}</span>
      </div>
      <div className="model-body">
        <div className="model-title">
          <strong>{m.name}</strong>
          <span className="muted small">{m.author}</span>
        </div>
        <p className="muted small clamp2">{m.description}</p>
        <div className="chips">
          {m.tasks.map((t) => (
            <span key={t} className="chip">{t}</span>
          ))}
        </div>
        <div className="model-foot">
          <span>{m.cost} credits</span>
          <span className="muted">{m.runCount.toLocaleString('en-US')} runs</span>
        </div>
      </div>
    </Link>
  );
}
