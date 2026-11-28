import { Link, useSearchParams } from 'react-router';
import type { Route } from './+types/profile';
import Avatar from '~/components/Avatar';
import Grid from '~/components/Grid';
import type { Generation, Page, Profile as P } from '~/lib/api';
import { getJson } from '~/lib/api.server';
import { useMe } from '~/lib/auth';

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const username = encodeURIComponent(params.username.toLowerCase());
  const sort = new URL(request.url).searchParams.get('sort') === 'top' ? 'top' : 'new';
  const apiPath = `/feed?user=${username}&sort=${sort}&days=3650`;
  const [profile, feed] = await Promise.all([
    getJson<P>(context, request, `/api/users/${username}`),
    getJson<Page<Generation>>(context, request, `/api${apiPath}`),
  ]);
  return { profile, feed, apiPath };
}

export const meta: Route.MetaFunction = ({ loaderData: data }) =>
  data
    ? [
        { title: `${data.profile.displayName} (@${data.profile.username}) — Atelier` },
        { name: 'description', content: data.profile.bio ?? `${data.profile.stats.works} creations on Atelier.` },
      ]
    : [{ title: 'User not found — Atelier' }];

export default function Profile({ loaderData: { profile: p, feed, apiPath } }: Route.ComponentProps) {
  const me = useMe();
  const [sp] = useSearchParams();
  const sort = sp.get('sort') === 'top' ? 'top' : 'new';

  return (
    <div className="page">
      <section className="profile-head">
        <Avatar name={p.username} url={p.avatarUrl} size={88} />
        <div>
          <h1>{p.displayName}</h1>
          <div className="muted">@{p.username} · joined {new Date(p.createdAt).toLocaleDateString('en-US')}</div>
          {p.bio && <p className="bio">{p.bio}</p>}
          <div className="stats">
            <span><strong>{p.stats.works}</strong> creations</span>
            <span><strong>{p.stats.likes}</strong> likes</span>
          </div>
        </div>
        {me?.username === p.username && <Link to="/settings" className="btn ghost sm push-right">Edit profile</Link>}
      </section>
      <div className="toolbar">
        <div className="seg">
          <Link to="?" preventScrollReset className={sort === 'new' ? 'on' : ''}>Latest</Link>
          <Link to="?sort=top" preventScrollReset className={sort === 'top' ? 'on' : ''}>Most liked</Link>
        </div>
      </div>
      <Grid key={apiPath} initial={feed} apiPath={apiPath} showAuthor={false} empty="No public creations yet." />
    </div>
  );
}
