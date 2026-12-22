import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, errorMessage, setUnauthorizedHandler } from './api';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(status: number, body?: unknown) {
  const fetchMock = vi.fn(
    async () => new Response(body === undefined ? null : JSON.stringify(body), { status }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('api client', () => {
  it('sends credentials and JSON, and parses the response', async () => {
    const fetchMock = stubFetch(200, {
      id: '6f1a8d2e-3b4c-4d5e-8f90-123456789abc',
      name: 'A. Mehta',
      email: 'a@t.co',
      employeeCode: null,
      teams: [],
      capabilities: ['ADMIN'],
    });
    await expect(api.auth.login({ email: 'a@t.co', password: 'x' })).resolves.toMatchObject({
      capabilities: ['ADMIN'],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/v1\/auth\/login$/),
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
      }),
    );
  });

  it('turns error bodies into ApiError with code, message and details', async () => {
    stubFetch(409, { error: 'NAME_TAKEN', message: 'A buyer with this name already exists' });
    const err = await api.buyers.create({ name: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: 'NAME_TAKEN' });
    expect(errorMessage(err)).toBe('A buyer with this name already exists');
  });

  it('explains a 429 from a host in front of the API, but keeps the API’s own message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('error code: 1015', { status: 429 })),
    );
    const busy = await api.auth.me().catch((e: unknown) => e);
    expect(busy).toMatchObject({ status: 429, code: 'BUSY' });
    expect(errorMessage(busy)).toMatch(/busy/);
    stubFetch(429, { error: 'RATE_LIMITED', message: 'Too many attempts.' });
    const limited = await api.auth.me().catch((e: unknown) => e);
    expect(limited).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
  });

  it('calls the sign-out handler on 401, except for quiet requests', async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    stubFetch(401, { error: 'UNAUTHORIZED', message: 'Please sign in' });
    await api.auth.me().catch(() => {});
    expect(handler).not.toHaveBeenCalled();
    await api.buyers.list({}).catch(() => {});
    expect(handler).toHaveBeenCalledOnce();
  });

  it('reports network failures in plain words', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    const err = await api.ping().catch((e) => e);
    expect(errorMessage(err)).toMatch(/could not reach the server/i);
  });
});
