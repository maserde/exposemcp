import { SdkError, SdkErrorCode, SdkHttpError, SseError } from '@modelcontextprotocol/client';
import type { McpEntry } from '../config/parse-mcp-config.ts';

/** Preserves the underlying transport failure in a connection error. */
export function connectionClosed(message: string, cause?: unknown): SdkError {
  return new SdkError(SdkErrorCode.ConnectionClosed, message, undefined, { cause });
}

/** Shorter values are settings such as "true" or "1". Masking them would make the log unreadable. */
const MIN_LITERAL_SECRET_CHARS = 8;
const MIN_VARIABLE_SECRET_CHARS = 4;
const MAX_MCP_MESSAGE_CHARS = 2_000;
const MAX_ERROR_CODE_CHARS = 64;
type McpLogFilter = (text: string) => string;

/** Adds a configured value and, for HTTP, its trimmed form if they meet the same masking threshold. */
function addLogValue(secrets: Set<string>, value: string, minChars: number, isHttp: boolean): void {
  if (value.length < minChars) {
    return;
  }
  secrets.add(value);
  if (isHttp) {
    const trimmed = value.trim();
    if (trimmed.length >= minChars) {
      secrets.add(trimmed);
    }
  }
}

/** Masks both transports' literal settings and the values substituted from variables. */
export function mcpLogFilter(entry: McpEntry): McpLogFilter {
  const isHttp = 'url' in entry;
  const literalValues = isHttp
    ? [entry.url, ...Object.values(entry.headers ?? {})]
    : [...Object.values(entry.env ?? {}), ...(entry.args ?? [])];
  const secrets = new Set<string>();
  for (const value of literalValues) {
    addLogValue(secrets, value, MIN_LITERAL_SECRET_CHARS, isHttp);
  }
  for (const value of entry.variableValues ?? []) {
    addLogValue(secrets, value, MIN_VARIABLE_SECRET_CHARS, isHttp);
    if (isHttp && value.length >= MIN_VARIABLE_SECRET_CHARS) {
      secrets.add(encodeURI(value.toWellFormed()));
    }
  }
  const values = [...secrets].sort((a: string, b: string): number => b.length - a.length);
  return (text: string): string => {
    for (const value of values) {
      text = text.replaceAll(value, (): string => '[redacted]');
    }
    return text;
  };
}

/** Reports masked connection errors without ever including an SDK HTTP response body. */
export function connectionErrorForLog(error: unknown, filter: McpLogFilter): McpErrorDiagnostic {
  if (!(error instanceof Error)) {
    return { message: 'The MCP failed with an unknown error.' };
  }
  const diagnostic = mcpErrorForLog(error);
  const causeCode = diagnostic?.causes?.[0]?.code;
  const httpFailure = [diagnostic, ...(diagnostic?.causes ?? [])].find(
    (facts: McpErrorFacts | McpErrorDiagnostic | undefined): boolean => facts?.status !== undefined,
  );
  const message = httpFailure
    ? `MCP endpoint returned HTTP ${httpFailure.status}.`
    : filter(error.message).slice(0, MAX_MCP_MESSAGE_CHARS);
  return {
    ...diagnostic,
    ...(typeof causeCode === 'string' && { causeCode }),
    message,
  };
}

/** Returns only V8 stack frames after verifying and removing the complete error header. */
export function errorStackFrames(error: unknown): string | undefined {
  if (!(error instanceof Error) || typeof error.stack !== 'string') {
    return undefined;
  }
  const header = `${Error.prototype.toString.call(error)}\n`;
  if (!error.stack.startsWith(header)) {
    return undefined;
  }
  const frames = error.stack.slice(header.length).split('\n');
  if (!frames.every((line: string): boolean => /^\s+at /.test(line))) {
    return undefined;
  }
  return frames.join('\n');
}

const networkCodes = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);

/** Classify failed HTTP exchanges and transport errors, not JSON-RPC errors. */
export function isConnectionError(error: unknown): boolean {
  if (error instanceof SdkHttpError) {
    return error.status === 404 || error.status === 408 || error.status >= 500;
  }
  if (error instanceof SdkError) {
    return error.code === SdkErrorCode.ConnectionClosed || error.code === SdkErrorCode.NotConnected;
  }
  for (let current = error; current instanceof Error; current = current.cause) {
    if (
      current instanceof SseError ||
      ('code' in current && typeof current.code === 'string' && networkCodes.has(current.code))
    ) {
      return true;
    }
  }
  return false;
}

interface McpErrorFacts {
  type: string;
  code?: string | number;
  status?: number;
}

interface McpErrorDiagnostic extends Partial<McpErrorFacts> {
  message?: string;
  causeCode?: string;
  causes?: McpErrorFacts[];
}

/** Extracts runtime error categories and known codes without carrying any remote text or data. */
function errorFacts(error: Error): McpErrorFacts {
  const code = 'code' in error ? error.code : undefined;
  const safeCode =
    (typeof code === 'number' && Number.isFinite(code)) ||
    (typeof code === 'string' && code.length <= MAX_ERROR_CODE_CHARS && /^[A-Z][A-Z0-9_]*$/.test(code));
  const status = error instanceof SdkHttpError ? error.status : undefined;
  return {
    type: error.constructor.name,
    ...(safeCode && { code }),
    ...(typeof status === 'number' && Number.isFinite(status) && { status }),
  };
}

/** Summarizes MCP failures without serializing their messages, stacks, payloads or raw causes. */
export function mcpErrorForLog(error: unknown): McpErrorDiagnostic | undefined {
  const seen = new Set<Error>();
  const facts: McpErrorFacts[] = [];
  for (let current = error; current instanceof Error && !seen.has(current); current = current.cause) {
    seen.add(current);
    facts.push(errorFacts(current));
  }
  const [first, ...causes] = facts;
  return first && { ...first, ...(causes.length > 0 && { causes }) };
}
