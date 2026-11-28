import { createContext } from 'react-router';
import type { Env } from '../../server/types';

/** Typed router context carrying the Worker's bindings into loaders/actions (React Router v8 context API). */
export const cloudflareContext = createContext<{ env: Env; ctx: ExecutionContext }>();
