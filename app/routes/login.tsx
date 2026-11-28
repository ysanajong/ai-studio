import { Form, Link, redirect, useNavigation, useSearchParams } from 'react-router';
import type { Route } from './+types/login';
import { callApi, tryJson } from '~/lib/api.server';
import { redirectWithCookies, safeNext } from '~/lib/session.server';

export const meta: Route.MetaFunction = () => [{ title: 'Log in — Atelier' }];

export async function loader({ request, context }: Route.LoaderArgs) {
  if (await tryJson(context, request, '/api/auth/me')) throw redirect(safeNext(request));
  return null;
}

export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData();
  const res = await callApi(context, request, '/api/auth/login', {
    method: 'POST',
    json: { login: String(form.get('login') ?? ''), password: String(form.get('password') ?? '') },
  });
  if (!res.ok) return { error: ((await res.json()) as { error: string }).error };
  return redirectWithCookies(safeNext(request), res);
}

export default function Login({ actionData }: Route.ComponentProps) {
  const busy = useNavigation().state !== 'idle';
  const [sp] = useSearchParams();
  return (
    <div className="auth">
      <Form method="post" className="panel auth-card">
        <h1>Welcome back</h1>
        <label className="field-label" htmlFor="login">Email or username</label>
        <input id="login" name="login" autoComplete="username" required />
        <label className="field-label" htmlFor="password">Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required />
        {actionData?.error && <div className="alert">{actionData.error}</div>}
        <button className="btn block lg" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
        <p className="muted small center">
          New here? <Link to={`/signup${sp.size ? `?${sp}` : ''}`}>Create an account</Link>
        </p>
      </Form>
    </div>
  );
}
