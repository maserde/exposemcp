import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

type WriteDone = (error?: Error | null) => void;

/** Reads one line from a pipe, or from the keyboard without showing it. A command argument would stay in the shell history (BE-16). */
export async function readSecret(prompt: string): Promise<string> {
  const [value] = await readSecrets([prompt]);
  return value ?? '';
}

/** Reads each prompted secret using one line reader, including when stdin is a pipe. */
export async function readSecrets(prompts: readonly string[]): Promise<string[]> {
  if (!prompts.length) {
    return [];
  }
  const { stdin, stderr } = process;
  const hidden = new Writable({ write: (_chunk: unknown, _encoding: BufferEncoding, done: WriteDone): void => done() });
  const lines = createInterface({ input: stdin, output: hidden, terminal: stdin.isTTY });
  const values: string[] = [];
  const iterator = lines[Symbol.asyncIterator]();
  try {
    for (const prompt of prompts) {
      if (stdin.isTTY) {
        stderr.write(prompt);
      }
      const { value } = await iterator.next();
      values.push(value?.trim() ?? '');
      if (stdin.isTTY) {
        stderr.write('\n');
      }
    }
    return values;
  } finally {
    lines.close();
  }
}
