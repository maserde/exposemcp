import { auditActors } from '@exposemcp/hub/audit/audit-constants.ts';
import type { FastifyRequest } from 'fastify';
import type { Action } from './actions.ts';
import { httpErrors } from './http-errors.ts';

export type ManagementActor =
  { unlimited: true } | { unlimited: false; listedUserId: string; actions: readonly Action[] };

/** Reads the authenticated management actor, never a caller-supplied identity. */
export function managementActor({ actor, consoleSession }: FastifyRequest): ManagementActor {
  if (actor === auditActors.localCli || consoleSession?.role === 'owner') {
    return { unlimited: true };
  }
  if (consoleSession?.listedUserId) {
    return { unlimited: false, listedUserId: consoleSession.listedUserId, actions: consoleSession.actions };
  }
  throw httpErrors.addressNotFound();
}
