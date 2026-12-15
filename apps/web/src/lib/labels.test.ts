import { describe, expect, it } from 'vitest';
import { clockText } from './labels';

describe('tracker start date', () => {
  it('displays the India calendar day on both sides of midnight', () => {
    const previous = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      expect(clockText({ since: '2026-12-03T18:29:59.999Z', days: 1 })).toBe(
        '1 day · since 3 Dec 2026',
      );
      expect(clockText({ since: '2026-12-03T18:30:00.000Z', days: 0 })).toBe(
        '0 days · since 4 Dec 2026',
      );
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
});
