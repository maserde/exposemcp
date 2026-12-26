interface ClientConnection {
  disconnectedAt: string | null;
  lastUsedAt: string | null;
}

/** A disconnect remains visible until a later authorized use of the client. */
export function isClientDisconnected({ disconnectedAt, lastUsedAt }: ClientConnection): boolean {
  return disconnectedAt !== null && (lastUsedAt === null || lastUsedAt <= disconnectedAt);
}
