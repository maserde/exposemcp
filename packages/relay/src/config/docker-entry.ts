const envName = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Convert a simple Docker invocation into a copyable suggestion, never an executable entry. */
export function dockerEntryMessage(args: string[] = [], env: Record<string, string> = {}): string {
  const prefix = 'The docker command is not allowed. Use an image entry instead.';
  if (args[0] !== 'run') {
    return prefix;
  }

  const imageEnv: [string, string][] = [];
  let index = 1;
  for (; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '-i' || arg === '--rm') {
      continue;
    }
    if (arg === '-e') {
      const name = args[index + 1];
      if (name?.includes('=')) {
        return `${prefix} -e NAME=value is not allowed. Use an environment reference.`;
      }
      if (!name || !envName.test(name)) {
        return `${prefix} -e must be followed by an environment variable name.`;
      }
      const reference = Object.hasOwn(env, name) ? env[name] : undefined;
      imageEnv.push([name, reference && /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(reference) ? reference : `\${${name}}`]);
      index += 1;
      continue;
    }
    if (arg.startsWith('-')) {
      const flag = /^--[a-zA-Z][a-zA-Z0-9-]*|^-[a-zA-Z]/.exec(arg)?.[0];
      return flag ? `${prefix} Docker option ${flag} is not allowed.` : `${prefix} This Docker option is not allowed.`;
    }
    break;
  }

  const image = args[index];
  if (!image) {
    return `${prefix} docker run must specify an image.`;
  }
  const toolArgs = args.slice(index + 1);
  const example = {
    image,
    ...(toolArgs.length > 0 && { args: toolArgs }),
    ...(imageEnv.length > 0 && { env: Object.fromEntries(imageEnv) }),
  };
  return `${prefix} Copy this image entry: ${JSON.stringify(example)}`;
}
