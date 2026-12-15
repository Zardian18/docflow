// Explicit owner command only. Never read .env, migrate, seed accounts or use the app DB URL.
import { parseArgs } from 'node:util';
import { isAbsolute } from 'node:path';
import { localStorageFromEnv, storageFromEnv } from './app.js';
import { createDb } from './db/client.js';
import { seedGallery } from './demo/gallery.js';
import { galleryTarget } from './demo/gallery-target.js';
import { loadEnv } from './env.js';

const { values } = parseArgs({
  options: {
    target: { type: 'string' },
    apply: { type: 'boolean' },
    'dry-run': { type: 'boolean' },
    'local-pglite': { type: 'boolean' },
  },
});
if (values.apply && values['dry-run']) throw new Error('Choose --dry-run or --apply.');
const url = process.env.GALLERY_DATABASE_URL;
const name = galleryTarget(process.env.NODE_ENV, url, values.target, values['local-pglite']);
const env = loadEnv({
  ...process.env,
  DATABASE_URL: url,
  DATABASE_URL_DIRECT: undefined,
  LOG_LEVEL: 'silent',
});
if (
  env.STORAGE_DRIVER === 'local'
    ? !env.LOCAL_STORAGE_DIR || !isAbsolute(env.LOCAL_STORAGE_DIR)
    : !env.B2_BUCKET ||
      !/(^|[-_])(test|gallery)([-_]|$)/i.test(env.B2_BUCKET) ||
      !env.B2_ENDPOINT ||
      !env.B2_APPLICATION_KEY ||
      !env.B2_KEY_ID ||
      !env.B2_REGION
)
  throw new Error(
    'Require an absolute test storage directory or a dedicated configured test/gallery bucket.',
  );
const { db, pool } = createDb(url!);
try {
  const report = await seedGallery(
    db,
    localStorageFromEnv(env)?.storage ?? storageFromEnv(env),
    env,
    name,
    !!values.apply,
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  // Driver errors can include bind parameters (or configuration). Never dump them to the console.
  const message =
    error instanceof Error &&
    error.constructor === Error &&
    !('cause' in error) &&
    !('code' in error)
      ? error.message
      : 'Database or storage operation failed. Check the independently verified test target and permissions.';
  console.error(message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
