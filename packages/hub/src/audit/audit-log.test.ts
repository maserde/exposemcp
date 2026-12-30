import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { appendLogLine } from '@exposemcp/shared';
import type { Logger } from 'pino';
import pino from 'pino';
import { AuditLog, type AuditToolCall } from './audit-log.ts';

interface AuditFixture {
  dir: string;
  logger: Logger;
  diagnostics: string[];
}

const time = '2026-12-25T23:59:59.001Z';
const call: AuditToolCall = {
  time,
  requestId: 'req-1',
  credentialId: 'key-1',
  credentialName: 'Integration',
  clientId: null,
  relayId: 'relay-1',
  mcpId: 'mcp-1',
  mcpToolGroupId: null,
  mcpToolGroup: null,
  mcp: 'demo',
  tool: 'read',
  result: 'denied',
  code: null,
  message: 'Tool call denied',
  durationMs: 17,
};

/** Uses real disk I/O and captures the Pino diagnostics without a platform startup. */
async function fixture(t: TestContext): Promise<AuditFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-audit-'));
  const diagnostics: string[] = [];
  const logger = pino(
    { serializers: { error: pino.stdSerializers.errWithCause } },
    {
      write: (line: string) => diagnostics.push(line),
    },
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, logger, diagnostics };
}

test('writes only specified tool and owner facts when inputs are not enabled', async (t) => {
  const { dir, logger } = await fixture(t);
  const audit = new AuditLog({
    dir,
    logger,
    append: appendLogLine,
    encrypt: async () => assert.fail('Unexpected encryption'),
  });
  const entry = { ...call, toolResult: { ignored: true } };
  await audit.record(entry);
  audit.recordChange({
    time,
    actor: 'local_cli',
    event: 'mcp_hidden',
    resourceId: 'mcp-1',
    details: { enabled: false, relaySecret: 'hidden' },
  });
  const name = 'audit-2026-12-25.log';
  assert.deepEqual(await readdir(dir), [name]);
  assert.equal((await stat(join(dir, name))).mode & 0o777, 0o600);
  const entries = (await readFile(join(dir, name), 'utf8'))
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(entries, [
    { ...call, service: 'hub', level: 'info', event: 'tool_called' },
    {
      time,
      service: 'hub',
      level: 'info',
      event: 'mcp_hidden',
      message: 'Recorded an owner change',
      actor: 'local_cli',
      actorId: null,
      actorEmail: null,
      resourceId: 'mcp-1',
      details: { enabled: false, relaySecret: '[Redacted]' },
    },
  ]);
});

test('redacts secret keys at any depth before cutting at 16 KiB without a broken character', async (t) => {
  const { dir, logger } = await fixture(t);
  const captured: string[] = [];
  const audit = new AuditLog({
    dir,
    logger,
    append: appendLogLine,
    encrypt: async (text) => {
      captured.push(text);
      return 'test-adapter-ciphertext';
    },
  });
  const secrets = Object.fromEntries(
    [
      'dbPASSWORD',
      'oldPasswd',
      'SecReTs',
      'refreshTokenHash',
      'ProxyAuthorization',
      'x-api-key',
      'API key value',
      'private_key_id',
      'sessionCookie',
      'clientCREDENTIALS',
    ].map((key, index) => [key, `fixture-secret-${index}`]),
  );
  await audit.record({ ...call, inputs: { one: { two: [{ three: secrets }, { query: '😀'.repeat(5000) }] } } });
  const [text] = captured;
  assert.ok(text);
  assert.equal((text.match(/\[Redacted\]/g) ?? []).length, Object.keys(secrets).length);
  assert.ok(!text.includes('fixture-secret-'));
  assert.match(text, /…\[truncated\]$/);
  assert.ok(!text.includes('\uFFFD'));
  assert.ok(Buffer.byteLength(text) <= 16 * 1024 && Buffer.byteLength(text) > 16 * 1024 - 4);
  const file = join(dir, 'audit-inputs-2026-12-25.log');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    time,
    requestId: call.requestId,
    mcp: call.mcp,
    tool: call.tool,
    inputs: 'test-adapter-ciphertext',
  });
});

test('an unwritable log path does not throw and retains the real storage error', async (t) => {
  const { dir, logger, diagnostics } = await fixture(t);
  const notDirectory = join(dir, 'not-a-directory');
  await writeFile(notDirectory, 'fixture');
  const audit = new AuditLog({
    dir: notDirectory,
    logger,
    append: appendLogLine,
    encrypt: async () => assert.fail('Unexpected encryption'),
  });
  await assert.doesNotReject(audit.record({ ...call, inputs: { password: 'fixture-value-not-for-diagnostics' } }));
  assert.equal(diagnostics.length, 1);
  const [output = ''] = diagnostics;
  assert.doesNotMatch(output, /fixture-value-not-for-diagnostics/);
  assert.partialDeepStrictEqual(JSON.parse(output), {
    event: 'audit_log_write_failed',
    requestId: call.requestId,
    error: { message: 'Could not write the audit daily log', cause: { code: 'ENOTDIR' } },
  });
});
