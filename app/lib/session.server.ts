import { redirect } from 'react-router';

/** Only allow same-site relative redirect targets (prevents open redirects via ?next=). */
export function safeNext(request: Request, fallback = '/create'): string {
  const next = new URL(request.url).searchParams.get('next');
  return next && next.startsWith('/') && !next.startsWith('//') ? next : fallback;
}

/** Redirect, forwarding the session cookie the API set. */
export function redirectWithCookies(to: string, apiResponse: Response) {
  const headers = new Headers();
  for (const c of apiResponse.headers.getSetCookie()) headers.append('Set-Cookie', c);
  return redirect(to, { headers });
}
