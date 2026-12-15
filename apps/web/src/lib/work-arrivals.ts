import type { Notice } from '@docflow/shared';

type Snapshot = {
  viewerId: string;
  assignmentIds: string[];
  notices: Pick<Notice, 'id' | 'kind'>[];
};

/** Holder-interval identities, unlike task IDs, change on a real return/reopening. */
export function arrivalTracker(account: string) {
  let seen: Set<string> | undefined;
  return (work: Snapshot) => {
    if (work.viewerId !== account) {
      seen = undefined;
      return [];
    }
    const ids = [
      ...work.assignmentIds,
      ...work.notices.filter((n) => n.kind === 'PRIVATE_MESSAGE').map((n) => n.id),
    ];
    const fresh = seen ? ids.filter((id) => !seen!.has(id)) : [];
    seen ??= new Set();
    for (const id of ids) seen.add(id);
    return fresh;
  };
}

export const workPollInterval = 60_000;
