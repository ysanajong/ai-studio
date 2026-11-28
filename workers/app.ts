import { createRequestHandler, RouterContextProvider } from 'react-router';
import { api, reconcile } from '../server';
import type { Env } from '../server/types';
import { cloudflareContext } from '../app/lib/context';

const requestHandler = createRequestHandler(() => import('virtual:react-router/server-build'), import.meta.env.MODE);

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    // JSON API, webhooks and media are handled by Hono; everything else is a React Router page.
    if (pathname === '/api' || pathname.startsWith('/api/') || pathname.startsWith('/media/')) {
      return api.fetch(request, env, ctx);
    }
    const context = new RouterContextProvider();
    context.set(cloudflareContext, { env, ctx });
    return requestHandler(request, context);
  },

  scheduled(_event, env, ctx) {
    ctx.waitUntil(reconcile(env));
  },
} satisfies ExportedHandler<Env>;
