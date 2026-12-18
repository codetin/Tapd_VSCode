'use strict';

// Shared by the webview and the extension host. Never open arbitrary HTML links.
const attachmentLimit = 250 * 1024 * 1024;

function attachmentRef(href, project) {
  if (typeof href !== 'string' || href.length > 8192) return;
  let url;
  try { url = new URL(href, 'https://www.tapd.cn/'); } catch { return; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
      !['www.tapd.cn', 'tapd.cn'].includes(url.hostname)) return;
  const match = /^\/(\d+)\/attachments\/preview_attachments\/(\d+)\/bug_(?:description_)?attachment\/?$/.exec(url.pathname);
  if (!match || match[1] !== project) return;
  return { id: match[2], href: 'https://www.tapd.cn' + url.pathname };
}

function escapeAttachmentName(name) {
  return name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function attachmentMarker(key, name) {
  return `<a href="${key}">${escapeAttachmentName(name)}</a>`;
}

if (typeof module !== 'undefined') {
  module.exports = { attachmentLimit, attachmentRef, escapeAttachmentName, attachmentMarker };
}
