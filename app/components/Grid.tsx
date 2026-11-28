import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type Generation, type Page } from '~/lib/api';
import MediaCard from './MediaCard';

/**
 * Masonry grid. The first page is server-rendered (passed in from the route loader);
 * further pages stream in client-side via infinite scroll. Give it `key={apiPath}` so it
 * resets when filters change.
 */
export default function Grid({
  initial,
  apiPath,
  showAuthor = true,
  empty = 'Nothing here yet.',
}: {
  initial: Page<Generation>;
  apiPath: string; // e.g. "/feed?sort=new" (relative to /api)
  showAuthor?: boolean;
  empty?: string;
}) {
  const [items, setItems] = useState(initial.items);
  const [cursor, setCursor] = useState(initial.nextCursor);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);

  const loadMore = useCallback(async () => {
    if (!cursor || loading) return;
    setLoading(true);
    setError(null);
    try {
      const sep = apiPath.includes('?') ? '&' : '?';
      const page = await api<Page<Generation>>(`${apiPath}${sep}cursor=${cursor}&before=${cursor}`);
      setItems((prev) => [...prev, ...page.items]);
      setCursor(page.nextCursor);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [apiPath, cursor, loading]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !cursor) return;
    const io = new IntersectionObserver((entries) => entries[0].isIntersecting && loadMore(), { rootMargin: '800px' });
    io.observe(el);
    return () => io.disconnect();
  }, [loadMore, cursor]);

  return (
    <>
      <div className="masonry">
        {items.map((g) => (
          <MediaCard key={g.id} gen={g} showAuthor={showAuthor} />
        ))}
      </div>
      {!items.length && <div className="empty">{empty}</div>}
      {error && <div className="empty error">{error}</div>}
      {loading && <div className="loader"><span className="spinner" /></div>}
      <div ref={sentinel} />
    </>
  );
}
