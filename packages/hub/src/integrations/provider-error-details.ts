import { z } from 'zod';
import { MAX_PROVIDER_CAUSE_DEPTH, SENSITIVE_PROVIDER_TEXT } from './provider-constants.ts';

const errorDetails = z.object({
  name: z.string().optional(),
  code: z.string().optional(),
  error: z.string().optional(),
  status: z.number().optional(),
  message: z.string().optional(),
  errorDescription: z.string().optional(),
  requestID: z.string().optional(),
  pendingAuthenticationToken: z.string().optional(),
  cause: z.unknown().optional(),
});
const causeDetails = z.object({ code: z.string().optional(), cause: z.unknown().optional() });

interface ProviderError {
  name?: string;
  code?: string;
  status?: number;
  message?: string;
  requestID?: string;
  causeCode?: string;
}

/** Projects only safe SDK diagnostics and finds a network code in wrapped causes. */
export function safeProviderError(error: unknown): ProviderError | undefined {
  const { data } = errorDetails.safeParse(error);
  if (!data) {
    return undefined;
  }
  const { name, code, status, requestID, errorDescription, pendingAuthenticationToken } = data;
  let cause = data.cause;
  let causeCode: string | undefined;
  for (let depth = 0; cause && depth < MAX_PROVIDER_CAUSE_DEPTH; depth++) {
    const parsed = causeDetails.safeParse(cause).data;
    causeCode = parsed?.code ?? causeCode;
    cause = parsed?.cause;
  }
  const message = errorDescription || data.message;
  const withoutToken = pendingAuthenticationToken
    ? message?.replaceAll(pendingAuthenticationToken, '[Redacted]')
    : message;
  return {
    name,
    code: code ?? data.error,
    status,
    requestID,
    causeCode,
    message: withoutToken?.replace(SENSITIVE_PROVIDER_TEXT, '[Redacted]'),
  };
}
