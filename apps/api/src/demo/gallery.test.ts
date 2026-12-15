import { describe, expect, it } from 'vitest';
import { galleryTarget } from './gallery-target.js';

describe('explicit gallery target', () => {
  const url = 'postgres://localhost:5432/docflow_test';
  const expected = 'localhost:5432/docflow_test';
  it('requires authenticated TLS for a remote target', () => {
    const named = 'db.example.test:5432/docflow_gallery';
    const remote = 'postgres://db.example.test/docflow_gallery';
    expect(() => galleryTarget('test', remote, named)).toThrow();
    expect(galleryTarget('test', remote + '?sslmode=verify-full', named)).toBe('docflow_gallery');
  });
  it('isolates the local WASM default-name exception', () => {
    const t = '127.0.0.1:25850/postgres';
    expect(() => galleryTarget('test', 'postgres://' + t, t)).toThrow();
    expect(galleryTarget('test', 'postgres://' + t, t, true)).toBe('postgres');
    for (const other of ['127.0.0.1:5432/postgres', 'elsewhere:25850/postgres'])
      expect(() => galleryTarget('test', 'postgres://' + other, other, true)).toThrow();
  });
  it('accepts only an independently named test target', () => {
    expect(galleryTarget('test', url, expected)).toBe('docflow_test');
    for (const [mode, db, target] of [
      ['production', url, expected],
      ['test', url, 'other:5432/docflow_test'],
      ['test', url.replace('_test', ''), expected.replace('_test', '')],
      ['test', url + '?host=production', expected],
    ])
      expect(() => galleryTarget(mode, db, target)).toThrow();
  });
});
