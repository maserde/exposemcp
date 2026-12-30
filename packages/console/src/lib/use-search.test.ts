import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ref } from 'vue';
import { matches, useFilter, useSearch } from './use-search.ts';

const items = [
  { id: 'mcp_a', name: 'grafana' },
  { id: 'mcp_b', name: 'home-assistant' },
];

test('a search finds all words in any order and ignores upper case', () => {
  assert.equal(matches('Ana Prameswari ana@example.com', 'EXAMPLE ana'), true);
  assert.equal(matches('Ana Prameswari', 'ana yoga'), false);
  assert.equal(matches('grafana', ''), true);
});

test('spaces around the search text do not hide items', () => {
  const { text, found } = useFilter(
    () => items,
    (item) => item.name,
  );
  text.value = '  graf ';
  assert.deepEqual(
    found.value.map((item) => item.id),
    ['mcp_a'],
  );
});

test('an item that is cleared stays in the view of selected items', () => {
  const selected = ref(['mcp_a']);
  const { only, found } = useSearch(ref(items), (item) => item.name, selected);
  only.value = true;
  selected.value = [];
  assert.deepEqual(
    found.value.map((item) => item.id),
    ['mcp_a'],
  );
  only.value = false;
  assert.equal(found.value.length, 2);
});
