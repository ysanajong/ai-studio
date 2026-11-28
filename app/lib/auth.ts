import { useRevalidator, useRouteLoaderData } from 'react-router';
import type { Me } from './api';

/** The signed-in user, loaded on the server by the root route (null when anonymous). */
export function useMe(): Me | null {
  const data = useRouteLoaderData('root') as { me: Me | null } | undefined;
  return data?.me ?? null;
}

/** Re-run loaders (e.g. to refresh the credit balance after spending). */
export function useRefresh(): () => void {
  const { revalidate } = useRevalidator();
  return () => void revalidate();
}
