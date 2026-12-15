import { describe, expect, it } from 'vitest';
import { CURRENT_TEMPLATE, findTemplate, stepOf } from './template.js';

describe('new-product artwork', () => {
  it('pins the optional artwork cycle without changing earlier CBM or Phase 2 steps', () => {
    expect(CURRENT_TEMPLATE.version).toBe(9);
    expect(CURRENT_TEMPLATE.artworkPreparation).toMatchObject({
      parent: 'cbm',
      creator: 'CREATOR',
      design: 'DESIGN',
      review: 'REGULATION',
    });
    for (let v = 1; v < 9; v++)
      expect(findTemplate(CURRENT_TEMPLATE.key, v).artworkPreparation).toBeUndefined();
    expect(stepOf(CURRENT_TEMPLATE, 'cbm')).toEqual(
      stepOf(findTemplate(CURRENT_TEMPLATE.key, 8), 'cbm'),
    );
    expect(CURRENT_TEMPLATE.steps.filter((s) => s.phase !== 1)).toEqual(
      findTemplate(CURRENT_TEMPLATE.key, 8).steps.filter((s) => s.phase !== 1),
    );
  });
});
