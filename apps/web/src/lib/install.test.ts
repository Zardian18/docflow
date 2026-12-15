/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('offers a standalone home-screen launch with both phone icon sizes', () => {
  const html = readFileSync('index.html', 'utf8');
  expect(html).toContain('rel="manifest" href="/app.webmanifest"');
  const manifest = JSON.parse(readFileSync('public/app.webmanifest', 'utf8'));
  expect(manifest).toMatchObject({
    name: 'DocFlow',
    start_url: '/',
    scope: '/',
    display: 'standalone',
  });
  for (const size of [192, 512]) {
    const icon = manifest.icons.find((i: { sizes: string }) => i.sizes === `${size}x${size}`);
    expect(icon.type).toBe('image/png');
    const png = readFileSync(`public${icon.src}`);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
  }
});
