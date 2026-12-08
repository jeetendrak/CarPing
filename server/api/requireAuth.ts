import type { NextFunction, Request, Response } from 'express';
import type { VerifiedUser } from '../configuration/firebaseConfig.ts';

export interface AuthedRequest extends Request {
  user?: VerifiedUser;
  idToken?: string;
}

export function createRequireAuth(verifyToken: (token: string) => Promise<VerifiedUser>) {
  return async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing Authorization Bearer token' });
      return;
    }

    const token = authHeader.slice(7).trim();
    try {
      req.user = await verifyToken(token);
      req.idToken = token;
      next();
    } catch {
      res.status(401).json({ error: 'Invalid authentication token.' });
    }
  };
}
