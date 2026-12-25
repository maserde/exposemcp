/**
 * Splits a stream into lines. `node:readline` is not used, because it has no size limit, and also splits at U+2028,
 * which is allowed inside a JSON text.
 */
export function splitLines(onLine: (line: string) => void, maxBytes: number): (chunk: Buffer) => void {
  let parts: Buffer[] = [];
  let bytes = 0;
  const add = (part: Buffer) => {
    bytes += part.length;
    if (bytes > maxBytes) {
      throw new Error(`The MCP wrote a line with more than ${maxBytes} bytes.`);
    }
    parts.push(part);
  };
  return (chunk) => {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      add(chunk.subarray(start, end));
      const line = Buffer.concat(parts).toString().replace(/\r$/, '');
      parts = [];
      bytes = 0;
      start = end + 1;
      if (line) {
        onLine(line);
      }
    }
    add(chunk.subarray(start));
  };
}
