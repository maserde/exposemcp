import assert from 'node:assert/strict';
import { test } from 'node:test';
import pino from 'pino';
import { Firewall, linuxRules, macRules } from './firewall.ts';

const user = { uid: 450, gid: 450 };

function setup() {
  const state = { open: true, works: true, loads: [] as number[][] };
  const firewall = new Firewall({
    node: '',
    logger: pino({ level: 'silent' }),
    load: async (_uid, ports) => {
      state.loads.push(ports);
      state.open = !state.works;
    },
    isOpen: async () => state.open,
  });
  return { state, firewall };
}

test('loads the rules once, and again when the ports change or the rules are gone', async () => {
  const { state, firewall } = setup();
  await Promise.all([firewall.ensure(user, []), firewall.ensure(user, [])]);
  assert.deepEqual(state.loads, [[]]);
  await firewall.ensure(user, [5432]);
  assert.deepEqual(state.loads, [[], [5432]]);
  state.open = true;
  await firewall.ensure(user, [5432]);
  assert.equal(state.loads.length, 3);
});

test('fails when the rules have no effect, and works again later', async () => {
  const { state, firewall } = setup();
  state.works = false;
  await assert.rejects(firewall.ensure(user, []), /does not block local ports/);
  await assert.rejects(firewall.ensure(user, []), /does not block local ports/);
  state.works = true;
  await firewall.ensure(user, []);
});

test('the rules allow only DNS and the approved ports', () => {
  assert.equal(
    macRules(450, [5432]),
    `pass out quick on lo0 proto { tcp udp } from any to any port { 53 5432 } user 450
block return out quick on lo0 proto tcp from any to any user 450 flags S/SA
block return out quick on lo0 proto udp from any to any user 450
`,
  );
  assert.equal(linuxRules([5432]).match(/RETURN/g)?.length, 4);
  assert.match(linuxRules([]), /--ctstate NEW -j REJECT\nCOMMIT\n$/);
});
