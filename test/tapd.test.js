'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Tapd, parseResponse } = require('../src/tapd');
const { bugSummary, buildForm, transitions, changesFor, shortBugId } = require('../src/model');

const id = '1010158231500628817';
const bug = { id, status: 'new', current_owner: '张三;', reporter: '李四', title: '登录异常', priority: 'high',
  description: '<p>原文</p>', custom_field_one: 'a' };
const model = {
  nick: '小王', bug, names: { in_progress: '接受/处理', resolved: '已解决' },
  fields: { priority: { options: { high: '高', urgent: '紧急' } }, custom_field_one: { label: '类型' } },
  rules: transitions({ transitions: [
    { StepPrevious: 'start', StepNext: 'new', Appendfield: [{ FieldName: 'module', Notnull: 'yes' }] },
    { StepPrevious: 'new', StepNext: 'in_progress', Appendfield: [
      { FieldName: 'de', Notnull: 'yes' },
      { FieldName: 'auditer', Notnull: 'yes', DefaultValue: [{ Type: 'record_value', Field: 'reporter' }] }
    ] },
    { StepPrevious: 'new', StepNext: 'custom_1', Appendfield: [
      { FieldName: 'remarks', Notnull: 'yes' }, { FieldName: 'custom_field_one', Notnull: 'no' }
    ] },
    { StepPrevious: 'in_progress', StepNext: 'resolved' }
  ] })
};
const ok = data => Response.json({ status: 1, info: 'success', data });

test('long bug IDs survive both string and numeric JSON or fail explicitly on old engines', () => {
  assert.equal(parseResponse(JSON.stringify(bug)).id, id);
  if (Number(process.versions.node.split('.')[0]) >= 22) assert.equal(parseResponse(`{"id":${id}}`).id, id);
  assert.equal(bugSummary(bug).id, id);
});

test('display only the unpadded work item number without truncating longer short IDs', () => {
  assert.equal(shortBugId('1148464494001000935'), '1000935');
  assert.equal(shortBugId('1148464494001000963'), '1000963');
  assert.equal(shortBugId('1148464494000000007'), '7');
  assert.equal(shortBugId('1148464494012345678'), '12345678');
  assert.equal(shortBugId('1010158231500628817'), '500628817');
  assert.equal(shortBugId('1000963'), '1000963');
  assert.equal(shortBugId('123456789012'), '123456789012');
});

test('the displayed bug number is independent of the full ID used for edits and transitions', () => {
  const full = '1148464494001000935';
  const record = { ...bug, id: full };
  const summary = bugSummary(record);
  assert.equal(summary.shortId, '1000935');
  assert.equal(summary.id, full);
  assert.equal(changesFor({ ...model, bug: record, mode: 'edit' }, null, { title: '改名' }).id, full);
  assert.equal(changesFor({ ...model, bug: record, mode: 'flow' }, 'custom_1', { remarks: 'ok' }).id, full);
});

test('personal bearer login, company and project scope; organization entries excluded', async () => {
  const api = new Tapd('private-test', async (url, opts) => {
    assert.equal(url.origin, 'https://api.tapd.cn');
    assert.ok(!url.href.includes('private-test'));
    assert.equal(opts.headers.Authorization, 'Bearer private-test');
    assert.equal(opts.redirect, 'error');
    if (url.pathname === '/users/info') return ok({ id: 123, nick: '张 A', company_id: 42 });
    assert.equal(url.pathname, '/workspaces/user_participant_projects');
    assert.equal(url.searchParams.get('nick'), '张 A');
    assert.equal(url.searchParams.get('company_id'), '42');
    return ok([{ Workspace: { id: '11', name: '项目' } }, { Workspace: { id: '42', category: 'organization' } }]);
  });
  const profile = await api.profile();
  assert.equal(profile.id, '123');
  assert.deepEqual((await api.projects(profile)).map(p => p.id), ['11']);
});

test('TAPD service errors, HTTP errors and network failures do not disclose tokens', async () => {
  for (const request of [
    () => Response.json({ status: 0, info: 'denied private-test' }),
    () => new Response('private-test', { status: 401 }),
    () => { throw new Error('private-test'); }
  ]) {
    await assert.rejects(new Tapd('private-test', request).profile(), e => !e.message.includes('private-test'));
  }
});

test('paginates all results and removes duplicate IDs and every terminal state', async () => {
  const api = new Tapd('token', async url => {
    if (url.pathname === '/workflows/last_steps') return ok({ closed: '关闭', archived: '存档' });
    if (url.pathname === '/workflows/status_map') return ok({ new: '新建', verified: '验证' });
    assert.equal(url.searchParams.get('limit'), '200');
    assert.equal(url.searchParams.has('status'), false);
    const page = url.searchParams.get('page');
    const values = page === '1' ? Array.from({ length: 200 }, (_, i) => ({ id: String(i), status: i === 0 ? 'closed' : 'new' })) :
      [{ id: '199', status: 'new' }, { id: '201', status: 'archived' }, { id, status: 'verified' }];
    return ok(values.map(Bug => ({ Bug })));
  });
  const workflow = await api.workflow('11');
  const results = [];
  for await (const page of api.openBugs('11', workflow)) results.push(...page);
  assert.equal(results.length, 200);
  assert.equal(results.at(-1).id, id);
});

test('uses custom terminal name and stops on an empty extra page', async () => {
  const api = new Tapd('token', async url => {
    assert.equal(url.searchParams.get('status'), '<>custom_done');
    return ok(url.searchParams.get('page') === '1' ? Array.from({ length: 200 }, (_, i) => ({ ...bug, id: String(i) })) : []);
  });
  let count = 0;
  for await (const page of api.openBugs('1', { last: ['custom_done'] })) count += page.length;
  assert.equal(count, 200);
});

test('missing final states cannot silently present a misleading list', async () => {
  await assert.rejects(new Tapd('token', () => ok({})).workflow('11'), /结束状态/);
});

test('read by ID and POST a form without rounding or corrupting special characters', async () => {
  const api = new Tapd('token', (url, options) => {
    if (options.method === 'GET') {
      assert.equal(url.searchParams.get('id'), id);
      return ok([{ Bug: bug }]);
    }
    assert.equal(options.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.equal(options.body.get('workspace_id'), '11');
    assert.equal(options.body.get('title'), 'A+B & 特殊字符');
    return ok({ Bug: bug });
  });
  assert.equal((await api.detail('11', id)).id, id);
  assert.equal((await api.save('11', { title: 'A+B & 特殊字符', workspace_id: '22' })).id, id);
});

test('reads bug comments and creates a comment with the bound author', async () => {
  const commentId = '1010158231500628999';
  const api = new Tapd('token', (url, options) => {
    assert.equal(url.pathname, '/comments');
    if (options.method === 'GET') {
      assert.equal(url.searchParams.get('workspace_id'), '11');
      assert.equal(url.searchParams.get('entry_id'), id);
      assert.equal(url.searchParams.get('entry_type'), 'bug|bug_remark');
      return ok([{ Comment: { id: commentId, entry_id: id, workspace_id: '11', description: '<p>旧评论</p>' } }]);
    }
    assert.equal(options.body.get('workspace_id'), '11');
    assert.equal(options.body.get('entry_type'), 'bug');
    assert.equal(options.body.get('entry_id'), id);
    assert.equal(options.body.get('description'), '<p>新评论</p>');
    assert.equal(options.body.get('author'), '小王');
    return ok({ Comment: { id: commentId, entry_id: id, workspace_id: '11', description: '<p>新评论</p>' } });
  });
  assert.equal((await api.comments('11', id))[0].description, '<p>旧评论</p>');
  assert.equal((await api.addComment('11', id, '<p>新评论</p>', '小王')).id, commentId);
});

test('reads a single comment by full ID and updates only its body under the authenticated account', async () => {
  const commentId = '1010158231500628999';
  const description = '<p>A+B & 中文</p>';
  const api = new Tapd('token', (url, options) => {
    assert.equal(url.pathname, '/comments');
    if (options.method === 'GET') {
      assert.equal(url.searchParams.get('workspace_id'), '11');
      assert.equal(url.searchParams.get('entry_id'), id);
      assert.equal(url.searchParams.get('id'), commentId);
      return ok([{ Comment: { id: '1' } }, { Comment: { id: commentId, author: '小王' } }]);
    }
    assert.equal(options.method, 'POST');
    assert.deepEqual(Object.fromEntries(options.body), { workspace_id: '11', id: commentId, description });
    return ok({ id: commentId, description });
  });
  assert.deepEqual(await api.comments('11', id, undefined, commentId), [{ id: commentId, author: '小王' }]);
  assert.equal((await api.updateComment('11', commentId, description)).id, commentId);
  const mismatch = new Tapd('token', () => ok({ Comment: { id: '2' } }));
  await assert.rejects(mismatch.updateComment('11', commentId, description), /评论 ID 不一致/);
});

test('create requires title and start-rule fields and applies template defaults', () => {
  const create = { ...model, bug: {}, mode: 'create' };
  assert.throws(() => changesFor(create, null, { title: ' ' }), /标题/);
  assert.throws(() => changesFor(create, null, { title: '新增' }), /模块/);
  const changes = changesFor(create, null, { title: '新增', module: 'A', status: 'closed', id });
  assert.equal(changes.id, undefined);
  assert.equal(changes.status, undefined);
  assert.equal(changes.reporter, model.nick);
  assert.equal(changes.is_validate_template_required_fields, '1');
});

test('edit only sends changed fields and preserves description and owner', () => {
  const edit = { ...model, mode: 'edit' };
  const changes = changesFor(edit, null, { id: '22', title: '改名', status: 'closed', description: bug.description });
  assert.deepEqual(changes, { id, title: '改名', current_user: model.nick, keep_owner: '1' });
  assert.throws(() => changesFor(edit, null, {}), /没有/);
  const field = buildForm(edit).fields.find(f => f.key === 'priority_label');
  assert.equal(field.value, '高');
  assert.deepEqual(field.options[1], ['紧急', '紧急']);
});

test('transfer changes only the handler and keeps the current workflow status', () => {
  const transfer = { ...model, mode: 'transfer', bug: { ...bug, status: 'in_progress', current_owner: '张三;' } };
  const form = buildForm(transfer);
  assert.deepEqual(form.fields.map(field => field.key), ['current_owner']);
  const changes = changesFor(transfer, null, { current_owner: '王五' });
  assert.equal(changes.current_owner, '王五');
  assert.equal(changes.status, undefined);
  assert.equal(changes.is_validate_workflow_transition, undefined);
  assert.equal(changes.id, bug.id);
  assert.throws(() => changesFor(transfer, null, { current_owner: ' ' }), /处理人/);
  assert.throws(() => changesFor(transfer, null, { current_owner: '张三;' }), /没有/);
});

test('accept uses bound owner, developer and reporter fallback, enables workflow validation', () => {
  const changes = changesFor({ ...model, mode: 'accept' }, 'closed', { current_owner: '其他人' });
  assert.equal(changes.current_owner, model.nick);
  assert.equal(changes.de, model.nick);
  assert.equal(changes.auditer, bug.reporter);
  assert.equal(changes.status, 'in_progress');
  for (const key of ['access', 'transition', 'condition', 'required_fields']) {
    assert.equal(changes['is_validate_workflow_' + key], '1');
  }
  assert.throws(() => changesFor({ ...model, mode: 'accept', rules: [] }, null, {}), /接受路径/);
});

test('reject invalid edges and missing values while allowing configured custom fields', () => {
  const flow = { ...model, mode: 'flow' };
  assert.throws(() => changesFor(flow, 'resolved', {}), /不允许/);
  assert.throws(() => changesFor(flow, 'custom_1', {}), /备注/);
  const update = changesFor(flow, 'custom_1', { remarks: 'ok', custom_field_one: 'b', is_validate_workflow_access: '0' });
  assert.equal(update.status, 'custom_1');
  assert.equal(update.remarks, 'ok');
  assert.equal(update.custom_field_one, 'b');
  assert.equal(update.is_validate_workflow_access, '1');
});

test('every transition exposes the original rich description and only writes it when edited', () => {
  const html = '<p>原文<img src="/tfl/step.png"></p>\r\n<a data-name="a.log" href="/a">a.log</a>';
  for (const to of ['resolved', 'closed', 'custom_done']) {
    const flow = { ...model, mode: 'flow', bug: { ...bug, description: html },
      rules: [{ from: bug.status, to, fields: [] }] };
    const desc = buildForm(flow, to).fields.find(field => field.key === 'description');
    assert.equal(desc.type, 'textarea');
    assert.equal(desc.value, html);
    assert.equal(desc.required, false);
    assert.ok(!Object.hasOwn(changesFor(flow, to, {}), 'description'));
    const edited = html + '<p><b>已验证</b></p>';
    const saved = changesFor(flow, to, { description: edited });
    assert.equal(saved.id, id);
    assert.equal(saved.status, to);
    assert.equal(saved.description, edited);
  }
});

test('a workflow description default cannot replace existing content or remove required checks', () => {
  const flow = { ...model, mode: 'flow', rules: [{ from: bug.status, to: 'done', fields: [
    { FieldName: 'description', Notnull: 'yes', DefaultValue: [{ Type: 'default_value', Value: '模板' }] }
  ] }] };
  const fields = buildForm(flow, 'done').fields.filter(field => field.key === 'description');
  assert.equal(fields.length, 1);
  assert.equal(fields[0].value, bug.description);
  assert.equal(fields[0].required, true);
  assert.throws(() => changesFor(flow, 'done', { description: '' }), /详细描述/);
  assert.equal(changesFor(flow, 'done', {}).description, bug.description);
});

test('resolving a bug defaults to its reporter, even when the workflow suggests a different owner', () => {
  for (const to of ['resolved', 'custom_resolved']) {
    const source = { ...model, mode: 'flow', names: { [to]: to === 'resolved' ? '待验证' : '已解决' },
      rules: [{ from: bug.status, to, fields: [
        { FieldName: 'current_owner', DefaultValue: [{ Type: 'default_value', Value: '其他用户' }] }
      ] }] };
    const field = buildForm(source, to).fields.find(f => f.key === 'current_owner');
    assert.equal(field.value, '李四');
    assert.equal(field.defaultsToReporter, true);
    assert.equal(changesFor(source, to, {}).current_owner, '李四');
    assert.equal(changesFor(source, to, { current_owner: '王五' }).current_owner, '王五');
    const missing = { ...source, bug: { ...bug, reporter: '' } };
    assert.equal(changesFor(missing, to, {}).current_owner, '其他用户');
  }
  assert.equal(changesFor({ ...model, mode: 'flow' }, 'custom_1', { remarks: '好' }).current_owner, bug.current_owner);
});
