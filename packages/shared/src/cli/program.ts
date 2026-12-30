import { stripVTControlCharacters } from 'node:util';
import { Command, CommanderError, type Option } from 'commander';
import { cliInputErrors } from './cli-errors.ts';

/** Prevents untrusted text from changing terminal state or breaking onto another row. */
export function terminalText(value: string): string {
  return stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
}

/** Configures the help, global JSON option and diagnostics both CLIs use. */
export function createCliProgram(name: string): Command {
  const program = new Command(name)
    .helpOption('-h, --help', 'Show help')
    .helpCommand('help [command]', 'Show help for a command')
    .configureOutput({
      outputError: (message, write) => write(`${terminalText(message.trimEnd())}\n`),
    })
    .showSuggestionAfterError()
    .exitOverride();
  return addCliJsonOption(program);
}

/** Adds the JSON switch, allowing repeats for compatibility with existing scripts. */
export function addCliJsonOption(command: Command): Command {
  return command.option('--json', 'Print the result as JSON');
}

/** Parses and dispatches one CLI invocation without terminating pending terminal writes. */
export async function runCliProgram(program: Command, argv: string[]): Promise<void> {
  try {
    if (!argv.length) {
      program.help();
    }
    await program.parseAsync(argv, { from: 'user' });
  } catch (error) {
    if (error instanceof CommanderError) {
      process.exitCode = error.exitCode;
      return;
    }
    console.error(terminalText(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}

/** Registers a switch and rejects a second occurrence, which Commander normally accepts. */
export function addSingleFlag(command: Command, option: Option): Command {
  let seen = false;
  command.addOption(option);
  return command.on(`option:${option.name()}`, () => {
    if (seen) {
      throw cliInputErrors.duplicate(option.flags);
    }
    seen = true;
  });
}

/** Parses an option that accepts one non-dash value. */
export function singleOptionValue(flag: string, value: string, previous: string | undefined): string {
  if (previous !== undefined) {
    throw cliInputErrors.duplicate(flag);
  }
  if (value.startsWith('-')) {
    throw cliInputErrors.dashValue(flag);
  }
  return value;
}

/** Appends one value in input order, without consuming extra operands as values. */
export function repeatedOptionValue(
  flag: string,
  value: string,
  previous: string[] | undefined,
  allowDash: boolean,
): string[] {
  if (!allowDash && value.startsWith('-')) {
    throw cliInputErrors.dashValue(flag);
  }
  return [...(previous ?? []), value];
}

/** Appends the parts of one comma-separated value in input order, after the values of earlier repeats. */
export function commaSeparatedOptionValue(flag: string, value: string, previous: string[] | undefined): string[] {
  const parts = value.split(',').map((part) => part.trim());

  if (parts.some((part) => part === '')) {
    throw cliInputErrors.emptyValuePart(flag);
  }

  return parts.reduce((values, part) => repeatedOptionValue(flag, part, values, false), previous ?? []);
}
