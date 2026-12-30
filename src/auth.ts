import argon2 from 'argon2';
import crypto from 'node:crypto';
import type { StaffRole } from '@prisma/client';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { prisma } from './db';

export const SESSION_COOKIE = 'stockroom_session';
export const SESSION_DURATION_MS = 8 * 60 * 60 * 1000;

export type AuthenticatedStaff = {
  id: string;
  companyId: string;
  companySlug: string;
  email: string;
  name: string;
  role: StaffRole;
};

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedStaff;
    }
  }
}

export function sessionSecret(): string {
  const configured = process.env.SESSION_SECRET;
  if (configured && configured.length >= 32) return configured;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET must contain at least 32 characters in production');
  }
  return 'local-development-session-secret-change-me-32';
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function createSession(staffId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  await prisma.session.create({
    data: {
      staffId,
      tokenHash: hashSessionToken(token),
      expiresAt: new Date(Date.now() + SESSION_DURATION_MS),
    },
  });
  return token;
}

export async function revokeSession(token: string): Promise<void> {
  await prisma.session.deleteMany({ where: { tokenHash: hashSessionToken(token) } });
}

/** The signed-in staff member for a session token, or null if it is unknown, expired or inactive. */
export async function findStaffBySession(token: string): Promise<AuthenticatedStaff | null> {
  const session = await prisma.session.findUnique({
    where: { tokenHash: hashSessionToken(token) },
    include: { staff: { include: { company: true } } },
  });
  if (!session || session.expiresAt <= new Date() || !session.staff.active) {
    if (session) await revokeSession(token);
    return null;
  }
  return {
    id: session.staff.id,
    companyId: session.staff.companyId,
    companySlug: session.staff.company.slug,
    email: session.staff.email,
    name: session.staff.name,
    role: session.staff.role,
  };
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(passwordHash, password);
  } catch {
    return false;
  }
}

export function getSignedSessionToken(req: Request): string | null {
  const signedCookies = (req as Request & { signedCookies?: Record<string, string | false> }).signedCookies;
  const token = signedCookies?.[SESSION_COOKIE];
  return typeof token === 'string' ? token : null;
}

export const asyncHandler = (
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler => (req, res, next) => {
  void handler(req, res, next).catch(next);
};

export const requireAuth: RequestHandler = asyncHandler(async (req, res, next) => {
  const token = getSignedSessionToken(req);
  if (!token) {
    res.status(401).json({ error: 'authentication required' });
    return;
  }

  const staff = await findStaffBySession(token);
  if (!staff) {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.status(401).json({ error: 'session expired' });
    return;
  }

  req.authUser = staff;
  next();
});

export const requireReadAccess: RequestHandler = (req, res, next) => {
  if (!req.authUser) {
    res.status(401).json({ error: 'authentication required' });
    return;
  }
  next();
};

export const requireCentralStore: RequestHandler = (req, res, next) => {
  if (req.authUser?.role !== 'CENTRAL_STORE') {
    res.status(403).json({ error: 'central store access required' });
    return;
  }
  next();
};
