import cookieParser from 'cookie-parser';
import type { Request } from 'express';
import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { findStaffBySession, getSignedSessionToken, sessionSecret } from './auth';

let io: Server | null = null;

const companyRoom = (companyId: string) => `co:${companyId}`;

/** Attach Socket.io to the API's HTTP server. Uses the same session cookie as the API. */
export function attachLive(server: HttpServer): Server {
  const live = new Server(server, { serveClient: false });
  live.engine.use(cookieParser(sessionSecret()));

  live.use((socket, next) => {
    const token = getSignedSessionToken(socket.request as Request);
    (token ? findStaffBySession(token) : Promise.resolve(null)).then((staff) => {
      if (!staff) { next(new Error('authentication required')); return; }
      // Staff only ever hear about their own company (R3).
      void socket.join(companyRoom(staff.companyId));
      socket.data.companyId = staff.companyId;
      next();
    }).catch((error: unknown) => {
      console.error('Live connection failed:', error);
      next(new Error('live updates unavailable'));
    });
  });

  live.on('connection', (socket) => {
    live.to(companyRoom(socket.data.companyId)).emit('stock:test', { message: 'live updates connected' });
  });

  io = live;
  return live;
}
