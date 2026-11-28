import { Form, Link, useSearchParams, useSubmit } from 'react-router';
import type { Route } from './+types/models';
import ModelCard from '~/components/ModelCard';
import type { Model } from '~/lib/api';
import { getJson } from '~/lib/api.server';

export const meta: Route.MetaFunction = () => [
  { title: 'Model hub — Atelier' },
  { name: 'description', content: 'Open-weight image and video models, ready to run on serverless GPUs.' },
];

export async function loader({ request, context }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const p = new URLSearchParams();
  for (const k of ['kind', 'q', 'sort']) {
    const v = url.searchParams.get(k);
    if (v) p.set(k, v);
  }
  return getJson<{ items: Model[] }>(context, request, `/api/models?${p}`);
}

export default function Models({ loaderData }: Route.ComponentProps) {
  const [sp] = useSearchParams();
  const submit = useSubmit();
  const kind = sp.get('kind') ?? '';
  const sort = sp.get('sort') ?? '';
  const link = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    return `?${n}`;
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Model hub</h1>
        <p className="lead">Curated open-weight models, hosted on serverless GPUs. Pick one and start generating.</p>
      </div>
      <div className="toolbar">
        <div className="seg">
          {['', 'image', 'video'].map((k) => (
            <Link key={k} to={link('kind', k)} preventScrollReset className={kind === k ? 'on' : ''}>
              {k === '' ? 'All' : k === 'image' ? 'Image' : 'Video'}
            </Link>
          ))}
        </div>
        <Form className="search" method="get" preventScrollReset onChange={(e) => submit(e.currentTarget, { replace: true, preventScrollReset: true })}>
          {kind && <input type="hidden" name="kind" value={kind} />}
          {sort && <input type="hidden" name="sort" value={sort} />}
          <input name="q" defaultValue={sp.get('q') ?? ''} placeholder="Search models, authors, tags…" aria-label="Search models" />
        </Form>
        <div className="seg">
          <Link to={link('sort', '')} preventScrollReset className={sort === '' ? 'on' : ''}>Featured</Link>
          <Link to={link('sort', 'popular')} preventScrollReset className={sort === 'popular' ? 'on' : ''}>Most used</Link>
        </div>
      </div>
      {loaderData.items.length ? (
        <div className="model-grid">
          {loaderData.items.map((m) => (
            <ModelCard key={m.id} m={m} />
          ))}
        </div>
      ) : (
        <div className="empty">No models match.</div>
      )}
    </div>
  );
}
