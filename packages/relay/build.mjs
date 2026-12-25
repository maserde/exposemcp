import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';

const workspace = import.meta.dirname;
const root = resolve(workspace, '../..');
const projectLicense = join(root, 'LICENSE');

/** Find the actual package, ignoring directory manifests that only set module scope. */
async function packageFor(input) {
  let directory = dirname(resolve(workspace, input));
  for (;;) {
    const manifest = await readFile(join(directory, 'package.json'), 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    });
    if (manifest) {
      const { name, version } = JSON.parse(manifest);
      if (name && version) {
        return { directory, name, version };
      }
    }
    const parent = dirname(directory);
    if (directory === root || parent === directory) {
      throw new Error(`No package manifest for bundled input: ${input}`);
    }
    directory = parent;
  }
}

/** Only report packages whose inputs contributed bytes to the shipped file. */
async function bundledLicenses(inputs) {
  const packages = new Map();
  for (const [input, { bytesInOutput }] of Object.entries(inputs)) {
    if (bytesInOutput === 0) {
      continue;
    }
    const pkg = await packageFor(input);
    if (pkg.directory !== workspace) {
      packages.set(pkg.directory, pkg);
    }
  }

  const notices = [];
  for (const { directory, name, version } of packages.values()) {
    const localWorkspace = directory === join(root, 'packages', 'shared');
    const entries = localWorkspace ? ['LICENSE'] : await readdir(directory);
    const licenses = entries.filter((file) => /^(?:licen[sc]es?|copying)(?:[._-].*)?$/i.test(file)).sort();
    if (licenses.length === 0) {
      throw new Error(`No license text found for bundled package ${name}@${version}.`);
    }
    const files = [...licenses, ...entries.filter((file) => /^notice(?:[._-].*)?$/i.test(file)).sort()];
    const texts = [];
    for (const file of files) {
      const text = await readFile(localWorkspace ? projectLicense : join(directory, file), 'utf8');
      if (!text.trim()) {
        throw new Error(`Empty ${file} for bundled package ${name}@${version}.`);
      }
      texts.push(`${file}\n\n${text}${text.endsWith('\n') ? '' : '\n'}`);
    }
    notices.push(`=== ${name}@${version} ===\n\n${texts.join('\n')}`);
  }
  return `${notices.sort().join('\n')}\n`;
}

/** Write the bundle only after all its license texts have been found. */
async function buildRelay() {
  const outfile = 'dist/relay.mjs';
  const { metafile, outputFiles } = await build({
    absWorkingDir: workspace,
    entryPoints: ['src/cli/main.ts'],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    metafile: true,
    write: false,
  });
  const notices = await bundledLicenses(metafile.outputs[outfile].inputs);
  await mkdir(join(workspace, 'dist'), { recursive: true });
  await writeFile(join(workspace, 'dist', 'THIRD-PARTY-LICENSES.txt'), notices);
  await writeFile(outputFiles[0].path, outputFiles[0].contents);
  await chmod(outputFiles[0].path, 0o755);
}

await buildRelay();
