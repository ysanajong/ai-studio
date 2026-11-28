import { Link, redirect, useSearchParams } from 'react-router';
import type { Route } from './+types/library';
import Grid from '~/components/Grid';
import type { Generation, Page } from '~/lib/api';
import { callApi } from '~/lib/api.server';

export const meta: Route.MetaFunction = () => [{ title: 'My library — Atelier' }];

export async function loader({ request, context }: Route.LoaderArgs) {
  const kind = new URL(request.url).searchParams.get('kind');
  const apiPath = `/generations?limit=40${kind === 'image' || kind === 'video' ? `&kind=${kind}` : ''}`;
  const res = await callApi(context, request, `/api${apiPath}`);
  if (res.status === 401) throw redirect('/login?next=/library');
  return { apiPath, page: (await res.json()) as Page<Generation> };
}

export default function Library({ loaderData }: Route.ComponentProps) {
  const [sp] = useSearchParams();
  const kind = sp.get('kind') ?? '';
  return (
    <div className="page">
      <div className="page-head">
        <h1>My library</h1>
        <p className="lead">Everything you've generated, public and private.</p>
      </div>
      <div className="toolbar">
        <div className="seg">
          {['', 'image', 'video'].map((k) => (
            <Link key={k} to={k ? `?kind=${k}` : '?'} preventScrollReset className={kind === k ? 'on' : ''}>
              {k === '' ? 'All' : k === 'image' ? 'Images' : 'Videos'}
            </Link>
          ))}
        </div>
        <Link to="/create" className="btn sm push-right">New creation</Link>
      </div>
      <Grid key={loaderData.apiPath} initial={loaderData.page} apiPath={loaderData.apiPath} showAuthor={false} empty="You haven't made anything yet." />
    </div>
  );
}
