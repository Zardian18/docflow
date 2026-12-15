import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Phase3Clock } from './Phase3Clock';

it('labels the active day, then shows the final day and both milestone dates', () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-12-03T18:30:00Z'));
    const render = (sailedOn: string | null) =>
      renderToStaticMarkup(<Phase3Clock tracker={{ confirmedOn: '2026-12-03', sailedOn }} />);
    expect(render(null)).toContain('Day 2');
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
    const final = render('2026-12-04');
    expect(final).toContain('Final · Day 2');
    expect(final).toContain('Invoice confirmed 2026-12-03');
    expect(final).toContain('Sailed 2026-12-04');
  } finally {
    vi.useRealTimers();
  }
});
