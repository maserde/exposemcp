import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { checkFolder, shareFolder, unshareFolder } from './shared-folder.ts';

const isMac = process.platform === 'darwin';
/** A system user that exists on every Mac. */
const user = { name: '_www', uid: 70, gid: 70 };

async function setup(t: TestContext) {
  const homes = await realpath(await mkdtemp(join(tmpdir(), 'homes-')));
  t.after(() => rm(homes, { recursive: true }));
  for (const folder of ['me/projects/app/src', 'me/other', 'me/.ssh', 'me/Documents/work']) {
    await mkdir(join(homes, folder), { recursive: true });
  }
  await writeFile(join(homes, 'me/projects/app/src/a.txt'), 'a');
  return homes;
}

const rights = (path: string) =>
  execFileSync('/bin/ls', ['-lde', path], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes(user.name));

test('accepts only normal folders inside a home folder', async (t) => {
  const homes = await setup(t);
  assert.equal(await checkFolder(join(homes, 'me/projects'), homes), join(homes, 'me/projects'));
  await symlink(join(homes, 'me/.ssh'), join(homes, 'me/link'));
  for (const [folder, reason] of [
    ['me', /Choose a folder inside a home folder/],
    ['', /Choose a folder inside a home folder/],
    ['..', /Choose a folder inside a home folder/],
    ['me/.ssh', /hidden folders/],
    ['me/link', /hidden folders/],
    ['me/projects/app/src/a.txt', /not a folder/],
    ['me/missing', /does not exist/],
  ] as const) {
    await assert.rejects(checkFolder(join(homes, folder), homes), reason, folder);
  }
  if (isMac) {
    await assert.rejects(checkFolder(join(homes, 'me/Documents/work'), homes), /macOS protects the folder "Documents"/);
  }
});

test('gives and removes exactly the needed rights', { skip: !isMac }, async (t) => {
  const homes = await setup(t);
  const [me, projects, app] = ['me', 'me/projects', 'me/projects/app'].map((path) => join(homes, path)) as [
    string,
    string,
    string,
  ];
  await shareFolder(app, user, homes);
  assert.match(rights(me).join(), /allow search$/, 'only the right to pass through');
  assert.match(rights(projects).join(), /allow search$/);
  assert.match(rights(app).join(), /allow list,add_file,search,delete/);
  assert.equal(rights(join(app, 'src/a.txt')).length, 1);
  assert.deepEqual(rights(join(homes, 'me/other')), []);
  await writeFile(join(app, 'src/new.txt'), 'new');
  assert.equal(rights(join(app, 'src/new.txt')).length, 1, 'new files get the rights too');
  const all = execFileSync('/bin/ls', ['-le', join(app, 'src')], { encoding: 'utf8' });
  assert.match(all, new RegExp(`user:${userInfo().username} inherited allow read,write`), 'the owner can change them');

  const other = join(homes, 'me/other');
  await shareFolder(other, user, homes);
  await unshareFolder(app, user, [other], homes);
  for (const path of [projects, app, join(app, 'src'), join(app, 'src/a.txt'), join(app, 'src/new.txt')]) {
    assert.deepEqual(rights(path), [], path);
  }
  assert.equal(rights(me).length, 1, 'the other shared folder still needs it');
  await unshareFolder(other, user, [], homes);
  assert.deepEqual([...rights(me), ...rights(other)], []);
});
