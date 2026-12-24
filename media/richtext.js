'use strict';

const bodyTags = new Set(('p div span ul ol li pre code b i strong em br hr blockquote h1 h2 h3 h4 h5 h6 ' +
  'table caption colgroup col tr td th tbody thead tfoot s strike u sub sup del mark a').split(' '));
const ignoredTags = new Set('script style iframe object svg math template noscript'.split(' '));
const textStyles = ['font-weight', 'font-style', 'text-decoration-line', 'text-align', 'color', 'background-color'];

function copyFormat(from, to) {
  if (from.title) to.title = from.title;
  for (const attr of ['colspan', 'rowspan', 'start', 'value']) {
    const value = from.getAttribute(attr);
    if (/^\d+$/.test(value)) to.setAttribute(attr, value);
  }
  for (const property of textStyles) {
    const value = from.style.getPropertyValue(property);
    if (value && !/url\(|var\(/i.test(value)) to.style.setProperty(property, value);
  }
}

// Links other than attachments keep their destination in the source but are
// inert while editing. Never turn arbitrary source attributes into Webview UI.
function textLink(href) {
  return /^(https?:\/\/|mailto:|\/(?!\/)|#)/i.test(href || '') ? href : '';
}

function renderDescription(source, register) {
  const template = document.createElement('template');
  template.innerHTML = source;
  const fragment = document.createDocumentFragment();
  let index = 0;
  function walk(parent, output) {
    for (const node of parent.childNodes) {
      const tag = node.localName;
      if (node.nodeType === Node.TEXT_NODE) {
        output.append(node.textContent);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || ignoredTags.has(tag)) continue;
      const href = node.getAttribute('href');
      const attachment = tag === 'a' && (attachmentRef(href, data.project.id) ||
        (href?.startsWith('tapd-file:') && pasted.has(href)));
      if (tag === 'img' || attachment) {
        if (register) output.append(register(node));
        else output.append(attachment ? attachmentLink(node) : inlineImage(node, ++index));
      } else if (bodyTags.has(tag)) {
        const child = el(tag);
        copyFormat(node, child);
        if (tag === 'a' && textLink(href)) child.dataset.textLink = href;
        walk(node, child);
        output.append(child);
      } else walk(node, output);
    }
  }
  walk(template.content, fragment);
  return fragment;
}

// Serialize from the inert source node, never the preview's blob/data URL,
// download buttons or temporary signed links. Paste markers must match exactly.
function mediaSource(node) {
  const image = node.localName === 'img';
  const key = node.getAttribute(image ? 'src' : 'href');
  if (pasted.has(key) && key.startsWith(image ? 'tapd-paste:' : 'tapd-file:')) return marker(key);
  const clean = node.cloneNode(false);
  for (const name of clean.getAttributeNames()) {
    if (!/^(?:data-[\w-]+|alt|title|width|height|class|src|href|target|rel|type|contenteditable)$/i.test(name) ||
        (/^(?:src|href|data-(?:original|src|mce-src))$/.test(name) &&
         /^(?:javascript|command|file|blob|vbscript):/i.test(clean.getAttribute(name).replace(/\s/g, '')))) {
      clean.removeAttribute(name);
    }
  }
  if (image) {
    for (const property of ['width', 'height', 'max-width']) {
      const size = node.style.getPropertyValue(property);
      if (/^(?:auto|[\d.]+(?:px|%))$/.test(size)) clean.style.setProperty(property, size);
    }
  }
  if (!image) clean.textContent = node.textContent;
  return clean.outerHTML;
}

function serializeDescription(root, media) {
  const template = document.createElement('template');
  const doc = template.content.ownerDocument;
  function walk(parent, output) {
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        output.append(node.textContent);
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.hasAttribute('data-media')) {
          if (!media.has(node.dataset.media)) continue;
          // Keep original attribute escaping and the exact upload marker.
          output.append(doc.createComment('tapd-media:' + node.dataset.media));
        } else if (bodyTags.has(node.localName)) {
          const child = doc.createElement(node.localName);
          copyFormat(node, child);
          const href = textLink(node.dataset.textLink);
          if (node.localName === 'a' && href) child.setAttribute('href', href);
          walk(node, child);
          output.append(child);
        }
      }
    }
  }
  walk(root, template.content);
  return template.innerHTML.replace(/<!--tapd-media:(\d+)-->/g, (_, key) => media.get(key).html);
}

function pasteDescription(event, insert) {
  const clipboard = event.clipboardData;
  if (!clipboard || clipboard.files.length) return; // The wrapper handles files.
  const html = clipboard.getData('text/html');
  // VS Code can dispatch paste via execCommand('paste'). A nested insertText
  // then fails. Leave plain text to Chromium, including selection and undo.
  if (!html) return;
  event.preventDefault();
  if (insert(html)) return;

  // Some sources advertise HTML but only supply metadata or stripped tags.
  // Their plain-text alternative must stay literal even if it looks like HTML.
  const text = clipboard.getData('text/plain');
  if (text) insert(text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replace(/\r\n?|\n/g, '<br>'));
}

function richEditor(control, wrapper, choose) {
  const media = new Map();
  const root = el('div', 'description richText');
  root.id = 'visual-description';
  root.contentEditable = 'true';
  root.setAttribute('role', 'textbox');
  root.setAttribute('aria-multiline', 'true');
  root.setAttribute('aria-label', control.getAttribute('aria-label'));
  root.dataset.placeholder = control.placeholder.replace('支持 HTML', '可粘贴截图和文件');
  const toolbar = el('div', 'row richTools');
  toolbar.setAttribute('role', 'group');
  toolbar.setAttribute('aria-label', '文本格式');
  const box = el('div', 'richBox', toolbar, root);
  const label = wrapper.querySelector('label');
  const required = control.required;
  root.setAttribute('aria-required', String(required));
  let sequence = 0, original, baseline, lastRange;

  function register(node) {
    const key = String(++sequence);
    const widget = el('span', 'richMedia', '\uFFFC');
    widget.contentEditable = 'false';
    widget.dataset.media = key;
    media.set(key, { node, html: mediaSource(node) });
    return widget;
  }

  function hydrate() {
    let index = 0;
    for (const widget of root.querySelectorAll('[data-media]')) {
      const item = media.get(widget.dataset.media);
      if (!item) continue;
      const image = item.node.localName === 'img';
      if (image) index++;
      if (widget.firstElementChild) continue;
      const preview = image ? inlineImage(item.node, index) : attachmentLink(item.node);
      const remove = tool('remove', image ? '移除图片' : '移除附件', () => {
        const range = document.createRange();
        range.selectNode(widget);
        restore(range);
        document.execCommand('delete');
      });
      remove.onmousedown = e => e.preventDefault();
      widget.classList.toggle('richImage', image);
      widget.replaceChildren(preview, remove);
    }
  }

  function render() {
    resetImages();
    media.clear();
    lastRange = undefined;
    original = control.value;
    root.replaceChildren(renderDescription(original, register));
    hydrate();
    baseline = serializeDescription(root, media);
  }

  function sync() {
    hydrate();
    const html = serializeDescription(root, media);
    const empty = !root.textContent.trim() && !root.querySelector('[data-media], hr, table');
    control.value = html === baseline ? original : empty ? '' : html;
    control.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function remember() {
    const selection = window.getSelection();
    if (selection.rangeCount && root.contains(selection.getRangeAt(0).commonAncestorContainer)) {
      lastRange = selection.getRangeAt(0).cloneRange();
    }
  }

  function restore(range = lastRange) {
    root.focus();
    if (!range || !root.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(root);
      range.collapse(false);
    }
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function insert(source) {
    const safe = el('div');
    safe.append(renderDescription(source, register));
    if (!safe.textContent.trim() && !safe.querySelector('[data-media], hr, table')) return false;
    remember();
    restore();
    // Only sanitized formatting and empty media placeholders enter the live document.
    if (!document.execCommand('insertHTML', false, safe.innerHTML)) {
      const range = window.getSelection().getRangeAt(0);
      range.deleteContents();
      const last = safe.lastChild;
      const fragment = document.createDocumentFragment();
      fragment.append(...safe.childNodes);
      range.insertNode(fragment);
      range.setStartAfter(last);
      range.collapse(true);
      restore(range);
      sync();
    }
    remember();
    return true;
  }

  const tools = [
    ['bold', '加粗'], ['italic', '斜体'], ['underline', '下划线'], ['strikeThrough', '删除线'],
    ['insertUnorderedList', '项目符号'], ['insertOrderedList', '编号列表'], ['removeFormat', '清除格式']
  ];
  function updateTools() {
    remember();
    for (const btn of toolbar.querySelectorAll('[data-format]')) {
      btn.setAttribute('aria-pressed', document.queryCommandState(btn.dataset.format));
    }
  }
  for (const [command, title] of tools) {
    const btn = tool(command, title, () => {
      restore();
      document.execCommand(command);
      updateTools();
    });
    if (command !== 'removeFormat') btn.dataset.format = command;
    toolbar.append(btn);
  }
  toolbar.append(el('span', 'grow'), choose);
  toolbar.onmousedown = event => { remember(); event.preventDefault(); };
  root.oninput = () => { sync(); updateTools(); };
  root.onmouseup = root.onkeyup = root.onfocus = updateTools;
  root.onblur = remember;
  root.ondrop = e => e.preventDefault();
  root.ondragstart = e => e.preventDefault();
  // Copy source tags instead of the preview controls and their temporary URLs.
  root.oncopy = root.oncut = event => {
    const selection = window.getSelection();
    if (!event.clipboardData || selection.isCollapsed || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return;
    const fragment = range.cloneContents();
    const widgets = fragment.querySelectorAll('[data-media]');
    if (!widgets.length) return;
    event.preventDefault();
    event.clipboardData.setData('text/html', serializeDescription(fragment, media));
    for (const widget of widgets) {
      const node = media.get(widget.dataset.media)?.node;
      widget.replaceWith(node?.getAttribute('alt') || node?.textContent || '[图片]');
    }
    event.clipboardData.setData('text/plain', fragment.textContent);
    if (event.type === 'cut') document.execCommand('delete');
  };
  root.onpaste = event => pasteDescription(event, insert);

  const toggle = button('HTML 源码', () => {
    const visual = !control.hidden;
    control.hidden = visual;
    control.required = !visual && required;
    box.hidden = !visual;
    toggle.textContent = visual ? 'HTML 源码' : '可视化编辑';
    if (visual) {
      render();
      root.focus();
    } else {
      resetImages();
      root.replaceChildren();
      control.focus();
    }
  }, 'link tiny');
  control.hidden = true;
  control.required = false;
  label.append(toggle);
  wrapper.append(box);
  render();
  return { insert };
}

if (typeof module !== 'undefined') module.exports = { pasteDescription };
