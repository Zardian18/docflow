import { expect, it } from 'vitest';
import { phase3Elapsed } from './phase3.js';

it('counts confirmation as Day 1, rolls at India midnight, and freezes on the sailing date', () => {
  const running = { confirmedOn: '2026-12-03', sailedOn: null };
  expect(phase3Elapsed(running, new Date('2026-12-03T18:29:59Z'))).toBe(1);
  expect(phase3Elapsed(running, new Date('2026-12-03T18:30:00Z'))).toBe(2);
  expect(phase3Elapsed({ ...running, sailedOn: '2026-12-04' }, new Date('2027-01-01Z'))).toBe(2);
  expect(
    phase3Elapsed({ ...running, sailedOn: running.confirmedOn }, new Date('2027-01-01Z')),
  ).toBe(1);
});
