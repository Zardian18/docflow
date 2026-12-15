/** Never infer the database from the application environment or a dotenv file. */
export function galleryTarget(
  mode?: string,
  connection?: string,
  expected?: string,
  localPglite = false,
) {
  if (mode !== 'test' || !connection || !expected)
    throw new Error('Require NODE_ENV=test, GALLERY_DATABASE_URL and --target host:port/database.');
  let u: URL;
  try {
    u = new URL(connection);
  } catch {
    throw new Error('Invalid gallery connection string.');
  }
  const name = u.pathname.slice(1);
  if (
    !['postgres:', 'postgresql:'].includes(u.protocol) ||
    !u.hostname ||
    u.hash ||
    !/^[a-z0-9_]+$/.test(name) ||
    (!/(^|_)(test|gallery|e2e)(_|$)/.test(name) &&
      !(
        localPglite &&
        name === 'postgres' &&
        u.hostname === '127.0.0.1' &&
        u.port &&
        u.port !== '5432'
      )) ||
    expected !== `${u.hostname}:${u.port || '5432'}/${name}` ||
    (u.search && u.search !== '?sslmode=verify-full') ||
    (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) &&
      u.search !== '?sslmode=verify-full')
  )
    throw new Error('Refusing target: verify exact host, port, test database name and TLS.');
  return name;
}
