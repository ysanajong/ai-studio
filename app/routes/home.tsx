import { Form, Link, useSearchParams } from 'react-router';
import type { Route } from './+types/home';
import Grid from '~/components/Grid';
import type { Generation, Page } from '~/lib/api';
import { getJson } from '~/lib/api.server';
import { useMe } from '~/lib/auth';

export const meta: Route.MetaFunction = () => [
  { title: 'Atelier — open AI creative studio' },
  { name: 'description', content: 'Create images and videos with open AI models. Explore, remix and share.' },
  { property: 'og:title', content: 'Atelier — open AI creative studio' },
];

function feedQuery(url: URL) {
  const p = new URLSearchParams({ sort: url.searchParams.get('sort') === 'new' ? 'new' : 'top' });
  const kind = url.searchParams.get('kind');
  if (kind === 'image' || kind === 'video') p.set('kind', kind);
  const q = url.searchParams.get('q')?.trim();
  if (q) p.set('q', q);
  return `/feed?${p}`;
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const apiPath = feedQuery(new URL(request.url));
  return { apiPath, feed: await getJson<Page<Generation>>(context, request, `/api${apiPath}`) };
}

/** Build a link that changes one search param while keeping the others. */
function useParamLink() {
  const [sp] = useSearchParams();
  return (key: string, value: string) => {
    const next = new URLSearchParams(sp);
    if (value) next.set(key, value);
    else next.delete(key);
    const s = next.toString();
    return s ? `?${s}` : '.';
  };
}

export default function Explore({ loaderData }: Route.ComponentProps) {
  const me = useMe();
  const [sp] = useSearchParams();
  const link = useParamLink();
  const kind = sp.get('kind') ?? '';
  const sort = sp.get('sort') === 'new' ? 'new' : 'top';

  return (
    <div className="page">
      <section className="hero">
        <h1>
          Make something <em>beautiful</em>
          <br /> with open models.
        </h1>
        <p className="lead">
          Generate images and videos with FLUX, SDXL, Wan and LTX-Video. Remix anything you see, share what you make.
        </p>
        <div className="hero-cta">
          <Link to="/create" className="btn lg">Start creating</Link>
          {!me && <Link to="/signup" className="btn ghost lg">Get 50 free credits</Link>}
        </div>
      </section>

      <div className="toolbar">
        <div className="seg">
          {(['', 'image', 'video'] as const).map((k) => (
            <Link key={k} to={link('kind', k)} preventScrollReset className={kind === k ? 'on' : ''}>
              {k === '' ? 'All' : k === 'image' ? 'Images' : 'Videos'}
            </Link>
          ))}
        </div>
        <Form className="search" method="get" preventScrollReset>
          {kind && <input type="hidden" name="kind" value={kind} />}
          {sort === 'new' && <input type="hidden" name="sort" value="new" />}
          <input name="q" defaultValue={sp.get('q') ?? ''} placeholder="Search prompts…" aria-label="Search prompts" />
        </Form>
        <div className="seg">
          <Link to={link('sort', '')} preventScrollReset className={sort === 'top' ? 'on' : ''}>Trending</Link>
          <Link to={link('sort', 'new')} preventScrollReset className={sort === 'new' ? 'on' : ''}>Newest</Link>
        </div>
      </div>

      <Grid key={loaderData.apiPath} initial={loaderData.feed} apiPath={loaderData.apiPath} empty="No creations yet — be the first." />
    </div>
  );
}
