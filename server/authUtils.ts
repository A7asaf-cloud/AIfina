import jwt from 'jsonwebtoken';
import crypto from 'crypto';

// The old fallback was a fixed string in public source, so anyone could sign a valid token with it.
const KNOWN_DEFAULTS = ['aifina-default-secret-key-change-in-production', 'aifina-refresh-secret-key-change-in-production'];
const configured = (value?: string) => (value && !KNOWN_DEFAULTS.includes(value) ? value : undefined);
// Without JWT_SECRET each process gets its own random secret: safe, but sign-ins end when the server restarts.
const PROCESS_SECRET = crypto.randomBytes(32).toString('hex');
let warned = false;
const fallbackSecret = () => {
  if (!warned) { warned = true; console.warn('[AUTH] JWT_SECRET is not set. Using a temporary secret; users are signed out on every restart.'); }
  return PROCESS_SECRET;
};
const JWT_SECRET     = () => configured(process.env.JWT_SECRET) || fallbackSecret();
const REFRESH_SECRET = () => configured(process.env.JWT_REFRESH_SECRET) || configured(process.env.JWT_SECRET) || fallbackSecret();
const ACCESS_EXPIRE_SEC   = () => parseInt(process.env.ACCESS_TOKEN_EXPIRE_MINUTES || '15') * 60;
const REFRESH_EXPIRE_DAYS = () => parseInt(process.env.REFRESH_TOKEN_EXPIRE_DAYS   || '30');

export const GOOGLE_REDIRECT_URI = () =>
  process.env.GOOGLE_REDIRECT_URI ||
  (process.env.NODE_ENV === 'production'
    ? 'https://aifina.ai.studio/auth/google/callback'
    : 'http://localhost:3000/auth/google/callback');

export function hashOtp(email: string, code: string): string {
  return crypto.createHash('sha256').update(`${email.toLowerCase().trim()}:${code}`).digest('hex');
}

export function verifyOtp(email: string, code: string, hashed: string): boolean {
  const expected = Buffer.from(hashOtp(email, code), 'hex');
  const actual   = Buffer.from(hashed, 'hex');
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function generateOtp(): string {
  let otp = '';
  for (let i = 0; i < 6; i++) otp += crypto.randomInt(0, 10).toString();
  return otp;
}

export function createAccessToken(userId: string, email: string): string {
  return jwt.sign(
    { sub: userId, email, type: 'access' },
    JWT_SECRET(),
    { expiresIn: ACCESS_EXPIRE_SEC() }
  );
}

export function decodeAccessToken(token: string): { sub: string; email: string } {
  return jwt.verify(token, JWT_SECRET()) as { sub: string; email: string };
}

// ── Stateless JWT refresh tokens (survive server restarts) ────────────────────
// The token itself is signed — no database/file lookup needed on refresh.
// tokenVersion allows logout-all: bump the version in the user record, old tokens fail.

export function createRefreshToken(userId: string, email: string, tokenVersion: number): string {
  return jwt.sign(
    { sub: userId, email, type: 'refresh', ver: tokenVersion },
    REFRESH_SECRET(),
    { expiresIn: `${REFRESH_EXPIRE_DAYS()}d` }
  );
}

export function verifyRefreshToken(token: string): { sub: string; email: string; ver: number } {
  return jwt.verify(token, REFRESH_SECRET()) as { sub: string; email: string; ver: number };
}
