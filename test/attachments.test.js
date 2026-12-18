'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Tapd } = require('../src/tapd');
const { attachmentMarker, attachmentRef, attachmentLimit } = require('../media/attachments');
const { attachmentDownload, collectAttachments, draftDescription, uploadAttachments, insertAttachments } = require('../src/attachments');

const project = '46707728';
const id = '1146707728001000935';
const attachmentId = '1146707728001000797';
const path = `/${project}/attachments/preview_attachments/${attachmentId}/bug_description_attachment`;
const ok = data => Response.json({ status: 1, data });
const file = (index, name) => ({ key: 'tapd-file:' + index, bytes: Uint8Array.of(0, 1, 255, 0).buffer, name });
const tag = f => attachmentMarker(f.key, f.name);
const db = file(1, 'save.db');
const signal = new AbortController().signal;
const upload = (items, request, cache = new Map()) => uploadAttachments({
  api: new Tapd('private-token', request), project, id, signal, items, cache, progress() {}
});
const result = { workspace_id: project, entry_id: id, id: attachmentId };

test('download requests a fresh link for the exact project and full attachment ID on each click', async () => {
  const calls = [];
  const api = new Tapd('private-token', (url, opts) => {
    calls.push([url.pathname, url.searchParams.get('workspace_id'), url.searchParams.get('id'), opts.method]);
    return ok({ Attachment: { ...result, download_url: 'https://file.tapd.cn/attachments/tmp_download/a?time=' + calls.length } });
  });
  for (const [index, href] of [path, 'https://www.tapd.cn' + path].entries()) {
    const url = await attachmentDownload(api, project, href, signal);
    assert.equal(url.href, 'https://file.tapd.cn/attachments/tmp_download/a?time=' + (index + 1));
    assert.deepEqual(calls[index], ['/attachments/down', project, attachmentId, 'GET']);
  }
});

test('rejects unsafe and foreign links and falls back only to the original TAPD page', async () => {
  for (const src of ['command:open', 'javascript:alert(1)', 'file:///etc/hosts', '//other.example' + path,
    'https://tapd.cn.example.org' + path, 'https://user@tapd.cn' + path, path.replace(project, '42'), path + '/other']) {
    assert.equal(attachmentRef(src, project), undefined);
  }
  for (const response of [Response.json({ status: 0 }), ok({ Attachment: { ...result, download_url: 'https://other.example/a' } }),
    ok({ Attachment: { ...result, id: '42', download_url: 'https://file.tapd.cn/wrong' } })]) {
    const api = new Tapd('token', () => response);
    const url = await attachmentDownload(api, project, path + '?ticket=ignore', signal);
    assert.equal(url.href, 'https://www.tapd.cn' + path);
  }
});

test('multipart uses the full bug ID, preserves binary data and writes a durable escaped link in place', async () => {
  const f = file(1, 'a&"<易>$1.db');
  const before = '<p>前文</p><img src="/tfl/original.png">';
  const after = '<p>后文</p>';
  const description = before + tag(f) + after;
  const items = collectAttachments(description, [f]);
  let sent;
  await upload(items, async (url, { method, headers, body }) => {
    sent = { url: url.href, method, headers, body };
    return ok({ Attachment: { ...result, download_url: 'https://file.tapd.cn/temp?secret=ticket' } });
  });
  assert.equal(sent.url, 'https://api.tapd.cn/files/upload_attachment');
  assert.equal(sent.method, 'POST');
  assert.equal(sent.headers['Content-Type'], undefined);
  assert.equal(sent.body.get('workspace_id'), project);
  assert.equal(sent.body.get('entry_id'), id);
  assert.equal(sent.body.get('type'), 'bug');
  assert.equal(sent.body.get('file').name, f.name);
  assert.deepEqual(await sent.body.get('file').arrayBuffer(), f.bytes);
  const html = insertAttachments(description, items);
  assert.ok(html.startsWith(before + '<a data-is-tapd-attachment="true"'));
  assert.ok(html.endsWith('href="' + path + '">a&amp;&quot;&lt;易&gt;$1.db</a>' + after));
  assert.doesNotMatch(html, /tapd-file:|secret=ticket/);
});

test('multiple files preserve distinct filenames and reuse successful uploads when retried', async () => {
  const second = file(2, 'debug.log');
  const source = tag(db) + ' A ' + tag(second) + tag(db);
  const items = collectAttachments(source, [second, db, file(3, 'removed')]);
  const cache = new Map(), calls = [];
  const request = (url, { body }) => {
    calls.push(body.get('file').name);
    if (calls.length === 2) return Response.json({ status: 0, info: '拒绝' });
    return ok({ Attachment: { ...result, id: String(calls.length) } });
  };
  await assert.rejects(upload(items, request, cache), /debug.log/);
  await upload(items, request, cache);
  assert.deepEqual(calls, ['save.db', 'debug.log', 'debug.log']);
  const html = insertAttachments(source, items);
  assert.equal(html, items[0].link + ' A ' + items[1].link + items[0].link);
});

test('new bug markers preserve remote description edits and cannot replace content in filenames', async () => {
  const f = file(1, '【待上传附件 2】.db'), g = file(2, 'trace.log');
  const source = '前' + tag(f) + '中' + tag(g) + '后';
  const items = collectAttachments(source, [f, g]);
  const draft = draftDescription(source, items);
  assert.doesNotMatch(draft, /tapd-file:/);
  await upload(items, () => ok({ Attachment: result }));
  const html = insertAttachments(draft + '补充', items);
  assert.equal(html, '前' + items[0].link + '中' + items[1].link + '后补充');
  assert.equal(insertAttachments(html, items), html);
  assert.throws(() => insertAttachments('已被其他人改写', items), /位置/);
});

test('missing, corrupt or unsafe file data and mismatched upload responses are rejected', async () => {
  assert.deepEqual(collectAttachments('纯文本', [db]), []);
  for (const f of [file(1, '../save.db'), file(1, 'foo\nbar'), { ...db, bytes: new ArrayBuffer(0) },
    { ...db, bytes: new ArrayBuffer(attachmentLimit) }]) {
    assert.throws(() => collectAttachments(tag(f), [f]));
  }
  assert.throws(() => collectAttachments(tag(db), []));
  assert.throws(() => collectAttachments(tag(db).replace('save.db', 'new.db'), [db]));
  assert.throws(() => collectAttachments('tapd-file:1', [db]));
  const items = collectAttachments(tag(db), [db]);
  for (const response of [{}, { ...result, id: '3/"' }, { ...result, workspace_id: '0' }, { ...result, entry_id: '0' }]) {
    await assert.rejects(upload(items, () => ok({ Attachment: response })), /附件 ID/);
  }
});
