'use strict';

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

function asImage(bytes) {
  let type;
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') type = 'png';
  else if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') type = 'jpeg';
  else if (/^GIF8[79]a/.test(bytes.toString('latin1', 0, 6))) type = 'gif';
  else if (bytes.toString('latin1', 0, 2) === 'BM') type = 'bmp';
  else if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') type = 'webp';
  if (!type) throw new Error('不支持此图片格式。');
  return 'data:image/' + type + ';base64,' + bytes.toString('base64');
}

async function fetchImage(api, link, signal) {
  // Only the API call uses Authorization. Never send the account token to file servers.
  const timeout = AbortSignal.timeout(20000);
  for (let i = 0; i <= 3; i++) {
    const response = await api.request(link, {
      method: 'GET', redirect: 'manual', credentials: 'omit',
      signal: AbortSignal.any([signal, api.abort.signal, timeout])
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location) break;
      link = fileUrl(new URL(location, link).href);
      continue;
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_SIZE) {
      await response.body?.cancel();
      break;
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
  throw new Error('图片无法预览。');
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

module.exports = { previewImage, openImageUrl };
