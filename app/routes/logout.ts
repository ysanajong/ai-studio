import { redirect } from 'react-router';
import type { Route } from './+types/logout';
import { callApi } from '~/lib/api.server';
import { redirectWithCookies } from '~/lib/session.server';

export async function action({ request, context }: Route.ActionArgs) {
  return redirectWithCookies('/', await callApi(context, request, '/api/auth/logout', { method: 'POST' }));
}

export function loader() {
  return redirect('/');
}
