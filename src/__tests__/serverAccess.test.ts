import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAccessToken, decodeAccessToken, verifyRefreshToken } from '../../server/authUtils';

const source = readFileSync(new URL('../../server.ts', import.meta.url), 'utf8');

describe('AI endpoints', () => {
  // Every route that spends the server's Gemini key must sit behind requireAiAccess.
  const routes = source.split(/(?=^  app\.(?:get|post|put|delete)\()/m).filter(block => /^  app\./.test(block));
  const aiRoutes = routes.filter(block => /getGeminiApiKey\(req\)/.test(block));

  it('finds the routes that use the Gemini key', () => {
    expect(aiRoutes.length).toBeGreaterThanOrEqual(6);
  });

  it('guards each of them', () => {
    const open = aiRoutes.map(block => block.split('\n')[0]).filter(line => !line.includes('requireAiAccess'));
    expect(open).toEqual([]);
  });

  it('does not list an AI route as public', () => {
    const publicList = source.match(/const pub = \[(.*?)\]/s)?.[1] ?? '';
    expect(publicList).toContain('/api/health');
    expect(publicList).not.toMatch(/categorize|ocr|advisor|parse-statement|gemini/);
  });
});

describe('token secrets', () => {
  afterEach(() => vi.unstubAllEnvs());
  const oldDefault = 'aifina-default-secret-key-change-in-production';
  const oldRefreshDefault = 'aifina-refresh-secret-key-change-in-production';

  it.each(['', oldDefault])('rejects tokens signed with the published default (JWT_SECRET=%j)', value => {
    vi.stubEnv('JWT_SECRET', value);
    vi.stubEnv('JWT_REFRESH_SECRET', '');
    expect(() => decodeAccessToken(jwt.sign({ sub: 'x', email: 'x@example.test' }, oldDefault))).toThrow();
    expect(() => verifyRefreshToken(jwt.sign({ sub: 'x', email: 'x@example.test', ver: 0 }, oldRefreshDefault))).toThrow();
  });

  it('still signs in without a secret, using a temporary one', () => {
    vi.stubEnv('JWT_SECRET', '');
    expect(decodeAccessToken(createAccessToken('user-1', 'x@example.test')).sub).toBe('user-1');
  });

  it('signs and reads tokens with a configured secret', () => {
    vi.stubEnv('JWT_SECRET', 'a-configured-secret-for-this-test');
    expect(decodeAccessToken(createAccessToken('user-1', 'x@example.test')).sub).toBe('user-1');
  });
});
