import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { promisify } from 'util';
import { db } from './db.ts';
import type { AuthUser, ClientPlatform, UserRole } from '../src/types.ts';

const scryptAsync = promisify(crypto.scrypt);
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

// Ephemeral in-memory fallback when SESSION_SECRET is unset (never hardcoded)
const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

export interface AuthenticatedRequest extends Request {
  user?: AuthUser & { clientPlatform: ClientPlatform };
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const derivedBuf = (await scryptAsync(password, salt, 64)) as Buffer;
  if (expectedBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, derivedBuf);
}

export function verifyEnvPasscode(candidate: string): boolean {
  const envPass = process.env.HUB_ADMIN_PASSCODE?.trim();
  if (!envPass) return false;
  const candidateDigest = crypto.createHash('sha256').update(candidate).digest();
  const expectedDigest = crypto.createHash('sha256').update(envPass).digest();
  return crypto.timingSafeEqual(candidateDigest, expectedDigest);
}

interface TokenPayload {
  uid: number;
  username: string;
  displayName: string;
  role: UserRole;
  clientPlatform: ClientPlatform;
  exp: number;
}

export function signAuthToken(user: AuthUser, clientPlatform: ClientPlatform): string {
  const payload: TokenPayload = {
    uid: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    clientPlatform,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifyAuthToken(token: string | undefined): (AuthUser & { clientPlatform: ClientPlatform }) | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed || typeof parsed.uid !== 'number' || typeof parsed.exp !== 'number') return null;
    if (parsed.exp <= Date.now()) return null;

    // For env passcode login uid === 0 is virtual admin when no DB admin exists yet
    if (parsed.uid > 0) {
      const row = db
        .prepare('SELECT id, username, display_name, role FROM users WHERE id = ?')
        .get(parsed.uid) as { id: number; username: string; display_name: string; role: UserRole } | undefined;
      if (!row) return null;
      return {
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        role: row.role,
        clientPlatform: parsed.clientPlatform || 'Navigateur',
      };
    }

    return {
      id: parsed.uid,
      username: parsed.username,
      displayName: parsed.displayName,
      role: parsed.role,
      clientPlatform: parsed.clientPlatform || 'Navigateur',
    };
  } catch {
    return null;
  }
}

export function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return undefined;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  const user = verifyAuthToken(token);
  if (!user) {
    res.status(401).json({ error: 'Authentification requise.' });
    return;
  }
  req.user = user;
  next();
}

export function requireMediaQueryOrBearerAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req) || (typeof req.query.token === 'string' ? req.query.token : undefined);
  const user = verifyAuthToken(token);
  if (!user) {
    res.status(401).json({ error: 'Authentification requise.' });
    return;
  }
  req.user = user;
  next();
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({ error: 'Accès administrateur requis.' });
    return;
  }
  next();
}

export function detectClientPlatform(userAgent: string | undefined, declared?: unknown): ClientPlatform {
  if (declared === 'Windows' || declared === 'Mobile' || declared === 'Tablette' || declared === 'Navigateur') {
    return declared;
  }
  const ua = (userAgent || '').toLowerCase();
  if (/iphone|android.*mobile|mobile/.test(ua)) return 'Mobile';
  if (/ipad|tablet/.test(ua)) return 'Tablette';
  if (/windows/.test(ua)) return 'Windows';
  return 'Navigateur';
}
