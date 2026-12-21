/**
 * Cloudflare Pages Function: forwards `https://tridentlifeline.pages.dev/api/*` to the API on
 * Render (D46). The browser then talks only to the site's own origin, so the session cookie is
 * first-party; browsers that block third-party cookies (Safari/iOS always, Chrome by setting)
 * dropped it when the app called onrender.com directly, which bounced people back to login.
 *
 * Pages builds this from the repo root's `functions/` folder and runs it only for `/api/*`.
 * The page's own CSP (`connect-src 'self'`) already covers these requests.
 */

/** The API's origin. The Pages variable `VITE_API_BASE_URL` (also a build variable) wins. */
const DEFAULT_API_ORIGIN = 'https://docflow-xayj.onrender.com';

/** Hop-by-hop or Cloudflare-internal request headers that must not reach the API. */
const DROP_HEADERS = [
  'host',
  'cookie2',
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
];

interface Context {
  request: Request;
  env: { VITE_API_BASE_URL?: string };
}

export const onRequest = async ({ request, env }: Context): Promise<Response> => {
  const url = new URL(request.url);
  const apiOrigin = new URL(env.VITE_API_BASE_URL || DEFAULT_API_ORIGIN).origin;
  const target = new URL(url.pathname.replace(/^\/api(?=\/|$)/, '') || '/', apiOrigin);
  target.search = url.search;

  const headers = new Headers(request.headers);
  const clientIp = request.headers.get('cf-connecting-ip');
  for (const name of DROP_HEADERS) headers.delete(name);
  // The person's own address, so the API's per-address sign-in limits keep working
  if (clientIp) headers.set('x-forwarded-for', clientIp);

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  return fetch(target, {
    method: request.method,
    headers,
    body: hasBody ? request.body : undefined,
    redirect: 'manual',
  });
};
