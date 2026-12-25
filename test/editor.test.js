'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compileFunction } = require('node:vm');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');

// Run the panel's real message handler with a local VS Code stub.
const filename = require.resolve('../src/editor');
const requireFromEditor = createRequire(filename);
const mount = compileFunction(readFileSync(filename, 'utf8'), ['module', 'require'], { filename });

async function editor(mode, comments = []) {
  const messages = [], writes = [];
  const updates = [];
  let record = { id: '1133056587001000935', title: '原内容', status: 'new', modified: '0' };
  let receive, dispose, disposed = false, refreshes = 0;
  const panel = {
    webview: {
      onDidReceiveMessage(handler) { receive = handler; },
      postMessage(message) { messages.push(message); }
    },
    onDidDispose(handler) { dispose = handler; },
    dispose() { disposed = true; dispose(); }
  };
  const vscode = {
    ViewColumn: { Active: 1 },
    window: { createWebviewPanel: () => panel, setStatusBarMessage() {}, showInformationMessage() {} }
  };
  const mod = {};
  mount(mod, name => name === 'vscode' ? vscode : requireFromEditor(name));
  const api = {
    async fields() { return {}; },
    async transitions() {
      return [
        { StepPrevious: 'new', StepNext: 'in_progress' },
        { StepPrevious: 'in_progress', StepNext: 'closed' }
      ];
    },
    async detail() { return record; },
    async profile() { return { nick: '我', id: '123' }; },
    async comments(project, entryId, signal, id) {
      return comments.filter(comment => !id || comment.id === id).map(comment => ({ ...comment }));
    },
    async updateComment(project, id, description) {
      updates.push({ project, id, description });
      const comment = comments.find(comment => comment.id === id);
      comment.description = description;
      return comment;
    },
    async addComment(project, entryId, description, author) {
      const comment = { id: '1133056587001000999', entry_id: entryId, workspace_id: project,
        description, author, entry_type: 'bug', created: '2026-12-21 12:00:00' };
      comments.push(comment);
      return comment;
    },
    async save(project, changes) {
      writes.push(changes);
      record = { ...record, ...changes, modified: String(writes.length) };
      return { id: record.id };
    }
  };
  mod.exports.openEditor({
    api, mode, id: mode === 'create' ? undefined : record.id,
    project: { id: '33056587' }, names: {}, nick: '我',
    render() {}, onSaved() { refreshes++; }
  });
  const send = async message => { await receive(message); return messages.at(-1); };
  const loaded = await send({ type: 'ready' });
  return { api, writes, comments, updates, loaded, send, get disposed() { return disposed; }, get refreshes() { return refreshes; } };
}

test('edit, accept and terminal transition reload fresh detail and actions in the same panel', async () => {
  const page = await editor('edit');
  const edited = await page.send({ type: 'save', mode: 'edit', values: { title: '新标题' } });
  assert.equal(edited.mode, 'detail');
  assert.equal(edited.bug.title, '新标题');
  assert.equal(edited.bug.modified, '1');
  assert.equal(edited.accept.to, 'in_progress');
  const accepted = await page.send({ type: 'save', mode: 'accept', values: {} });
  assert.equal(accepted.bug.owner, '我');
  assert.equal(accepted.accept, undefined);
  assert.deepEqual(accepted.flows.map(f => f.to), ['closed']);
  assert.deepEqual(accepted.transfer.fields.map(field => field.key), ['current_owner']);
  const transferred = await page.send({ type: 'save', mode: 'transfer', values: { current_owner: '其他人' } });
  assert.equal(transferred.bug.owner, '其他人');
  assert.equal(page.writes.at(-1).status, undefined);
  const closed = await page.send({ type: 'save', mode: 'flow', target: 'closed', values: {} });
  assert.equal(closed.mode, 'detail');
  assert.equal(closed.bug.status, 'closed');
  assert.deepEqual(closed.flows, []);
  assert.equal(page.refreshes, 4);
  assert.equal(page.disposed, false);
});

test('a terminal transition saves formatted text and an attachment together and refreshes the same panel', async () => {
  const page = await editor('flow');
  const original = '<p>复现步骤<img src="/tfl/step.png"></p>';
  const started = await page.send({ type: 'save', mode: 'flow', target: 'in_progress', values: { description: original } });
  assert.equal(started.flows[0].fields.find(f => f.key === 'description').value, original);
  page.api.call = async (path, body) => {
    assert.equal(path, 'files/upload_attachment');
    assert.equal(body.get('entry_id'), started.bug.id);
    return { Attachment: { id: '1133056587001000797', workspace_id: '33056587', entry_id: started.bug.id } };
  };
  const closed = await page.send({ type: 'save', mode: 'flow', target: 'closed',
    values: { description: original + '<p><strong>已验证</strong><a href="tapd-file:1">save.db</a></p>' },
    files: [{ key: 'tapd-file:1', name: 'save.db', bytes: Uint8Array.of(42).buffer }] });
  assert.equal(page.writes.length, 2);
  const saved = page.writes[1];
  assert.equal(saved.status, 'closed');
  assert.ok(saved.description.startsWith(original + '<p><strong>已验证</strong>'));
  assert.match(saved.description, /1133056587001000797\/bug_description_attachment">save.db<\/a><\/p>$/);
  assert.doesNotMatch(saved.description, /tapd-file:/);
  assert.equal(closed.bug.description, saved.description);
  assert.equal(closed.edit.fields.find(f => f.key === 'description').value, saved.description);
  assert.equal(page.disposed, false);
});

test('failed refresh after a successful write only allows a read retry', async () => {
  const page = await editor('flow');
  const read = page.api.detail;
  page.api.detail = async () => {
    if (page.writes.length) throw new Error('连接中断');
    return read();
  };
  const save = { type: 'save', mode: 'flow', target: 'in_progress', values: {} };
  const error = await page.send(save);
  assert.equal(error.saved, true);
  assert.match(error.message, /已保存.*连接中断/);
  assert.equal(page.disposed, false);
  page.api.detail = read;
  assert.equal((await page.send(save)).type, 'error');
  const retry = await page.send({ type: 'ready' });
  assert.equal(retry.mode, 'detail');
  assert.equal(retry.bug.status, 'in_progress');
  assert.equal(page.writes.length, 1);
  assert.equal(page.refreshes, 1);
});

test('failed saves leave the edit form retryable, while successful creation still closes it', async () => {
  const page = await editor('edit');
  const save = { type: 'save', mode: 'edit', values: { title: '再次保存' } };
  const write = page.api.save;
  page.api.save = async () => { throw new Error('保存失败'); };
  const error = await page.send(save);
  assert.equal(error.saved, undefined);
  assert.equal(error.message, '保存失败');
  assert.equal(page.refreshes, 0);
  page.api.save = write;
  assert.equal((await page.send(save)).bug.title, '再次保存');
  const create = await editor('create');
  await create.send({ type: 'save', mode: 'create', values: { title: '新建' } });
  assert.equal(create.disposed, true);
  assert.equal(create.refreshes, 1);
});

test('new bug attachment retry keeps the original bug ID and never posts the create operation twice', async () => {
  const page = await editor('create');
  const submit = { type: 'save', mode: 'create',
    values: { title: '新缺陷', description: '前<a href="tapd-file:1">save.db</a>后' },
    files: [{ key: 'tapd-file:1', name: 'save.db', bytes: Uint8Array.of(0, 1, 2).buffer }] };
  let attempts = 0;
  page.api.call = async (path, body) => {
    assert.equal(path, 'files/upload_attachment');
    assert.equal(body.get('entry_id'), '1133056587001000935');
    if (!attempts++) throw new Error('暂时不可用');
    return { Attachment: { id: '1133056587001000797', workspace_id: '33056587', entry_id: '1133056587001000935' } };
  };
  const error = await page.send(submit);
  assert.equal(error.type, 'attachmentError');
  assert.match(error.message, /#1000935 已创建/);
  assert.equal(page.disposed, false);
  await page.send(submit);
  assert.equal(page.writes.length, 1);
  assert.equal(page.writes[0].id, undefined);
  assert.doesNotMatch(page.writes[0].description, /tapd-file:/);
  await page.send({ type: 'retryAttachments' });
  assert.equal(page.writes.length, 2);
  assert.equal(page.writes[1].id, '1133056587001000935');
  assert.match(page.writes[1].description, /^前<a .*href="\/33056587\/attachments\/preview_attachments\/1133056587001000797\/bug_description_attachment">save.db<\/a>后$/);
  assert.equal(page.disposed, true);
});

test('a concurrent content change while uploading an attachment is never overwritten', async () => {
  const page = await editor('edit');
  const current = page.api.detail;
  page.api.call = async () => {
    page.api.detail = async () => ({ ...await current(), title: '他人更新', modified: '1' });
    return { Attachment: { id: '1133056587001000797', workspace_id: '33056587', entry_id: '1133056587001000935' } };
  };
  const error = await page.send({ type: 'save', mode: 'edit',
    values: { description: '<a href="tapd-file:1">a.log</a>' },
    files: [{ key: 'tapd-file:1', name: 'a.log', bytes: Uint8Array.of(1).buffer }] });
  assert.match(error.message, /已被其他人更新/);
  assert.equal(page.writes.length, 0);
  assert.equal(page.disposed, false);
});

test('adds a rich comment with an image and attachment, then returns to refreshed detail', async () => {
  const page = await editor('comment');
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvYAAAAAElFTkSuQmCC', 'base64');
  page.api.call = async (path, body) => {
    if (path === 'files/upload_image') {
      assert.equal(body.get('workspace_id'), '33056587');
      return { image_src: 'https://www.tapd.cn/tfl/comment.png', workspace_id: '33056587' };
    }
    assert.equal(path, 'files/upload_attachment');
    assert.equal(body.get('entry_id'), '1133056587001000935');
    return { Attachment: { id: '1133056587001000998', workspace_id: '33056587', entry_id: '1133056587001000935' } };
  };
  const result = await page.send({ type: 'save', mode: 'comment', values: {
    description: '<p>评论内容<img src="tapd-paste:1"><a href="tapd-file:2">日志.txt</a></p>'
  }, files: [
    { key: 'tapd-paste:1', bytes: image.buffer.slice(image.byteOffset, image.byteOffset + image.byteLength) },
    { key: 'tapd-file:2', name: '日志.txt', bytes: Uint8Array.of(1, 2, 3).buffer }
  ] });
  assert.equal(result.mode, 'detail');
  assert.equal(page.comments.length, 1);
  assert.equal(result.comments[0].canEdit, true);
  assert.doesNotMatch(page.comments[0].description, /tapd-(?:paste|file):/);
  assert.match(page.comments[0].description, /<img src="\/tfl\/comment\.png">/);
  assert.match(page.comments[0].description, /1133056587001000998\/bug_description_attachment/);
});

test('empty comments remain retryable and do not call the comment API', async () => {
  const page = await editor('comment');
  const error = await page.send({ type: 'save', mode: 'comment', values: { description: '  ' } });
  assert.match(error.message, /请填写评论内容/);
  assert.equal(page.comments.length, 0);
  assert.equal(page.disposed, false);
});

const own = { id: '1133056587001000997', author: '我', workspace_id: '33056587',
  entry_id: '1133056587001000935', entry_type: 'bug', description: '<b>原文</b>', modified: '1' };
const editComment = { type: 'save', mode: 'editComment', commentId: own.id, values: { description: '<b>修改</b>' } };

test('only original authors can edit, including workflow remarks, and edits replace the selected comment', async () => {
  const page = await editor('detail', [
    { ...own, id: '1', author: '他人', modifier: '我' },
    { ...own, entry_type: 'bug_remark', modifier: '他人' },
    { ...own, id: '2', author_id: '124' },
    { ...own, id: '3', author: '' },
    { ...own, id: '4', author_id: '123' }
  ]);
  assert.deepEqual(page.loaded.comments.map(c => c.canEdit), [false, true, false, false, true]);
  const result = await page.send(editComment);
  assert.deepEqual(page.updates, [{ project: own.workspace_id, id: own.id, description: '<b>修改</b>' }]);
  assert.equal(result.mode, 'detail');
  assert.equal(result.focusCommentId, own.id);
  assert.equal(result.comments.length, 5);
  assert.equal(result.comments[1].description, '<b>修改</b>');
  assert.equal(result.comments[0].description, own.description);
  assert.equal(page.writes.length, 0);
  assert.equal(page.refreshes, 1);
});

test('forged comment edits cannot upload, update, or fall through to creation', async () => {
  const page = await editor('detail', [{ ...own, author: '他人' }]);
  let uploads = 0;
  page.api.call = async () => { uploads++; };
  for (const commentId of [own.id, '999', undefined]) {
    const result = await page.send({ ...editComment, commentId, author: '我', canEdit: true,
      values: { description: '<a href="tapd-file:1">a.log</a>' },
      files: [{ key: 'tapd-file:1', name: 'a.log', bytes: Uint8Array.of(1).buffer }] });
    assert.match(result.message, /只能编辑/);
  }
  assert.equal(uploads, 0);
  assert.equal(page.updates.length, 0);
  assert.equal(page.comments.length, 1);
});

test('manual nick is insufficient when token identity is unknown or mismatched', async () => {
  const page = await editor('detail', [{ ...own }]);
  for (const user of [{ nick: '他人', name: '我' }, undefined]) {
    page.api.profile = async () => { if (!user) throw new Error('无权限'); return user; };
    const detail = await page.send({ type: 'ready' });
    assert.equal(detail.comments[0].canEdit, false);
    assert.match((await page.send(editComment)).message, /只能编辑/);
  }
  assert.equal(page.updates.length, 0);
});

test('saving rechecks the current account, author, bug, project and revision', async () => {
  for (const change of [{ author: '他人' }, { entry_id: '1' }, { workspace_id: '2' }, { entry_type: 'stories' },
    { description: '外部修改' }, { modified: '2' }, null]) {
    const page = await editor('detail', [{ ...own }]);
    if (change) Object.assign(page.comments[0], change);
    else page.comments.pop();
    assert.equal((await page.send(editComment)).type, 'error');
    assert.equal(page.updates.length, 0);
  }
  const page = await editor('detail', [{ ...own }]);
  page.api.profile = async () => ({ nick: '他人' });
  assert.equal((await page.send(editComment)).type, 'error');
  assert.equal(page.updates.length, 0);
});

test('unchanged or empty edits leave the form retryable, including when an upload races another edit', async () => {
  const page = await editor('detail', [{ ...own }]);
  for (const values of [{}, { description: own.description }, { description: '<p><br></p>' }]) {
    assert.equal((await page.send({ ...editComment, values })).type, 'error');
  }
  page.api.call = async () => {
    page.comments[0].description = '其他窗口修改';
    return { Attachment: { id: '1133056587001000797', workspace_id: own.workspace_id, entry_id: own.entry_id } };
  };
  const result = await page.send({ ...editComment, values: { description: '<a href="tapd-file:1">a.log</a>' },
    files: [{ key: 'tapd-file:1', name: 'a.log', bytes: Uint8Array.of(1).buffer }] });
  assert.match(result.message, /评论已更新/);
  assert.equal(page.updates.length, 0);
  assert.equal(page.refreshes, 0);
});

test('editing a comment retries pending attachment checks and saves the original link once', async () => {
  const page = await editor('detail', [{ ...own, description: '<p>存盘</p><img src="/tfl/example.png">' }]);
  const save = { ...editComment, values: {
    description: '<p>存盘</p><a href="tapd-file:1">save-11.db</a><img src="/tfl/example.png">'
  }, files: [{ key: 'tapd-file:1', name: 'save-11.db', bytes: Uint8Array.of(1, 2, 3).buffer }] };
  const paths = [];
  let filename;
  page.api.call = async (path, body) => {
    paths.push(path);
    if (path === 'files/upload_attachment') {
      filename = body.get('file').name;
      return { Attachment: { id: '1133056587001000797' } };
    }
    assert.equal(body.filename, filename);
    if (paths.length === 2) throw new Error('读取权限不足');
    return [{ Attachment: { id: '1133056587001000797', entry_id: own.entry_id,
      workspace_id: own.workspace_id, type: 'bug', filename } }];
  };
  assert.match((await page.send(save)).message, /已受理.*读取权限不足.*不会重复上传/);
  assert.equal(page.updates.length, 0);
  const result = await page.send(save);
  assert.equal(result.mode, 'detail');
  assert.deepEqual(paths, ['files/upload_attachment', 'attachments', 'attachments']);
  assert.equal(page.updates.length, 1);
  assert.equal(page.updates[0].id, own.id);
  assert.match(result.comments[0].description, /1133056587001000797\/bug_description_attachment">save-11\.db<\/a><img src="\/tfl\/example.png">/);
  assert.ok(!result.comments[0].description.includes(filename));
});
