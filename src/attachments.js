'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { open, rename, unlink } = require('node:fs/promises');
const { dirname, extname, join } = require('node:path');
const { pipeline } = require('node:stream/promises');
const { attachmentLimit, attachmentRef, escapeAttachmentName, attachmentMarker } = require('../media/attachments');
const { fileUrl, fetchFile } = require('./images');
const fileMarker = /<a href="(tapd-file:\d+)">[^<>]*<\/a>/g;

function attachmentRecord(data) {
  const record = Array.isArray(data) ? data[0] : data;
  return record?.Attachment ?? record;
}

function saveName(name) {
  // The Webview reads names from untrusted rich text. Never accept paths.
  if (typeof name !== 'string' || !name.trim() || /[\\/\x00-\x1f\x7f]/.test(name) ||
      /^\.+$/.test(name.trim()) || /^[a-z]:/i.test(name)) return '附件';
  return name;
}

async function attachmentDownload(api, project, href, signal) {
  const ref = attachmentRef(href, project);
  if (!ref) throw new Error('不是当前项目的缺陷附件。');
  try {
    const data = await api.call('attachments/down', { workspace_id: project, id: ref.id }, 'GET', signal);
    const item = attachmentRecord(data);
    if (item && String(item.id) === ref.id && String(item.workspace_id) === project) {
      return { url: fileUrl(item.download_url), filename: item.filename };
    }
  } catch {
    // The browser may have a TAPD session even when the API token lacks download permission.
    signal.throwIfAborted();
  }
  return { fallback: new URL(ref.href) };
}

// Keep the existing destination intact until the complete response is on disk.
async function saveAttachment(api, url, destination, signal) {
  const temp = join(dirname(destination), '.tapd-' + randomBytes(12).toString('hex') + '.part');
  const handle = await open(temp, 'wx', 0o600);
  try {
    const response = await fetchFile(api, url, AbortSignal.any([signal, AbortSignal.timeout(300000)]));
    if (/^text\/html\b/i.test(response.headers.get('content-type')) &&
        !response.headers.has('content-disposition') && !/\.html?$/i.test(destination)) {
      await response.body.cancel();
      throw new Error('下载地址返回了网页。');
    }
    const output = handle.createWriteStream();
    await pipeline(response.body, output, { signal });
    const length = response.headers.get('content-length');
    if (!output.bytesWritten || (length && !response.headers.has('content-encoding') && Number(length) !== output.bytesWritten)) {
      throw new Error('附件下载不完整。');
    }
    signal.throwIfAborted();
    await rename(temp, destination);
  } catch (error) {
    await handle.close();
    await unlink(temp);
    throw error;
  }
}

function collectAttachments(description, files) {
  if (!description?.includes('tapd-file:')) return [];
  const items = new Map();
  if (description.replace(fileMarker, '').includes('tapd-file:')) throw new Error('附件标记已损坏，请重新粘贴。');
  for (const [marker, key] of description.matchAll(fileMarker)) {
    const file = files?.find(f => f.key === key);
    if (!file || typeof file.name !== 'string' || !file.name.trim() || /[\\/\x00-\x1f\x7f]/.test(file.name) ||
        marker !== attachmentMarker(key, file.name)) throw new Error('附件丢失或标记已修改，请重新粘贴。');
    if (!(file.bytes instanceof ArrayBuffer) || !file.bytes.byteLength || file.bytes.byteLength >= attachmentLimit) {
      throw new Error('附件为空或超过大小限制，单个附件须小于 250 MB。');
    }
    if (items.has(key)) continue;
    const bytes = Buffer.from(file.bytes);
    const hash = createHash('sha256').update(bytes).digest('hex');
    items.set(key, { key, marker, bytes, name: file.name, hash: hash + ':' + file.name });
  }
  return [...items.values()];
}

// A new bug must have an ID before TAPD will accept its files. Use text markers
// that survive rich text sanitization, and only replace those markers on retry.
function draftDescription(description, items) {
  const original = description;
  let index = 0;
  for (const item of items) {
    let placeholder;
    do { placeholder = `【待上传附件 ${++index}】`; } while (original.includes(placeholder));
    description = description.replaceAll(item.marker, placeholder);
    item.marker = placeholder;
  }
  return description;
}

function belongsToBug(file, project, id) {
  return /^[1-9]\d*$/.test(file?.id) && String(file.workspace_id) === project &&
    String(file.entry_id) === id && (!file.type || /^bug(?:_description)?(?:_attachment)?$/.test(file.type));
}

async function findAttachment(api, project, id, filename, signal) {
  const data = await api.call('attachments', {
    workspace_id: project, entry_id: id, filename, limit: '200'
  }, 'GET', signal);
  const matches = (Array.isArray(data) ? data : [data]).map(attachmentRecord)
    .filter(file => belongsToBug(file, project, id) && file.filename === filename);
  if (matches.length === 1) return matches[0].id;
}

// A previous version may have uploaded the original name without linking it.
// Even in the same bug, a matching filename alone cannot identify a save file.
async function findLegacyCopy(api, project, id, item, signal) {
  const fileId = await findAttachment(api, project, id, item.name, signal);
  if (!fileId) return;
  const href = attachmentPath(project, fileId);
  const { url } = await attachmentDownload(api, project, href, signal);
  if (!url) return;
  const response = await fetchFile(api, url, AbortSignal.any([signal, AbortSignal.timeout(120000)]));
  let offset = 0;
  for await (const chunk of response.body) {
    if (!item.bytes.subarray(offset, offset + chunk.length).equals(chunk)) return;
    offset += chunk.length;
  }
  if (offset === item.bytes.length) return fileId;
}

function attachmentPath(project, fileId) {
  return `/${project}/attachments/preview_attachments/${fileId}/bug_description_attachment`;
}

async function uploadAttachments({ api, project, id, items, cache, signal, progress, onStatus }) {
  for (const [index, item] of items.entries()) {
    signal.throwIfAborted();
    const cacheKey = `attachment:${project}:${id}:${item.hash}`;
    let upload = cache.get(cacheKey);
    if (!upload) {
      progress(index + 1, items.length);
      // Only the multipart filename is unique. The durable link keeps the user's filename.
      upload = { filename: 'tapd-' + randomBytes(12).toString('hex') + extname(item.name) };
      const body = new FormData();
      body.append('workspace_id', project);
      body.append('entry_id', id);
      body.append('type', 'bug');
      body.append('file', new Blob([item.bytes], { type: 'application/octet-stream' }), upload.filename);
      try {
        const data = await api.call('files/upload_attachment', body, 'POST', signal);
        const file = attachmentRecord(data);
        if (belongsToBug(file, project, id) && (!file.filename || file.filename === upload.filename)) upload.id = file.id;
      } catch (error) {
        if (/已(?:经)?(?:存在|上传)|重复上传|already exists|duplicate/i.test(error.message)) {
          upload.id = await findLegacyCopy(api, project, id, item, signal).catch(() => undefined);
        }
        if (!upload.id) throw new Error(`附件「${item.name}」上传失败。${error.message}`);
      }
      // A successful POST can omit the attachment ID or its owner fields. Keep
      // the unique name across saves so a retry only repeats the lookup.
      cache.set(cacheKey, upload);
    }
    if (!upload.id) {
      onStatus?.(item.key, '已受理，待确认');
      let reason = '暂未查到当前缺陷下唯一匹配的附件 ID。';
      try {
        upload.id = await findAttachment(api, project, id, upload.filename, signal);
      } catch (error) {
        signal.throwIfAborted();
        reason = '查询附件失败。' + error.message;
      }
      if (!upload.id) throw new Error(`TAPD 已受理附件「${item.name}」，${reason}请在当前页面重试，不会重复上传。`);
    }
    onStatus?.(item.key, '已上传');
    const filename = escapeAttachmentName(item.name);
    item.path = attachmentPath(project, upload.id);
    item.link = `<a data-is-tapd-attachment="true" contenteditable="false" target="_blank" rel="noopener" ` +
      `data-can-preview="false" data-name="${filename}" data-size="${item.bytes.length}" href="${item.path}">${filename}</a>`;
  }
}

function insertAttachments(description, items) {
  if (!items.length) return description;
  const links = new Map();
  for (const { marker, link, path } of items) {
    if (!description?.includes(marker)) {
      if (description?.includes(path)) continue; // An earlier write may have succeeded before a timeout.
      throw new Error('描述中的附件位置已改变，请在 TAPD 中核对附件。');
    }
    links.set(marker, link);
  }
  // A filename inside a new link can itself contain text that looks like a marker.
  const pattern = items[0].marker.startsWith('<') ? fileMarker : /【待上传附件 \d+】/g;
  return description.replace(pattern, marker => links.get(marker) || marker);
}

module.exports = { attachmentDownload, saveAttachment, saveName, collectAttachments, draftDescription, uploadAttachments, insertAttachments };
