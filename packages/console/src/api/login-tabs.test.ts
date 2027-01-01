import assert from 'node:assert/strict';
import { test } from 'node:test';
import { waitFor } from '@exposemcp/hub/testing/start-test-hub.ts';
import { reactive } from 'vue';
import { connectLoginTabs, type TabLogin } from './login-tabs.ts';

test('the tab of the login hears that another tab waited for it', async (t) => {
  const login: TabLogin = { userId: 'usr_1', authenticatedAt: '2027-01-01T10:00:00.000Z' };
  const seen: TabLogin[] = [];
  let used = 0;
  let wrong = 0;
  const waiting = connectLoginTabs(
    (now) => {
      seen.push({ userId: now.userId, authenticatedAt: now.authenticatedAt });
      return true;
    },
    () => wrong++,
  );
  const other = connectLoginTabs(
    () => false,
    () => wrong++,
  );
  const loginTab = connectLoginTabs(
    () => false,
    () => used++,
  );
  t.after(() => {
    for (const tab of [waiting, other, loginTab]) {
      tab.close();
    }
  });

  // The session of a page is reactive and has more fields, and a channel cannot send such an object.
  loginTab.announce(reactive({ ...login, role: { name: 'owner' } }));
  await waitFor(() => used === 1);
  assert.deepEqual(seen, [login]);
  assert.equal(wrong, 0);
});
