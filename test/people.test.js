'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Tapd } = require('../src/tapd');
const { buildForm, changesFor } = require('../src/model');
const { memberToken, matchingMembers } = require('../media/people');

const ok = data => Response.json({ status: 1, data });
const denied = () => Response.json({ status: 0, info: '无权读取成员' });
const roster = [
  { UserWorkspace: { user: 'Amy', name: '张晓', email: 'omit@example.test' } },
  { UserWorkspace: { user: 'Bob', name: '张晓' } },
  { UserWorkspace: { user: 'Amy' } },
  { UserWorkspace: { user: '李工' } },
  { UserWorkspace: { user: 134, name: 0 } },
  { UserWorkspace: { name: '没有昵称' } }
];

test('look up all company members lazily and share a directory across projects in that company', async () => {
  const requests = [];
  const api = new Tapd('test', async (url, options) => {
    requests.push([url.pathname, Object.fromEntries(url.searchParams), options.method]);
    if (url.pathname === '/workspaces/user_participant_projects') {
      return ok([{ Workspace: { id: 11, company_id: 42 } }, { Workspace: { id: 12, company_id: 42 } }]);
    }
    return ok(roster);
  });
  const projects = await api.projects({ nick: 'Amy', company: '99' });
  assert.equal(requests.length, 1);
  const [first, second] = await Promise.all(projects.map(project => api.members(project)));
  assert.equal(first.scope, 'company');
  assert.deepEqual(first.items, [{ nick: '李工', name: '' }, { nick: 'Amy', name: '张晓' }, { nick: 'Bob', name: '张晓' }]);
  assert.equal(first.items, second.items);
  await api.members(projects[0]);
  assert.deepEqual(requests.slice(1), [['/workspaces/users', { workspace_id: '42', fields: 'user,name' }, 'GET']]);
});

test('use the scoped login company or resolve it from project details if absent', async () => {
  const requests = [];
  const api = new Tapd('test', async url => {
    requests.push([url.pathname, url.searchParams.get('workspace_id')]);
    if (url.pathname === '/workspaces/user_participant_projects') return ok([{ Workspace: { id: 11 } }]);
    if (url.pathname === '/workspaces/get_workspace_info') return ok({ Workspace: { id: 12, company_id: 77 } });
    return ok(roster);
  });
  const [scoped] = await api.projects({ nick: 'Amy', company: '42' });
  await api.members(scoped);
  const project = { id: '12' };
  await api.members(project);
  await api.members(project);
  assert.deepEqual(requests.slice(1), [
    ['/workspaces/users', '42'], ['/workspaces/get_workspace_info', '12'], ['/workspaces/users', '77']
  ]);
});

test('missing or denied company directory uses only the current project and identifies the fallback', async () => {
  for (const unavailable of [denied, () => ok([]), () => ok(null)]) {
    const api = new Tapd('test', async url => {
      const id = url.searchParams.get('workspace_id');
      if (id === '42' || url.pathname === '/workspaces/get_workspace_info') return unavailable();
      return ok([{ UserWorkspace: { user: 'member-' + id } }]);
    });
    for (const project of [{ id: '11', company: '42' }, { id: '12' }]) {
      const result = await api.members(project);
      assert.equal(result.scope, 'project');
      assert.deepEqual(result.items, [{ nick: 'member-' + project.id, name: '' }]);
    }
  }
});

test('failed member lookup is retryable and the cache is scoped to the account and expires', async t => {
  const project = { id: '11', company: '42' };
  let attempts = 0;
  const api = new Tapd('test', async () => ++attempts < 3 ? denied() : ok(roster));
  await assert.rejects(api.members(project), /无权读取成员/);
  const result = await api.members(project);
  assert.equal(result.scope, 'company');
  assert.equal(attempts, 3);
  const other = new Tapd('other', async () => ok([{ user: 'other' }]));
  assert.deepEqual((await other.members(project)).items, [{ nick: 'other', name: '' }]);
  t.mock.method(Date, 'now', () => result.expires + 1);
  await api.members(project);
  assert.equal(attempts, 4);
  api.dispose();
  assert.equal(api.directories.size, 0);
});

test('logout cancels a pending directory query without starting a project query', async () => {
  let count = 0;
  const api = new Tapd('test', async (url, { signal }) => new Promise((resolve, reject) => {
    count++;
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  const pending = api.members({ id: '11', company: '42' });
  api.dispose();
  await assert.rejects(pending, /取消/);
  assert.equal(count, 1);
});

test('filter by the first character of a real name or a case-insensitive nickname, preserving homonyms', () => {
  const items = [{ name: '张晓', nick: 'Amy' }, { name: '张晓', nick: 'Bob' }, { name: '', nick: '李工' }];
  assert.deepEqual(matchingMembers(items, '张'), items.slice(0, 2));
  assert.deepEqual(matchingMembers(items, '晓'), items.slice(0, 2));
  assert.deepEqual(matchingMembers(items, 'my'), [items[0]]);
  assert.deepEqual(matchingMembers(items, '李'), [items[2]]);
  assert.deepEqual(matchingMembers(items, '无'), []);
  assert.equal(matchingMembers(items, ''), items);
  const others = [{ name: '小张', nick: 'foo' }, { name: '张', nick: 'bar' }];
  assert.deepEqual(matchingMembers(others.concat(items), '张'), [others[1], items[0], items[1], others[0]]);
});

test('replace the active nickname and preserve neighbors, including when appending after a separator', () => {
  assert.deepEqual(memberToken('林夏;', 0, 3), { from: 0, to: 3, query: '林夏;' });
  assert.deepEqual(memberToken('林夏;', 3, 3), { from: 3, to: 3, query: '' });
  assert.deepEqual(memberToken('林夏； 张 ;王敏', 5, 5), { from: 3, to: 6, query: '张' });
  assert.deepEqual(memberToken('林夏;AM', 5, 5), { from: 3, to: 5, query: 'am' });
});

test('all editable people fields use a picker, including workflow and custom user fields', () => {
  const fields = { participator: {}, custom_field_one: { html_type: 'user_chooser' } };
  const model = { fields, bug: { id: '123', status: 'new' }, names: {}, nick: 'me',
    rules: [{ from: 'new', to: 'in_progress', fields: [{ FieldName: 'auditer' }, { FieldName: 'de' }] }] };
  for (const mode of ['create', 'edit', 'flow', 'accept']) {
    const spec = buildForm({ ...model, mode }, 'in_progress');
    const people = spec.fields.filter(field => field.type === 'person').map(field => field.key);
    assert.deepEqual(people, ['flow', 'accept'].includes(mode)
      ? ['current_owner', 'auditer', 'de'] : ['current_owner', 'cc', 'participator', 'custom_field_one']);
  }
  const values = { current_owner: 'Amy', auditer: 'Bob' };
  assert.equal(changesFor({ ...model, mode: 'flow' }, 'in_progress', values).current_owner, 'Amy');
  assert.equal(changesFor({ ...model, mode: 'accept' }, 'in_progress', values).current_owner, 'me');
});
