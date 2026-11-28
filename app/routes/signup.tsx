import { Form, Link, redirect, useNavigation, useSearchParams } from 'react-router';
import type { Route } from './+types/signup';
import { callApi, tryJson } from '~/lib/api.server';
import { redirectWithCookies, safeNext } from '~/lib/session.server';

export const meta: Route.MetaFunction = () => [{ title: 'Sign up — Atelier' }];

export async function loader({ request, context }: Route.LoaderArgs) {
  if (await tryJson(context, request, '/api/auth/me')) throw redirect(safeNext(request));
  return null;
}

export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  const res = await callApi(context, request, '/api/auth/signup', {
    method: 'POST',
    json: {
      email: String(form.get('email') ?? ''),
      username: String(form.get('username') ?? ''),
      password: String(form.get('password') ?? ''),
    },
  });
  if (!res.ok) return { error: ((await res.json()) as { error: string }).error };
  return redirectWithCookies(safeNext(request), res);
}

export default function Signup({ actionData }: Route.ComponentProps) {
  const busy = useNavigation().state !== 'idle';
  const [sp] = useSearchParams();
  return (
    <div className="auth">
      <Form method="post" className="panel auth-card">
        <h1>Create your studio</h1>
        <p className="muted">Start with 50 free credits, no card required.</p>
        <label className="field-label" htmlFor="email">Email</label>
        <input id="email" name="email" type="email" autoComplete="email" required />
        <label className="field-label" htmlFor="username">Username</label>
        <input
          id="username"
          name="username"
          pattern="[a-z0-9_]{3,24}"
          title="3-24 characters: lowercase letters, numbers, underscore"
          minLength={3}
          maxLength={24}
          autoComplete="username"
          onInput={(e) => (e.currentTarget.value = e.currentTarget.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
          required
        />
        <label className="field-label" htmlFor="password">Password</label>
        <input id="password" name="password" type="password" minLength={8} autoComplete="new-password" required />
        {actionData?.error && <div className="alert">{actionData.error}</div>}
        <button className="btn block lg" disabled={busy}>{busy ? 'Creating…' : 'Sign up'}</button>
        <p className="muted small center">
          Already have an account? <Link to={`/login${sp.size ? `?${sp}` : ''}`}>Log in</Link>
        </p>
      </Form>
    </div>
  );
}
