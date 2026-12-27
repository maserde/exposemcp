import { createHash } from 'node:crypto';
import { writeSync } from 'node:fs';
import { createInterface } from 'node:readline';

/** A small MCP of the older protocol, started as a real process in tests. */
const longName = process.argv.includes('--long-tool') ? `${'a'.repeat(200)}-stdio` : undefined;
const tools = [
  'env',
  'exit',
  'hold',
  ...(process.argv.includes('--verify') ? ['verify'] : []),
  ...(longName ? [longName] : []),
].map((name) => ({
  name,
  inputSchema: { type: 'object' },
}));
/** Writes a single JSON-RPC message to the stdio test transport. */
const send = (message: object): void => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));

console.log('Text on stdout that is not a message');
console.log('{"level":"info"}');
console.error(`Starting with ${process.env.TOKEN}`);

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'notifications/cancelled') {
    console.error(`Cancelled ${params.reason}`);
  }
  if (id === undefined) {
    return;
  }
  switch (method) {
    case 'initialize':
      return send({
        id,
        result: {
          protocolVersion: '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'stdio', version: '1' },
        },
      });
    case 'ping':
      return send({ id, result: {} });
    case 'tools/list':
      return send({ id, result: { tools } });
    case 'tools/call':
      if (longName !== undefined && params.name === longName) {
        return params.arguments?.fail
          ? send({ id, error: { code: -32602, message: `Could not run ${params.name}.` } })
          : send({ id, result: { content: [{ type: 'text', text: params.name }] } });
      }
      if (params.name === 'verify') {
        const actual = process.argv.slice(process.argv.indexOf('--verify') + 1);
        const valid =
          createHash('sha256')
            .update(process.env.TOKEN ?? '')
            .digest('hex') === params.arguments.digest &&
          JSON.stringify(actual) === JSON.stringify(params.arguments.argv);
        return send({ id, result: { content: [{ type: 'text', text: JSON.stringify({ valid, pid: process.pid }) }] } });
      }
      if (params.name === 'exit') {
        if (process.argv.includes('--verify')) {
          writeSync(2, `Stopping with ${process.env.TOKEN}\n`);
        } else {
          console.error('Stopping on purpose');
        }
        process.exit(3);
      }
      if (params.name === 'env') {
        const text = process.env[params.arguments.name] ?? 'not set';
        send({ id, result: { content: [{ type: 'text', text }] } });
      }
      return;
    case 'server/discover':
      if (process.argv.includes('--silent')) {
        return;
      }
      return send({ id, error: { code: -32601, message: 'Method not found' } });
    default:
      send({ id, error: { code: -32601, message: 'Method not found' } });
  }
});
