import { describe, expect, it } from 'vitest';
import { CURRENT_TEMPLATE, findTemplate, stepOf } from './template.js';

const V9 = findTemplate(CURRENT_TEMPLATE.key, 9);

describe('new-product artwork', () => {
  it('pins the optional artwork cycle without changing earlier CBM or Phase 2 steps', () => {
    expect(V9.version).toBe(9);
    expect(V9.artworkPreparation).toMatchObject({
      parent: 'cbm',
      creator: 'CREATOR',
      design: 'DESIGN',
      routes: { DESIGN: { SUBMIT: 'CREATOR' } },
    });
    for (let v = 1; v < 9; v++)
      expect(findTemplate(CURRENT_TEMPLATE.key, v).artworkPreparation).toBeUndefined();
    expect(stepOf(V9, 'cbm')).toEqual(stepOf(findTemplate(CURRENT_TEMPLATE.key, 8), 'cbm'));
    expect(V9.steps.filter((s) => s.phase !== 1)).toEqual(
      findTemplate(CURRENT_TEMPLATE.key, 8).steps.filter((s) => s.phase !== 1),
    );
  });
});
