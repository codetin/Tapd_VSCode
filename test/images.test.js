'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Tapd } = require('../src/tapd');
const { previewImage, openImageUrl, uploadPastedImages } = require('../src/images');

const project = '10104801';
const path = '/tfl/captures/2023-07/tapd_10104801_base64_1689686020_146.png';
const cdn = 'https://file.tapd.cn/attachments/tmp_download/preview';
const signal = new AbortController().signal;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+KDvYAAAAAElFTkSuQmCC', 'base64');
const ticket = (download_url, workspace_id = project) => Response.json({
  status: 1, data: { Attachment: { workspace_id, download_url } }
});

test('TAPD image preview authenticates only the project API and sends raster data to the editor', async () => {
  const calls = [];
  const api = new Tapd('test-token', async (url, options) => {
    calls.push(url);
    if (url.hostname === 'api.tapd.cn') {
      assert.equal(url.pathname, '/files/get_image');
      assert.equal(options.headers.Authorization, 'Bearer test-token');
      assert.equal(url.searchParams.get('workspace_id'), project);
      assert.equal(url.searchParams.get('image_path'), path);
      return ticket(cdn + '?salt=private');
    }
    assert.equal(url.href, cdn + '?salt=private');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers?.Authorization, undefined);
    assert.equal(options.redirect, 'manual');
    return new Response(png);
  });
  const result = await previewImage(api, project, 'https://www.tapd.cn' + path + '?v=1', signal);
  assert.equal(result.image, 'data:image/png;base64,' + png.toString('base64'));
  assert.equal(calls.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /test-token|private/);
});

test('opening an image refreshes its temporary URL every time', async () => {
  let count = 0;
  const api = new Tapd('test', () => ticket(cdn + '?time=' + ++count));
  assert.equal((await openImageUrl(api, project, path, signal)).href, cdn + '?time=1');
  assert.equal((await openImageUrl(api, project, path, signal)).href, cdn + '?time=2');
});

test('unavailable API permission keeps a usable browser fallback without revealing response text', async () => {
  const api = new Tapd('test', () => Response.json({ status: 0, info: 'sensitive' }));
  const result = await previewImage(api, project, path, signal);
  assert.equal(result.host, 'www.tapd.cn');
  assert.ok(!result.image);
  assert.doesNotMatch(result.message, /sensitive/);
  assert.equal((await openImageUrl(api, project, path, signal)).href, 'https://www.tapd.cn' + path);
});

test('external images are only opened explicitly, unsafe schemes and credentials are rejected', async () => {
  let calls = 0;
  const api = new Tapd('test', () => { calls++; });
  const external = 'https://www.tapd.cn.example.org/pixel.png';
  assert.equal((await previewImage(api, project, external, signal)).host, 'www.tapd.cn.example.org');
  assert.equal((await openImageUrl(api, project, external, signal)).href, external);
  for (const src of ['javascript:alert(1)', 'file:///tmp/x.png', 'command:abc', 'https://user@tapd.cn/', 'data:text/html,test', '']) {
    await assert.rejects(openImageUrl(api, project, src, signal));
    assert.ok(!(await previewImage(api, project, src, signal)).host);
  }
  assert.equal(calls, 0);
});

test('refuses cross-project images, untrusted tickets and external redirects', async () => {
  for (const [url, workspace, expected] of [['https://other.example/foo', project, 1], [cdn, '22', 1], [cdn, project, 2]]) {
    let calls = 0;
    const api = new Tapd('test', () => (++calls === 1 ? ticket(url, workspace) : Response.redirect('https://other.example/a.png')));
    assert.ok(!(await previewImage(api, project, path, signal)).image);
    assert.equal(calls, expected);
  }
});

test('rejects HTML, SVG, oversized and failed downloads before sending image content', async () => {
  for (const res of [new Response('<html>login</html>'), new Response('<svg></svg>'),
    new Response(png, { headers: { 'Content-Length': '18000000' } }), new Response(null, { status: 403 })]) {
    const api = new Tapd('test', url => url.hostname === 'api.tapd.cn' ? ticket(cdn) : res);
    const result = await previewImage(api, project, path, signal);
    assert.equal(result.image, undefined);
    assert.equal(result.host, 'www.tapd.cn');
  }
});

const tag = key => `<img src="tapd-paste:${key}">`;
const file = (id, content = png) => ({ key: 'tapd-paste:' + id, bytes: Uint8Array.from(content).buffer });
const ok = data => Response.json({ status: 1, data });
const pasted = (request, options = {}) => uploadPastedImages({
  api: new Tapd('test-token', request), project, description: tag(1),
  files: [file(1)], cache: new Map(), progress() {}, signal, ...options
});

test('uploads binary multipart to the selected TAPD project and preserves all surrounding HTML', async () => {
  const head = '<p>复现 &amp; 结果</p><img src="/tfl/captures/existing.png">';
  const tail = '<p>描述的后半段</p>';
  let uploaded;
  const result = await pasted(async (url, options) => {
    const { body, headers } = options;
    uploaded = { url: url.href, method: options.method, auth: headers.Authorization,
      type: headers['Content-Type'], project: body.get('workspace_id'), file: body.get('image') };
    return ok({ image_src: path, html_code: '<img src="malformed" onerror="bad()">' });
  }, { description: head + tag(1) + tail });
  assert.equal(uploaded.url, 'https://api.tapd.cn/files/upload_image');
  assert.equal(uploaded.method, 'POST');
  assert.equal(uploaded.auth, 'Bearer test-token');
  assert.equal(uploaded.type, undefined); // fetch adds the multipart boundary
  assert.equal(uploaded.project, project);
  assert.equal(uploaded.file.type, 'image/png');
  assert.deepEqual(Buffer.from(await uploaded.file.arrayBuffer()), png);
  assert.equal(result, head + '<img src="' + path + '">' + tail);
});

test('uploads in document order, skips deleted files and reuses the first successful path on retry', async () => {
  const second = Buffer.concat([png, Buffer.from('second')]);
  const options = { files: [file(1), file(2, second), file(3)], cache: new Map(),
    description: tag(2) + ' 文字 ' + tag(1) + tag(2) };
  const sizes = [];
  const request = (url, { body }) => {
    sizes.push(body.get('image').size);
    if (sizes.length === 2) return Response.json({ status: 0, info: '上传被拒绝' });
    return ok({ html_code: `<img src="https://file.tapd.cn/tfl/image${sizes.length}.png" alt="a"/>` });
  };
  await assert.rejects(pasted(request, options), /第 2 张图片上传失败/);
  const result = await pasted(request, options);
  assert.deepEqual(sizes, [second.length, png.length, png.length]);
  assert.equal(result, '<img src="/tfl/image1.png"> 文字 <img src="/tfl/image3.png"><img src="/tfl/image1.png">');
});

test('rejects missing or tampered markers, unsupported files and oversized images before upload', async () => {
  let calls = 0;
  const request = () => { calls++; return ok({ image_src: path }); };
  for (const options of [{ files: [] }, { description: '<img src="tapd-paste:">' },
    { files: [file(1, Buffer.from('<script>'))] },
    { files: [{ key: 'tapd-paste:1', bytes: new ArrayBuffer(12 * 1024 * 1024 + 1) }] },
    { description: tag(1) + tag(2), files: [file(1)] }]) {
    await assert.rejects(pasted(request, options));
  }
  assert.equal(calls, 0);
});

test('a missing path, foreign workspace, signed ticket or third-party upload URL cannot enter the description', async () => {
  for (const reply of [{}, { workspace_id: 42, image_src: path }, { image_src: cdn + '?salt=private' },
    { image_src: 'https://example.com/tfl/image.png' }, { html_code: '<img src="javascript:alert(1)">' }]) {
    await assert.rejects(pasted(() => ok(reply)), /图片上传失败/);
  }
});

test('closing the panel aborts any remaining image uploads', async () => {
  let calls = 0;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(pasted(() => calls++, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls, 0);
});
