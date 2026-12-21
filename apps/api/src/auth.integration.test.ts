import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import type { Db } from './db/client.js';
import { SESSION_COOKIE } from './plugins/auth.js';
import { testEnv } from './test-helpers.js';
import {
  Client,
  createEmployee,
  resetDb,
  setupTestDb,
  TEST_DB_URL,
  TEST_PASSWORD,
  testApp,
} from './test-db.js';

describe.skipIf(!TEST_DB_URL)('auth', () => {
  let db: Db;
  let end: () => Promise<void>;
  let app: Awaited<ReturnType<typeof testApp>>;

  beforeAll(async () => {
    const setup = await setupTestDb();
    db = setup.db;
    end = () => setup.pool.end();
    app = await testApp(db);
  });
  afterAll(async () => {
    await app.close();
    await end();
  });
  beforeEach(async () => {
    await resetDb(db);
    await createEmployee(db, {
      name: 'A. Mehta',
      email: 'admin@docflow.test',
      capabilities: ['ADMIN'],
    });
  });

  describe('login', () => {
    it('signs in by email (case-insensitive) and sets a Secure, HttpOnly, SameSite=None cookie', async () => {
      const res = await new Client(app).post('/v1/auth/login', {
        email: '  Admin@DocFlow.TEST ',
        password: TEST_PASSWORD,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ email: 'admin@docflow.test', capabilities: ['ADMIN'] });
      const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE);
      expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'None', path: '/' });
    });

    it('gives the same generic error for an unknown email and a wrong password', async () => {
      const unknown = await new Client(app).post('/v1/auth/login', {
        email: 'nobody@docflow.test',
        password: TEST_PASSWORD,
      });
      const wrong = await new Client(app).post('/v1/auth/login', {
        email: 'admin@docflow.test',
        password: 'wrong-password-123',
      });
      expect(unknown.statusCode).toBe(401);
      expect(wrong.statusCode).toBe(401);
      expect(unknown.json()).toEqual(wrong.json());
    });

    it('refuses deactivated employees and employees without a password yet', async () => {
      await createEmployee(db, {
        name: 'Gone',
        email: 'gone@docflow.test',
        teams: ['REGULATION'],
        active: false,
      });
      await createEmployee(db, {
        name: 'New',
        email: 'new@docflow.test',
        teams: ['REGULATION'],
        password: false,
      });
      for (const email of ['gone@docflow.test', 'new@docflow.test']) {
        const res = await new Client(app).post('/v1/auth/login', {
          email,
          password: TEST_PASSWORD,
        });
        expect(res.statusCode).toBe(401);
      }
    });

    it('does not authenticate by employee code (D4)', async () => {
      const res = await new Client(app).post('/v1/auth/login', {
        email: 'EMP-0231',
        password: TEST_PASSWORD,
      });
      expect(res.statusCode).toBe(400);
    });
  });

  describe('session', () => {
    it('me returns the user; logout revokes the session server-side', async () => {
      const client = await new Client(app).login('admin@docflow.test');
      const stolenCookie = client.cookie;
      expect((await client.get('/v1/auth/me')).json()).toMatchObject({ name: 'A. Mehta' });

      expect((await client.post('/v1/auth/logout')).statusCode).toBe(204);
      const replay = new Client(app);
      replay.cookie = stolenCookie;
      expect((await replay.get('/v1/auth/me')).statusCode).toBe(401);
    });

    it('signing in again ends the session the browser already had (Phase 7 finding 6)', async () => {
      const client = await new Client(app).login('admin@docflow.test');
      const before = client.cookie;
      await client.login('admin@docflow.test');
      expect(client.cookie).not.toBe(before);
      const old = new Client(app);
      old.cookie = before;
      expect((await old.get('/v1/auth/me')).statusCode).toBe(401);
      expect((await client.get('/v1/auth/me')).statusCode).toBe(200);
    });

    it('rejects a missing or forged cookie with 401', async () => {
      expect((await new Client(app).get('/v1/auth/me')).statusCode).toBe(401);
      const forged = new Client(app);
      forged.cookie = `${SESSION_COOKIE}=not-a-real-token`;
      expect((await forged.get('/v1/auth/me')).statusCode).toBe(401);
    });

    it('expires sessions after the TTL', async () => {
      const shortApp = await buildApp({
        env: testEnv({ DATABASE_URL: TEST_DB_URL ?? '', SESSION_TTL_HOURS: 0.0000001 }),
        db,
      });
      const client = await new Client(shortApp).login('admin@docflow.test');
      await new Promise((r) => setTimeout(r, 20));
      expect((await client.get('/v1/auth/me')).statusCode).toBe(401);
      await shortApp.close();
    });
  });

  describe('CSRF protection (cookie is SameSite=None)', () => {
    it('rejects state-changing requests from another origin', async () => {
      const evil = new Client(app, 'https://evil.example');
      const res = await evil.post('/v1/auth/login', {
        email: 'admin@docflow.test',
        password: TEST_PASSWORD,
      });
      expect(res.statusCode).toBe(403);
    });

    it('rejects non-JSON bodies', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        headers: {
          origin: testEnv().WEB_ORIGIN,
          'content-type': 'application/x-www-form-urlencoded',
        },
        payload: 'email=admin%40docflow.test&password=x',
      });
      expect(res.statusCode).toBe(403);
    });
  });

  describe('passwords', () => {
    it('change-password checks the current one and signs out other devices', async () => {
      const laptop = await new Client(app).login('admin@docflow.test');
      const phone = await new Client(app).login('admin@docflow.test');

      const wrong = await laptop.post('/v1/auth/change-password', {
        currentPassword: 'nope-nope-nope',
        newPassword: 'a-brand-new-password',
      });
      expect(wrong.statusCode).toBe(400);

      const ok = await laptop.post('/v1/auth/change-password', {
        currentPassword: TEST_PASSWORD,
        newPassword: 'a-brand-new-password',
      });
      expect(ok.statusCode).toBe(204);
      expect((await laptop.get('/v1/auth/me')).statusCode).toBe(200);
      expect((await phone.get('/v1/auth/me')).statusCode).toBe(401);
      await new Client(app).login('admin@docflow.test', 'a-brand-new-password');
    });

    it('enforces the 8-character minimum', async () => {
      const client = await new Client(app).login('admin@docflow.test');
      const res = await client.post('/v1/auth/change-password', {
        currentPassword: TEST_PASSWORD,
        newPassword: 'short',
      });
      expect(res.statusCode).toBe(400);
    });

    it('a set-password link works exactly once', async () => {
      const id = await createEmployee(db, {
        name: 'P. Kulkarni',
        email: 'pk@docflow.test',
        teams: ['REGULATION'],
        password: false,
      });
      const admin = await new Client(app).login('admin@docflow.test');
      const link = await admin.post(`/v1/employees/${id}/password-link`);
      expect(link.statusCode).toBe(200);
      const url = new URL(link.json().url);
      expect(url.origin).toBe(testEnv().WEB_ORIGIN);
      const token = url.searchParams.get('token');

      const anon = new Client(app);
      expect(
        (await anon.post('/v1/auth/set-password', { token, password: 'my-first-password' }))
          .statusCode,
      ).toBe(204);
      expect(
        (await anon.post('/v1/auth/set-password', { token, password: 'second-try-password' }))
          .statusCode,
      ).toBe(400);
      await new Client(app).login('pk@docflow.test', 'my-first-password');
    });

    it('issuing a new link invalidates the previous one', async () => {
      const id = await createEmployee(db, {
        name: 'X',
        email: 'x@docflow.test',
        teams: ['REGULATION'],
        password: false,
      });
      const admin = await new Client(app).login('admin@docflow.test');
      const first = new URL((await admin.post(`/v1/employees/${id}/password-link`)).json().url);
      await admin.post(`/v1/employees/${id}/password-link`);
      const res = await new Client(app).post('/v1/auth/set-password', {
        token: first.searchParams.get('token'),
        password: 'my-first-password',
      });
      expect(res.statusCode).toBe(400);
    });

    it('forgot-password always answers 202 (no account enumeration)', async () => {
      for (const email of ['admin@docflow.test', 'nobody@docflow.test']) {
        expect((await new Client(app).post('/v1/auth/forgot-password', { email })).statusCode).toBe(
          202,
        );
      }
    });
  });

  it('rate-limits login attempts per IP and email', async () => {
    const limited = await buildApp({
      env: testEnv({ DATABASE_URL: TEST_DB_URL ?? '' }),
      db,
      limits: { authAttemptsPerMinute: 3 },
    });
    const client = new Client(limited);
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      statuses.push(
        (
          await client.post('/v1/auth/login', {
            email: 'admin@docflow.test',
            password: 'wrong-wrong-wrong',
          })
        ).statusCode,
      );
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
    await limited.close();
  });

  it('can’t be bypassed by faking X-Forwarded-For (Phase 7 finding 1)', async () => {
    const limited = await buildApp({
      env: testEnv({ DATABASE_URL: TEST_DB_URL ?? '' }),
      db,
      limits: { authAttemptsPerMinute: 3 },
    });
    // The header exactly as it reaches the app on Render, with a different fake IP prepended
    // each time: client, Cloudflare edge, Render internal hop (socket is Render's router)
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      const res = await limited.inject({
        method: 'POST',
        url: '/v1/auth/login',
        headers: {
          origin: testEnv().WEB_ORIGIN,
          'content-type': 'application/json',
          'x-forwarded-for': `10.0.0.${i}, 1.2.3.${i}, 103.250.151.88, 172.69.178.211, 10.25.16.5`,
        },
        payload: JSON.stringify({ email: 'admin@docflow.test', password: 'wrong-wrong-wrong' }),
      });
      statuses.push(res.statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
    await limited.close();
  });

  it('keys limits by the address the /api proxy names, only with the shared secret (D46)', async () => {
    const secret = 'proxy-secret-for-tests-0123456789abcdef';
    const limited = await buildApp({
      env: testEnv({ DATABASE_URL: TEST_DB_URL ?? '', PROXY_SHARED_SECRET: secret }),
      db,
      limits: { authAttemptsPerMinute: 2 },
    });
    // Every request arrives from the proxy's own (Cloudflare) address
    const login = async (extra: Record<string, string>) =>
      (
        await limited.inject({
          method: 'POST',
          url: '/v1/auth/login',
          headers: {
            origin: testEnv().WEB_ORIGIN,
            'content-type': 'application/json',
            'x-forwarded-for': '104.28.1.1, 172.69.178.211, 10.25.16.5',
            ...extra,
          },
          payload: JSON.stringify({ email: 'admin@docflow.test', password: 'wrong-wrong-wrong' }),
        })
      ).statusCode;
    const via = (ip: string, s = secret) => ({
      'x-docflow-proxy-secret': s,
      'x-docflow-client-ip': ip,
    });
    // Two visitors behind the proxy each get their own allowance
    expect([await login(via('198.51.100.1')), await login(via('198.51.100.1'))]).toEqual([
      401, 401,
    ]);
    expect(await login(via('198.51.100.1'))).toBe(429);
    expect(await login(via('198.51.100.2'))).toBe(401);
    // A wrong secret can't pick a fresh address: it falls back to the proxy's own address
    expect([
      await login(via('203.0.113.1', 'x'.repeat(secret.length))),
      await login(via('203.0.113.2', 'nope')),
      await login(via('203.0.113.3', 'x'.repeat(secret.length))),
    ]).toEqual([401, 401, 429]);
    await limited.close();
  });

  it('limits guesses at one account from many IPs, without locking out its owner', async () => {
    const limited = await buildApp({
      env: testEnv({ DATABASE_URL: TEST_DB_URL ?? '' }),
      db,
      limits: { authAttemptsPerMinute: 100, loginAttemptsPerEmail: 3 },
    });
    const login = async (ip: string, password = 'wrong-wrong-wrong') =>
      (
        await limited.inject({
          method: 'POST',
          url: '/v1/auth/login',
          headers: {
            origin: testEnv().WEB_ORIGIN,
            'content-type': 'application/json',
            'x-forwarded-for': `${ip}, 172.69.178.211, 10.25.16.5`,
          },
          payload: JSON.stringify({ email: 'Admin@docflow.test', password }),
        })
      ).statusCode;
    // Three failures from three addresses reach the account's allowance
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push(await login(`198.51.100.${i}`));
    expect(statuses).toEqual([401, 401, 401]);
    // The addresses that failed are refused, even with the right password
    expect(await login('198.51.100.0', TEST_PASSWORD)).toBe(429);
    // The owner, from a network that hasn't failed, still signs in (no lockout by strangers)
    expect(await login('203.0.113.7', TEST_PASSWORD)).toBe(200);
    // A successful sign-in doesn't use up the allowance; more guesses from new addresses do,
    // and at three times the allowance the account is refused everywhere
    for (let i = 3; i < 9; i++) expect(await login(`198.51.100.${i}`)).toBe(401);
    expect(await login('203.0.113.8', TEST_PASSWORD)).toBe(429);
    await limited.close();
  });

  it('caps failed logins from one address across all accounts', async () => {
    const limited = await buildApp({
      env: testEnv({ DATABASE_URL: TEST_DB_URL ?? '' }),
      db,
      limits: { authAttemptsPerMinute: 100, loginFailuresPerIp: 3 },
    });
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      const res = await limited.inject({
        method: 'POST',
        url: '/v1/auth/login',
        headers: {
          origin: testEnv().WEB_ORIGIN,
          'content-type': 'application/json',
          'x-forwarded-for': '198.51.100.50, 172.69.178.211, 10.25.16.5',
        },
        payload: JSON.stringify({
          email: `nobody${i}@docflow.test`,
          password: 'wrong-wrong-wrong',
        }),
      });
      statuses.push(res.statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
    await limited.close();
  });

  it('limits password changes per signed-in user', async () => {
    const limited = await buildApp({
      env: testEnv({ DATABASE_URL: TEST_DB_URL ?? '' }),
      db,
      limits: { passwordChangesPerMinute: 2 },
    });
    const client = await new Client(limited).login('admin@docflow.test');
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      statuses.push(
        (
          await client.post('/v1/auth/change-password', {
            currentPassword: 'not-my-password',
            newPassword: 'another-password-1',
          })
        ).statusCode,
      );
    }
    expect(statuses).toEqual([400, 400, 429]);
    await limited.close();
  });
});
