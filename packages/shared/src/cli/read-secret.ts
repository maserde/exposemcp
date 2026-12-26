import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

type WriteDone = (error?: Error | null) => void;

/** Reads one line from a pipe, or from the keyboard without showing it. A command argument would stay in the shell history (BE-16). */
export async function readSecret(prompt: string): Promise<string> {
  const { stdin, stderr } = process;
  const hidden = new Writable({ write: (_chunk: unknown, _encoding: BufferEncoding, done: WriteDone): void => done() });
  const lines = createInterface({ input: stdin, output: hidden, terminal: stdin.isTTY });
  if (stdin.isTTY) {
    stderr.write(prompt);
  }
  try {
    const { value } = await lines[Symbol.asyncIterator]().next();
    return value?.trim() ?? '';
  } finally {
    lines.close();
    if (stdin.isTTY) {
      stderr.write('\n');
    }
  }
}
