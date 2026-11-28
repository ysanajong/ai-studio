import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api, type Generation } from '~/lib/api';
import { useMe } from '~/lib/auth';

export default function LikeButton({ gen, compact }: { gen: Generation; compact?: boolean }) {
  const me = useMe();
  const nav = useNavigate();
  const [liked, setLiked] = useState(gen.liked);
  const [count, setCount] = useState(gen.likeCount);

  const toggle = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!me) return nav(`/login?next=${encodeURIComponent(location.pathname)}`);
    const next = !liked;
    setLiked(next);
    setCount((c) => c + (next ? 1 : -1));
    try {
      await api(`/generations/${gen.id}/like`, { method: next ? 'POST' : 'DELETE' });
    } catch {
      setLiked(!next);
      setCount((c) => c + (next ? -1 : 1));
    }
  };

  return (
    <button className={`like ${liked ? 'on' : ''} ${compact ? 'compact' : ''}`} onClick={toggle} aria-pressed={liked} aria-label="Like">
      <svg viewBox="0 0 24 24" width={compact ? 15 : 18} height={compact ? 15 : 18} aria-hidden>
        <path
          d="M12 21s-7.5-4.6-9.5-9.2C1.2 8.7 3.2 5 6.8 5c2.1 0 3.6 1.2 5.2 3 1.6-1.8 3.1-3 5.2-3 3.6 0 5.6 3.7 4.3 6.8C19.5 16.4 12 21 12 21z"
          fill={liked ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth="1.8"
        />
      </svg>
      <span>{count}</span>
    </button>
  );
}
