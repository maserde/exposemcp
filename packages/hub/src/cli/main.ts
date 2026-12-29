#!/usr/bin/env node
import { runCliProgram } from '@exposemcp/shared';
import { createHubProgram } from './hub-program.ts';

await runCliProgram(createHubProgram(), process.argv.slice(2));
