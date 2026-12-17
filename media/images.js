'use strict';

const pendingImages = new Map();
const imageQueue = [];
let imageId = 0;
const starters = new WeakMap();
const imageObserver = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting || !target.isConnected) continue;
    imageObserver.unobserve(target);
    starters.get(target)?.();
    starters.delete(target);
  }
}, { rootMargin: '250px' });

function resetImages() {
  imageObserver.disconnect();
  imageQueue.length = 0;
}

function pumpImages() {
  while (pendingImages.size < 3 && imageQueue.length) {
    const item = imageQueue.shift();
    if (!item.root.isConnected) continue;
    const key = ++imageId;
    pendingImages.set(key, item);
    post('image', { key, src: item.src });
  }
}

function zoomImage(image, open) {
  const dialog = el('dialog', 'viewer');
  dialog.setAttribute('aria-label', '图片预览');
  const picture = image.cloneNode();
  const toggle = button('原始尺寸', () => {
    toggle.textContent = dialog.classList.toggle('actual') ? '适应窗口' : '原始尺寸';
  }, 'secondary');
  picture.onclick = () => toggle.click();
  const close = button('关闭', () => dialog.close(), 'primary');
  const tools = el('div', 'viewerTools row', el('span', 'grow cut', image.alt), toggle,
    open ? button('打开原图', open, 'secondary', 'open') : null, close);
  dialog.append(tools, el('div', 'canvas', picture));
  dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function inlineImage(node, index) {
  const src = ['data-src', 'data-original', 'src', 'data-mce-src'].map(k => node.getAttribute(k)?.trim()).find(Boolean);
  const name = node.getAttribute('alt')?.trim() || '图片 ' + index;
  const label = el('span', 'cut grow', name);
  const bar = el('span', 'row imageBar', label);
  const root = el('span', 'inlineImage', bar);
  const open = () => post('openImage', { src });

  function show({ image, host, message, external }) {
    if (!root.isConnected) return;
    bar.replaceChildren(label);
    if (host) {
      const link = button('打开原图', open, 'link tiny', 'open');
      link.title = '在浏览器中打开 · ' + host;
      bar.append(link);
    }
    if (!image) {
      label.textContent = external ? message + ' · ' + host : message;
      label.title = label.textContent;
      if (host && !external) {
        bar.append(button('重试', start, 'link tiny', 'refresh'));
      }
      if (data.bug && !external) bar.append(button('查看缺陷', () => post('open'), 'link tiny'));
      return;
    }
    const img = el('img');
    img.alt = name;
    img.decoding = 'async';
    const thumb = button('', () => zoomImage(img, host ? open : null), 'thumb');
    thumb.title = '点击放大';
    thumb.append(img);
    img.onload = () => {
      root.prepend(thumb);
      label.textContent = name + ' · ' + img.naturalWidth + ' × ' + img.naturalHeight;
    };
    img.onerror = () => show({ message: '图片格式无法显示', host });
    img.src = image;
  }

  function start() {
    label.textContent = '正在加载 ' + name + '…';
    bar.replaceChildren(label);
    if (pasted.has(src)) {
      show({ image: pasted.get(src).url });
    } else if (/^data:image\/(?:png|jpe?g|gif|bmp|webp);base64,/i.test(src) && src.length <= 16 * 1024 * 1024) {
      show({ image: src });
    } else if (src && src.length <= 8192) {
      imageQueue.push({ src, show, root });
      pumpImages();
    } else {
      show({ message: '图片地址为空或超出预览大小' });
    }
  }

  label.textContent = '正在加载 ' + name + '…';
  starters.set(root, start);
  imageObserver.observe(root);
  return root;
}

window.addEventListener('message', ({ data: result }) => {
  if (result.type !== 'image') return;
  const item = pendingImages.get(result.key);
  if (!item) return;
  pendingImages.delete(result.key);
  item.show(result);
  pumpImages();
});

// Local files stay in this editor until the user submits. A short marker keeps
// the textarea editable without embedding base64 or temporary download URLs.
const pasted = new Map();
let pasteSequence = 0;
const marker = key => `<img src="${key}">`;

function clearPastedImages() {
  for (const entry of pasted.values()) URL.revokeObjectURL(entry.url);
  pasted.clear();
}

async function pastedFiles(text = '') {
  const files = [];
  for (const [key, item] of pasted) {
    if (text.includes(marker(key))) files.push({ key, bytes: await item.file.arrayBuffer() });
  }
  return files;
}

function enableImagePaste(control, wrapper) {
  const tray = el('div', 'pasteTray');
  const caption = el('small', 'muted pasteCaption');
  const hint = el('div', 'pasteHint', caption, tray);
  wrapper.append(hint);
  let lastKeys;
  function refresh() {
    const keys = [...new Set([...control.value.matchAll(/<img src="(tapd-paste:\d+)">/g)]
      .map(match => match[1]).filter(key => pasted.has(key)))];
    if (lastKeys === keys.join(',')) return;
    lastKeys = keys.join(',');
    tray.replaceChildren();
    for (const key of keys) {
      const item = pasted.get(key);
      const tag = marker(key);
      const img = el('img');
      img.src = item.url;
      img.alt = '粘贴图片 ' + key.split(':')[1];
      const thumb = button('', () => zoomImage(img), 'pasteThumb');
      thumb.title = '点击放大';
      thumb.append(img);
      const remove = button('移除', () => {
        const start = control.value.indexOf(tag);
        if (start >= 0) control.setRangeText('', start, start + tag.length, 'end');
        if (!control.value.includes(tag)) {
          URL.revokeObjectURL(item.url);
          pasted.delete(key);
        }
        control.focus();
        refresh();
      }, 'link tiny');
      tray.append(el('div', 'pasteItem', thumb, remove));
    }
    caption.textContent = tray.childElementCount ? '图片将在保存时上传到当前项目，可点击缩略图预览。' :
      '支持粘贴截图，单张不超过 12 MB。保存时上传。';
  }

  control.addEventListener('paste', event => {
    const files = Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    if (files.some(file => !/^image\/(png|jpeg|gif|bmp)$/.test(file.type))) {
      showError('请粘贴 PNG、JPEG、GIF 或 BMP 格式的图片。');
      return;
    }
    if (files.some(file => !file.size || file.size > 12 * 1024 * 1024)) {
      showError('图片为空或超过单张 12 MB 的限制。');
      return;
    }
    const before = control.value.slice(0, control.selectionStart);
    const after = control.value.slice(control.selectionEnd);
    if (/<[^<>]*$/.test(before) && /^[^<>]*>/.test(after)) {
      showError('请将光标移到 HTML 标签外再粘贴图片。');
      return;
    }
    const tags = files.map(file => {
      const key = 'tapd-paste:' + ++pasteSequence;
      pasted.set(key, { file, url: URL.createObjectURL(file) });
      return marker(key);
    }).join('');
    // Chromium's native insertText preserves undo history for a paste.
    if (document.activeElement !== control || !document.execCommand('insertText', false, tags)) {
      control.setRangeText(tags, control.selectionStart, control.selectionEnd, 'end');
    }
    showError('');
    refresh();
  });
  control.addEventListener('input', refresh);
  refresh();
}
