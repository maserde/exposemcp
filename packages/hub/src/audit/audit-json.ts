import { MAX_AUDIT_INPUT_BYTES, UTF8_CONTINUATION_MASK, UTF8_CONTINUATION_PREFIX } from './audit-constants.ts';
import { auditErrors } from './audit-errors.ts';

const secretField =
  /password|passwd|secret|token|authorization|api[^a-z0-9]*key|private[^a-z0-9]*key|cookie|credential/i;
const truncated = '…[truncated]';

/** Masks named secret fields using JSON's own traversal, including objects nested in arrays. */
export function redactAuditJson(value: Record<string, unknown>): string {
  const json = JSON.stringify(value, (key, field: unknown) => (secretField.test(key) ? '[Redacted]' : field));
  if (json === undefined) {
    throw auditErrors.invalidJson();
  }
  return json;
}

/** Cuts the redacted text at a valid UTF-8 boundary, including the marker in the byte limit. */
export function formatAuditInputs(inputs: Record<string, unknown>): string {
  const json = redactAuditJson(inputs);
  if (Buffer.byteLength(json) <= MAX_AUDIT_INPUT_BYTES) {
    return json;
  }
  const bytes = Buffer.from(json);
  let end = MAX_AUDIT_INPUT_BYTES - Buffer.byteLength(truncated);
  while ((bytes.readUInt8(end) & UTF8_CONTINUATION_MASK) === UTF8_CONTINUATION_PREFIX) {
    end -= 1;
  }
  return bytes.subarray(0, end).toString('utf8') + truncated;
}
