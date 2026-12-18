'use strict';

let data;
const alertBox = el('div', 'error');
alertBox.setAttribute('role', 'alert');
const modeNames = { create: '新建缺陷', edit: '编辑缺陷', flow: '流转缺陷', accept: '接受缺陷' };

function showError(message) {
  alertBox.hidden = !message;
  alertBox.textContent = message || '';
  if (message) alertBox.scrollIntoView({ block: 'nearest' });
}

function editorHeader() {
  const { project, bug } = data;
  return el('header', 'row muted', icon('grid'), el('span', 'cut grow', project.name),
    bug && copyId(bug.shortId, () => post('copy')),
    bug && tool('open', '在 TAPD 中打开', () => post('open')));
}

function attachmentLink(node) {
  const href = node.getAttribute('href');
  const pending = pasted.get(href);
  if (pending && href.startsWith('tapd-file:')) return el('span', 'pendingFile', pending.file.name + ' · 待上传');
  const ref = attachmentRef(href, data.project.id);
  if (!ref) return;
  const name = node.getAttribute('data-name') || node.textContent.trim() || '下载附件';
  const size = Number(node.getAttribute('data-size'));
  const link = el('a', 'attachment', icon('download'), el('span', 'cut', name),
    size > 0 && Number.isFinite(size) ? el('small', 'muted', fileSize(size)) : null);
  link.href = ref.href;
  link.title = '下载附件 · ' + name;
  link.onclick = event => {
    event.preventDefault();
    post('downloadAttachment', { href: ref.href });
  };
  return link;
}

function description(source) {
  resetImages();
  const content = el('div', 'description');
  if (!source) {
    content.append(el('span', 'muted', '暂无描述'));
    return content;
  }
  // Rebuild formatting from inert HTML. Only validated TAPD attachment links become anchors.
  const template = document.createElement('template');
  template.innerHTML = source;
  let index = 0;
  const allowed = new Set('p div span ul ol li pre code b i strong em br hr blockquote h1 h2 h3 h4 table tr td th tbody thead s u'.split(' '));
  function walk(parent, output) {
    for (const node of parent.childNodes) {
      const tag = node.localName;
      if (node.nodeType === Node.TEXT_NODE) output.append(node.textContent);
      else if (tag === 'img') output.append(inlineImage(node, ++index));
      else if (tag === 'a') {
        const link = attachmentLink(node);
        if (link) output.append(link);
        else walk(node, output);
      } else if (allowed.has(tag)) {
        const child = el(tag);
        walk(node, child);
        output.append(child);
      } else if (!['script', 'style', 'iframe', 'object', 'svg'].includes(tag)) walk(node, output);
    }
  }
  walk(template.content, content);
  return content;
}

function detail() {
  clearPastedImages();
  const { bug, names, warnings } = data;
  const action = (type, glyph, main) => button(modeNames[type].slice(0, 2), () => edit(type), main ? 'primary' : 'secondary', glyph);
  const facts = [
    ['处理人', bug.owner.replace(/;+$/, '')], ['创建人', bug.reporter], ['模块', bug.module],
    ['优先级', bug.priority], ['严重程度', bug.severity], ['最后更新', bug.modified]
  ];
  app.replaceChildren(editorHeader(), el('section', 'intro',
    el('div', 'row', el('span', 'tag', names[bug.status] || bug.status), el('span', 'muted', bug.created)),
    el('h1', '', bug.title), el('div', 'row controls', action('edit', 'edit'),
      data.accept && action('accept', 'accept', true), data.flows.length ? action('flow', 'flow', !data.accept) : null)),
    el('dl', '', ...facts.map(([label, value]) => el('div', '', el('dt', 'muted', label), el('dd', '', value || '—')))),
    el('h2', '', '详细描述'), description(bug.description), alertBox);
  showError(warnings.join('\n'));
}

function inputFor(field) {
  const { type, label, key, required, options, value } = field;
  let control;
  const caption = el('span', 'fieldLabel', label, required ? el('span', 'required', ' *') : null);
  const wrapper = el('div', type === 'textarea' || key === 'title' ? 'field full' : 'field');
  if (type === 'textarea') {
    control = el('textarea');
    control.rows = key === 'description' ? 8 : 3;
  } else if (options.length && type !== 'person') {
    const items = [['', '请选择'], ...options];
    if (value && !items.some(([v]) => v === value)) items.push([value, value]);
    control = choice(label, items, value, () => {});
  } else {
    control = el('input');
    control.type = type === 'date' ? type : 'text';
  }
  control.name = key;
  control.id = 'field-' + key;
  control.value = value;
  control.required = required;
  const labelEl = el('label', '', caption);
  labelEl.htmlFor = control.id;
  wrapper.append(labelEl, control);
  if (type === 'person') {
    control.placeholder = '搜索姓名或昵称，多人用分号分隔';
    labelEl.append(button('填入我', () => { control.value = data.nick; }, 'link tiny'));
  }
  if (key === 'description') {
    control.placeholder = '填写复现步骤、实际结果和期望结果，支持 HTML';
    const preview = el('div');
    preview.hidden = true;
    const toggle = button('预览', () => {
      preview.hidden = !preview.hidden;
      control.hidden = !preview.hidden;
      toggle.textContent = preview.hidden ? '预览' : '编辑原文';
      if (!preview.hidden) preview.replaceChildren(description(control.value));
      else {
        resetImages();
        preview.replaceChildren();
      }
    }, 'link tiny');
    labelEl.append(toggle);
    wrapper.append(preview);
    enableFilePaste(control, wrapper);
  }
  return wrapper;
}

function edit(mode, index = 0, prior = {}) {
  resetImages();
  const { bug, nick, names, warnings } = data;
  const flow = mode === 'flow', accepting = mode === 'accept';
  const spec = flow ? data.flows[index] : accepting ? data.accept : data.edit;
  const form = el('form');
  // Browser controls normalize dates and line endings. Never resubmit untouched fields.
  const initial = new Map();
  const valueMap = () => Object.fromEntries([...new FormData(form)].filter(([key, value]) =>
    Object.hasOwn(prior, key) || value !== initial.get(key)));
  if (flow || accepting) {
    const target = flow ? choice('目标状态', data.flows.map(({ to }) => [to, names[to] || to]), spec.to,
      value => {
        const next = data.flows.findIndex(f => f.to === value);
        const values = valueMap();
        if (data.flows[next].fields.some(field => field.defaultsToReporter)) delete values.current_owner;
        edit(mode, next, values);
      }) :
      el('strong', '', names[spec.to] || spec.to);
    form.append(el('div', 'row destination', el('span', 'tag', names[bug.status] || bug.status), icon('next'), target));
  }
  const main = el('div', 'fields'), extra = el('div', 'fields');
  for (const field of spec.fields) {
    const input = inputFor({ ...field, value: prior[field.key] ?? field.value });
    initial.set(field.key, input.querySelector('input,textarea,select').value);
    if (accepting && field.key === 'current_owner') {
      input.querySelector('input').readOnly = true;
      input.querySelector('button')?.remove();
    } else if (field.type === 'person') {
      enableMemberPicker(input.querySelector('input'));
    }
    (field.extra ? extra : main).append(input);
  }
  form.append(main);
  if (extra.childElementCount) form.append(el('details', '', el('summary', '', '更多字段'), extra));

  const cancel = button('取消', () => bug ? detail() : post('close'), 'secondary');
  const save = el('button', 'primary', ({ create: '创建缺陷', edit: '保存修改', flow: '确认流转', accept: '确认接受' })[mode]);
  save.type = 'submit';
  const status = el('span', 'grow cut muted', '操作人 · ' + nick);
  status.setAttribute('role', 'status');
  const footer = el('footer', 'row', status, cancel, save);
  form.append(alertBox, footer);
  form.onsubmit = async event => {
    event.preventDefault();
    if (form.inert) return;
    const values = valueMap();
    form.inert = true;
    save.disabled = cancel.disabled = true;
    status.textContent = '正在准备提交…';
    showError('');
    try {
      const files = await pastedFiles(values.description);
      post('save', { mode, target: spec.to, values, files });
    } catch {
      form.inert = save.disabled = cancel.disabled = false;
      status.textContent = '操作人 · ' + nick;
      showError('无法读取粘贴的文件，请移除后重新粘贴。');
    }
  };
  app.replaceChildren(editorHeader(), el('div', 'intro', el('h1', '', modeNames[mode]),
    (flow || accepting) ? el('p', 'muted', bug.title) : null), form);
  showError(warnings.join('\n'));
  if (!warnings.length && mode === 'create') form.elements.namedItem('title').focus();
}

function load() {
  app.replaceChildren(el('div', 'empty', '正在读取缺陷与工作流…'));
  post('ready');
}
window.addEventListener('message', ({ data: message }) => {
  if (message.type === 'loaded') {
    data = message;
    if (data.mode === 'detail') {
      detail();
      window.scrollTo(0, 0);
    } else edit(data.mode);
  } else if (message.type === 'members') {
    receiveMembers(message);
  } else if (message.type === 'attachmentError') {
    resetImages();
    clearPastedImages();
    const status = el('p', 'muted');
    status.setAttribute('role', 'status');
    const retry = button('重试附件', () => {
      retry.disabled = true;
      post('retryAttachments');
    }, 'primary', 'refresh');
    app.replaceChildren(el('div', 'empty', alertBox, status, retry,
      button('在 TAPD 中查看', () => post('open'), 'secondary', 'open')));
    showError(message.message);
  } else if (message.type === 'progress') {
    const status = app.querySelector('[role=status]');
    if (status) status.textContent = message.text;
  } else if (message.type === 'error') {
    if (message.saved) {
      data = undefined;
      resetImages();
      clearPastedImages();
    }
    if (!data) app.replaceChildren(el('div', 'empty', alertBox, button('重新加载', load, 'secondary', 'refresh')));
    const form = app.querySelector('form');
    if (form) {
      form.inert = false;
      form.querySelector('[role=status]').textContent = '操作人 · ' + data.nick;
    }
    app.querySelectorAll('footer button').forEach(btn => { btn.disabled = false; });
    showError(message.message);
  }
});
load();
