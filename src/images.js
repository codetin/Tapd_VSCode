'use strict';

const { createHash } = require('node:crypto');

const MAX_SIZE = 12 * 1024 * 1024;
const TAPD = 'https://www.tapd.cn/';
const isTapd = host => host === 'tapd.cn' || host.endsWith('.tapd.cn');

function imageUrl(src) {
  if (typeof src !== 'string' || !src.trim() || src.length > 8192) return;
  let url;
  try { url = new URL(src, TAPD); } catch { return; }
  if (url.protocol === 'http:' && isTapd(url.hostname)) url.protocol = 'https:';
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
  return url;
}

function fileUrl(value) {
  const url = imageUrl(value);
  if (url && (isTapd(url.hostname) || /\.cos\.[a-z0-9-]+\.myqcloud\.com$/.test(url.hostname))) return url;
  throw new Error('无法确认图片下载地址。');
}

async function downloadLink(api, project, url, signal) {
  const data = await api.call('files/get_image', {
    workspace_id: project, image_path: url.pathname
  }, 'GET', signal);
  const item = data?.Attachment;
  if (!item || (item.workspace_id != null && String(item.workspace_id) !== project)) {
    throw new Error('图片不属于当前项目。');
  }
  return fileUrl(item.download_url);
}

async function openImageUrl(api, project, source, signal) {
  const url = imageUrl(source);
  if (!url) throw new Error('图片地址无效，请在 TAPD 中查看。');
  if (!isTapd(url.hostname)) return url;
  // Request a fresh link even if a preview has been open for more than five minutes.
  try { return await downloadLink(api, project, url, signal); }
  catch { return url; } // Let the user's browser handle the original authenticated URL.
}

function imageType(bytes) {
  let type;
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') type = 'png';
  else if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') type = 'jpeg';
  else if (/^GIF8[79]a/.test(bytes.toString('latin1', 0, 6))) type = 'gif';
  else if (bytes.toString('latin1', 0, 2) === 'BM') type = 'bmp';
  else if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') type = 'webp';
  if (!type) throw new Error('不支持此图片格式。');
  return type;
}

function asImage(bytes) {
  const type = imageType(bytes);
  return 'data:image/' + type + ';base64,' + bytes.toString('base64');
}

function uploadedPath(result, project) {
  // Store a durable TAPD path only. Never insert server-provided HTML or a download ticket.
  const src = result?.image_src || result?.html_code?.match(/<img\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/i)?.[1];
  const url = imageUrl(src);
  if (!url || !isTapd(url.hostname) || !url.pathname.startsWith('/tfl/') ||
      (result.workspace_id != null && String(result.workspace_id) !== project)) {
    throw new Error('TAPD 未返回当前项目的有效图片路径。');
  }
  return url.pathname;
}

async function uploadPastedImages({ api, project, description, files, cache, signal, progress }) {
  const references = /<img src="(tapd-paste:\d+)">/g;
  const keys = [...new Set([...description.matchAll(references)].map(match => match[1]))];
  if (!keys.length || description.replace(references, '').includes('tapd-paste:')) {
    throw new Error('粘贴的图片标记已被修改，请删除该标记后重新粘贴。');
  }
  const inputs = keys.map(key => {
    const file = files?.find(entry => entry.key === key);
    if (!(file?.bytes instanceof ArrayBuffer) || !file.bytes.byteLength || file.bytes.byteLength > MAX_SIZE) {
      throw new Error('图片丢失或超过 12 MB，请重新粘贴。');
    }
    const bytes = Buffer.from(file.bytes);
    const type = imageType(bytes);
    if (type === 'webp') throw new Error('请将 WebP 图片转换为 PNG 或 JPEG。');
    return { key, bytes, type, hash: createHash('sha256').update(bytes).digest('hex') };
  });
  const paths = new Map();
  for (const [index, { key, bytes, type, hash }] of inputs.entries()) {
    signal.throwIfAborted();
    if (!cache.has(hash)) {
      progress(index + 1, inputs.length);
      const body = new FormData();
      body.append('workspace_id', project);
      body.append('image', new Blob([bytes], { type: 'image/' + type }), 'paste-' + hash.slice(0, 12) + '.' + type);
      try {
        const result = await api.call('files/upload_image', body, 'POST', signal);
        cache.set(hash, uploadedPath(result, project));
      } catch (error) {
        throw new Error(`第 ${index + 1} 张图片上传失败，缺陷未提交。${error.message}`);
      }
    }
    paths.set(key, cache.get(hash));
  }
  return description.replace(references, (_, key) => `<img src="${paths.get(key)}">`);
}

async function fetchFile(api, link, signal) {
  // Only the API call uses Authorization. Never send the account token to file servers.
  link = fileUrl(link.href);
  for (let i = 0; i <= 3; i++) {
    const response = await api.request(link, {
      method: 'GET', redirect: 'manual', credentials: 'omit',
      signal: AbortSignal.any([signal, api.abort.signal])
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location) break;
      link = fileUrl(new URL(location, link).href);
      continue;
    }
    if (response.status === 200 && response.body) return response;
    await response.body?.cancel();
    break;
  }
  throw new Error('文件下载失败。');
}

async function fetchImage(api, link, signal) {
  const response = await fetchFile(api, link, AbortSignal.any([signal, AbortSignal.timeout(20000)]));
  if (Number(response.headers.get('content-length')) > MAX_SIZE) {
    await response.body.cancel();
    throw new Error('图片超过 12 MB。');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_SIZE) throw new Error('图片超过 12 MB。');
    chunks.push(chunk);
  }
  return asImage(Buffer.concat(chunks, size));
}

async function previewImage(api, project, source, signal) {
  const url = imageUrl(source);
  if (!url) return { message: '不支持此图片地址' };
  // Never contact third-party image hosts in response to rendering untrusted HTML.
  if (!isTapd(url.hostname)) return { host: url.hostname, external: true, message: '外部图片' };
  try {
    const link = await downloadLink(api, project, url, signal);
    return { image: await fetchImage(api, link, signal), host: url.hostname };
  } catch {
    return { host: url.hostname, message: '无法预览，可尝试在浏览器中打开' };
  }
}

module.exports = { previewImage, openImageUrl, uploadPastedImages, fileUrl, fetchFile };
