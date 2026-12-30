import type { LogEntry } from '@exposemcp/shared';
import type { Logger } from 'pino';
import { type AuditActor, auditActors, auditAppLogEvents, auditFileLogEvents } from './audit-constants.ts';
import { auditErrors } from './audit-errors.ts';
import { formatAuditInputs, redactAuditJson } from './audit-json.ts';

type AuditFile = 'audit' | 'audit-inputs';

export interface AuditLogConfig {
  dir: string;
  logger: Pick<Logger, 'error'>;
  /** Appends a serialized audit entry to the daily file for its type and timestamp. */
  append: (dir: string, type: AuditFile, time: string, line: string) => void;
  /** Encrypts the serialized tool inputs before audit storage. */
  encrypt: (text: string) => Promise<string>;
}

export interface AuditToolCall extends Pick<LogEntry, 'time' | 'message'> {
  requestId: string;
  credentialId: string;
  credentialName: string;
  clientId: string | null;
  relayId: string | null;
  mcpId: string;
  mcpToolGroupId: string | null;
  mcpToolGroup: string | null;
  mcp: string;
  tool: string;
  result: 'success' | 'failed' | 'denied' | 'cancelled';
  code: string | null;
  durationMs: number;
  /** Pass only when the owner has enabled logging inputs for this MCP. */
  inputs?: Record<string, unknown>;
}

export interface AuditChange {
  time?: string;
  /** Missing for commands that work without a running Hub. */
  requestId?: string;
  event: string;
  actor: AuditActor;
  actorId?: string;
  actorEmail?: string;
  resourceId: string;
  /** Caller-selected metadata only, never tool results or raw request data. */
  details?: Record<string, unknown>;
}

/** Records safe audit facts regardless of the optional input log. */
export class AuditLog {
  private readonly config: AuditLogConfig;
  private inputQueue: Promise<void> = Promise.resolve();

  constructor(config: AuditLogConfig) {
    this.config = config;
  }

  /** Writes one tool call and, when supplied, saves its separately encrypted inputs. */
  async record(entry: AuditToolCall): Promise<void> {
    const {
      time,
      message,
      requestId,
      credentialId,
      credentialName,
      clientId,
      relayId,
      mcp,
      tool,
      result,
      code,
      durationMs,
      inputs,
    } = entry;
    const saved = this.write(
      'audit',
      time,
      {
        time,
        service: 'hub',
        level: 'info',
        event: auditFileLogEvents.toolCalled.event,
        message,
        requestId,
        credentialId,
        credentialName,
        clientId: clientId ?? null,
        relayId,
        mcpId: entry.mcpId,
        mcpToolGroupId: entry.mcpToolGroupId,
        mcpToolGroup: entry.mcpToolGroup,
        mcp,
        tool,
        result,
        code: code ?? null,
        durationMs,
      },
      { requestId },
    );
    if (!saved || inputs === undefined) {
      return;
    }

    let text: string;
    try {
      text = formatAuditInputs(inputs);
    } catch {
      this.config.logger.error(
        { event: auditAppLogEvents.auditInputsInvalid.event, requestId },
        auditAppLogEvents.auditInputsInvalid.message,
      );
      return;
    }
    // Keep input writes in call order even when encryption crosses midnight.
    const pending = this.inputQueue.then(async () => {
      let ciphertext: string;
      try {
        ciphertext = await this.config.encrypt(text);
      } catch {
        // An encryption adapter's error may contain the plaintext or its key.
        this.config.logger.error(
          { event: auditAppLogEvents.auditInputsEncryptionFailed.event, requestId },
          auditAppLogEvents.auditInputsEncryptionFailed.message,
        );
        return;
      }
      this.write('audit-inputs', time, { time, requestId, mcp, tool, inputs: ciphertext }, { requestId });
    });
    this.inputQueue = pending;
    await pending;
  }

  /** Records a change with caller-selected, redacted details. */
  recordChange({
    time = new Date().toISOString(),
    requestId,
    event,
    actor,
    actorId,
    actorEmail,
    resourceId,
    details,
  }: AuditChange): void {
    let safeDetails: unknown = null;
    if (details !== undefined) {
      try {
        safeDetails = JSON.parse(redactAuditJson(details));
      } catch {
        this.config.logger.error(
          { event: auditAppLogEvents.auditDetailsInvalid.event, requestId, resourceId },
          auditAppLogEvents.auditDetailsInvalid.message,
        );
      }
    }
    this.write(
      'audit',
      time,
      {
        time,
        service: 'hub',
        level: 'info',
        event,
        message:
          actor === auditActors.user ? auditFileLogEvents.userChangeMessage : auditFileLogEvents.ownerChangeMessage,
        requestId,
        actor,
        actorId: actorId ?? null,
        actorEmail: actorEmail ?? null,
        resourceId,
        details: safeDetails,
      },
      { resourceId, ...(requestId && { requestId }) },
    );
  }

  /** Keeps the real storage cause in the app log without logging the failed entry. */
  private write(
    type: AuditFile,
    time: string,
    data: Record<string, unknown>,
    context: Record<string, string>,
  ): boolean {
    try {
      this.config.append(this.config.dir, type, time, JSON.stringify(data));
      return true;
    } catch (cause) {
      const error = auditErrors.dailyLogWriteFailed(type, cause);
      this.config.logger.error({ ...context, event: auditAppLogEvents.writeFailed.event, type, error }, error.message);
      return false;
    }
  }
}
