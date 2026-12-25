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
const marker = key => key.startsWith('tapd-file:') ?
  attachmentMarker(key, pasted.get(key).file.name) : `<img src="${key}">`;

function fileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function fileStatus(key) {
  const label = el('span', 'fileStatus', pasted.get(key).status || '待上传');
  label.dataset.key = key;
  return label;
}

function clearPastedImages() {
  for (const entry of pasted.values()) if (entry.url) URL.revokeObjectURL(entry.url);
  pasted.clear();
}

async function pastedFiles(text = '') {
  const files = [];
  for (const [key, { file }] of pasted) {
    if (text.includes(marker(key))) files.push({ key, name: file.name, bytes: await file.arrayBuffer() });
  }
  return files;
}

function enableFilePaste(control, wrapper) {
  const tray = el('div', 'pasteTray');
  const caption = el('small', 'muted pasteCaption');
  const picker = el('input');
  picker.type = 'file';
  picker.multiple = picker.hidden = true;
  const choose = button('选择文件', () => picker.click(), 'link tiny');
  const rich = richEditor(control, wrapper, button('插入文件', () => picker.click(), 'link tiny', 'attach'));
  const hint = el('div', 'pasteHint', el('div', 'row', caption, choose), picker, tray);
  wrapper.append(hint);
  let lastKeys;
  function refresh() {
    const keys = [...new Set([...control.value.matchAll(/tapd-(?:paste|file):\d+/g)]
      .map(match => match[0]).filter(key => pasted.has(key) && control.value.includes(marker(key))))];
    if (lastKeys === keys.join(',')) return;
    lastKeys = keys.join(',');
    tray.replaceChildren();
    for (const key of keys) {
      const item = pasted.get(key);
      const tag = marker(key);
      let thumb;
      if (item.url) {
        const img = el('img');
        img.src = item.url;
        img.alt = '粘贴图片 ' + key.split(':')[1];
        thumb = button('', () => zoomImage(img), 'pasteThumb');
        thumb.title = '点击放大';
        thumb.append(img);
      } else {
        thumb = el('span', 'pendingFile', item.file.name + ' · ' + fileSize(item.file.size) + ' · ', fileStatus(key));
      }
      const remove = button('移除', () => {
        const start = control.value.indexOf(tag);
        if (start >= 0) control.setRangeText('', start, start + tag.length, 'end');
        if (!control.value.includes(tag)) {
          if (item.url) URL.revokeObjectURL(item.url);
          pasted.delete(key);
        }
        control.focus();
        refresh();
      }, 'link tiny');
      tray.append(el('div', 'pasteItem', thumb, remove));
    }
    caption.textContent = tray.childElementCount ? '保存时上传，普通文件会在原位置生成下载链接。' :
      '可粘贴截图或文件，保存时上传。';
  }

  function insert(files) {
    if (!files.length) return;
    for (const file of files) {
      if (file.type.startsWith('image/')) {
        if (!/^image\/(png|jpeg|gif|bmp)$/.test(file.type)) {
          showError('请粘贴 PNG、JPEG、GIF 或 BMP 格式的图片。');
          return;
        }
        if (!file.size || file.size > 12 * 1024 * 1024) {
          showError('图片为空或超过单张 12 MB 的限制。');
          return;
        }
      } else if (!file.size || file.size >= attachmentLimit) {
        showError('附件为空或超过大小限制，单个附件须小于 250 MB。');
        return;
      }
    }
    const before = control.value.slice(0, control.selectionStart);
    const after = control.value.slice(control.selectionEnd);
    if (!control.hidden && /<[^<>]*$/.test(before) && /^[^<>]*>/.test(after)) {
      showError('请将光标移到 HTML 标签外再插入文件。');
      return;
    }
    const tags = files.map(file => {
      const image = file.type.startsWith('image/');
      const key = (image ? 'tapd-paste:' : 'tapd-file:') + ++pasteSequence;
      pasted.set(key, { file, url: image ? URL.createObjectURL(file) : undefined });
      return marker(key);
    }).join('');
    if (control.hidden) {
      rich.insert(tags);
      showError('');
      return;
    }
    // Chromium's native insertText preserves undo history for a paste.
    control.focus();
    if (!document.execCommand('insertText', false, tags)) {
      control.setRangeText(tags, control.selectionStart, control.selectionEnd, 'end');
    }
    showError('');
    refresh();
  }

  wrapper.addEventListener('paste', event => {
    const files = Array.from(event.clipboardData?.files || []);
    if (!files.length) return;
    event.preventDefault();
    insert(files);
  });
  picker.onchange = () => {
    insert(Array.from(picker.files));
    picker.value = '';
  };
  control.addEventListener('input', refresh);
  refresh();
}
