import type { Capability, Me } from '@docflow/shared';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Fragment, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { api, ApiError } from './api';
import { FullPageSpinner } from '@/components/FullPageSpinner';
import { homeFor } from './people';

export const meQueryKey = ['auth', 'me'] as const;

/** Someone else is signed in now: what was loaded for the last person must not be shown to them */
export function dropOtherPersonsData(queryClient: QueryClient, next: Me | null) {
  const last = queryClient.getQueryData<Me | null>(meQueryKey);
  if (last === undefined || last?.id === next?.id) return;
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' });
}

/** The signed-in user, or null when signed out. */
export function useMe() {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: meQueryKey,
    queryFn: async ({ signal }) => {
      let me: Me | null;
      try {
        me = await api.auth.me(signal);
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) throw err;
        me = null;
      }
      dropOtherPersonsData(queryClient, me);
      return me;
    },
    staleTime: 5 * 60_000,
    // Coming back to a tab always re-checks who is signed in: another tab may have switched account
    refetchOnWindowFocus: 'always',
  });
}

export function useSignOutLocally() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.setQueryData(meQueryKey, null);
    queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' });
  };
}

/** Renders children only for a signed-in user with one of `allow`; otherwise redirects. */
export function RequireAuth({
  allow,
  children,
}: {
  allow?: Capability[];
  children: (me: Me) => ReactNode;
}) {
  const me = useMe();
  const location = useLocation();

  if (me.isPending) return <FullPageSpinner />;
  if (me.isError) throw me.error;
  if (!me.data) {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }
  if (allow && !me.data.capabilities.some((c) => allow.includes(c))) {
    return <Navigate to={homeFor(me.data)} replace />;
  }
  // Keyed by person, so a page never carries over from one account to the next
  return <Fragment key={me.data.id}>{children(me.data)}</Fragment>;
}
