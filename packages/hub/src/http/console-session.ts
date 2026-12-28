import { auditActors } from '@exposemcp/hub/audit/audit-constants.ts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Action } from './actions.ts';
import { FRESH_LOGIN_MS } from './http-constants.ts';
import { httpErrors } from './http-errors.ts';

export const sessionRoleSchema = z.enum(['owner', 'user']);
export type SessionRole = z.infer<typeof sessionRoleSchema>;

export interface ConsoleSession {
  role: SessionRole;
  actions: readonly Action[];
  customRole: { id: string; name: string } | null;
  listedUserId: string | null;
  userId: string;
  email: string;
  /** When the person last authenticated, not when the session was renewed. */
  authenticatedAt: string;
  /** A new cookie value, when the session was renewed. */
  renewedCookie: string | null;
}

/** Requires recent browser authentication for sensitive management changes, except over the local socket (BE-11, BE-43). */
export async function requireFreshLogin({ actor, consoleSession }: FastifyRequest): Promise<void> {
  if (actor === auditActors.localCli) {
    return;
  }
  if (Date.now() - Date.parse(consoleSession!.authenticatedAt) > FRESH_LOGIN_MS) {
    throw httpErrors.freshLoginRequired();
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Who is making an authenticated console or local socket request. */
    actor: (typeof auditActors)[SessionRole | 'localCli'] | null;
    consoleSession: ConsoleSession | null;
  }
}
