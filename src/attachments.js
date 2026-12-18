'use strict';

const { createHash } = require('node:crypto');
const { attachmentLimit, attachmentRef, escapeAttachmentName, attachmentMarker } = require('../media/attachments');
const { fileUrl } = require('./images');
const fileMarker = /<a href="(tapd-file:\d+)">[^<>]*<\/a>/g;

async function attachmentDownload(api, project, href, signal) {
  const ref = attachmentRef(href, project);
  if (!ref) throw new Error('不是当前项目的缺陷附件。');
  try {
    const data = await api.call('attachments/down', { workspace_id: project, id: ref.id }, 'GET', signal);
    const item = data?.Attachment;
    if (item && String(item.id) === ref.id && String(item.workspace_id) === project) {
      return fileUrl(item.download_url);
    }
  } catch {
    // The browser may have a TAPD session even when the API token lacks download permission.
    signal.throwIfAborted();
  }
  return new URL(ref.href);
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
    items.set(key, { marker, bytes, name: file.name, hash: hash + ':' + file.name });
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

async function uploadAttachments({ api, project, id, items, cache, signal, progress }) {
  for (const [index, item] of items.entries()) {
    signal.throwIfAborted();
    const cacheKey = `attachment:${id}:${item.hash}`;
    if (!cache.has(cacheKey)) {
      progress(index + 1, items.length);
      const body = new FormData();
      body.append('workspace_id', project);
      body.append('entry_id', id);
      body.append('type', 'bug');
      body.append('file', new Blob([item.bytes], { type: 'application/octet-stream' }), item.name);
      try {
        const data = await api.call('files/upload_attachment', body, 'POST', signal);
        const file = data?.Attachment;
        if (!/^\d+$/.test(file?.id) || String(file.workspace_id) !== project || String(file.entry_id) !== id) {
          throw new Error('TAPD 未返回当前缺陷的有效附件 ID。');
        }
        cache.set(cacheKey, file.id);
      } catch (error) {
        throw new Error(`附件「${item.name}」上传失败。${error.message}`);
      }
    }
    const filename = escapeAttachmentName(item.name);
    item.path = `/${project}/attachments/preview_attachments/${cache.get(cacheKey)}/bug_description_attachment`;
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

module.exports = { attachmentDownload, collectAttachments, draftDescription, uploadAttachments, insertAttachments };
