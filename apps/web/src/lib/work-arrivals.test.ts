import { describe, expect, it } from 'vitest';
import { arrivalTracker } from './work-arrivals';

const msg = (id: string, unread = true) => ({ id, kind: 'PRIVATE_MESSAGE' as const, unread });
describe('dashboard arrival identity', () => {
  it('silences backlog, read-state changes, payment proofs, disappearance and identical snapshots', () => {
    const receive = arrivalTracker('me');
    const old = { viewerId: 'me', assignmentIds: ['first'], notices: [msg('old')] };
    expect(receive(old)).toEqual([]);
    expect(
      receive({ ...old, notices: [msg('old', false), { id: 'proof', kind: 'PAYMENT_PROOF' }] }),
    ).toEqual([]);
    expect(receive({ ...old, assignmentIds: [] })).toEqual([]);
    expect(receive(old)).toEqual([]);
    expect(receive({ ...old, assignmentIds: ['reopened'], notices: [msg('new')] })).toEqual([
      'reopened',
      'new',
    ]);
  });
  it('never compares dashboard snapshots across a changed sign-in', () => {
    const receive = arrivalTracker('one');
    expect(receive({ viewerId: 'one', assignmentIds: [], notices: [] })).toEqual([]);
    expect(receive({ viewerId: 'two', assignmentIds: ['other'], notices: [] })).toEqual([]);
    expect(receive({ viewerId: 'one', assignmentIds: ['backlog'], notices: [] })).toEqual([]);
  });
});
