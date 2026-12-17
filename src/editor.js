'use strict';

const vscode = require('vscode');
const { transitions, buildForm, changesFor, bugSummary, shortBugId } = require('./model');
const { previewImage, openImageUrl, uploadPastedImages } = require('./images');

function openEditor({ api, project, id, mode, nick, names, render, copy, onSaved }) {
  const panel = vscode.window.createWebviewPanel(
    'tapdBugs.bug', id ? '缺陷 #' + shortBugId(id) : '新建缺陷 · ' + project.name,
    vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true }
  );
  const web = panel.webview;
  const images = new AbortController();
  const uploaded = new Map();
  let closed = false, busy = false, model;
  panel.onDidDispose(() => { closed = true; images.abort(); });
  const send = message => { if (!closed) web.postMessage(message); };

  async function load() {
    const warnings = [];
    const optional = (promise, fallback) => promise.catch(error => {
      warnings.push(error.message);
      return fallback;
    });
    const [bug, fields, raw] = await Promise.all([
      id ? api.detail(project.id, id) : {},
      optional(api.fields(project.id), {}),
      optional(api.transitions(project.id), [])
    ]);
    const rules = transitions(raw);
    model = { bug, nick, mode, rules, names, fields: fields || {} };
    const paths = rules.filter(r => r.from === bug.status && r.to !== r.from);
    const targets = [...new Set(paths.map(r => r.to))];
    let accept;
    if (id) {
      try { accept = buildForm({ ...model, mode: 'accept' }); }
      catch (error) { if (mode === 'accept') warnings.push(error.message); }
      if (mode === 'accept' && !accept) mode = 'flow';
      if (mode === 'flow' && !targets.length) {
        mode = 'detail';
        warnings.push('没有可用的流转路径，请检查当前状态与项目工作流。');
      }
    }
    send({
      type: 'loaded', project, nick, mode, names, warnings, accept,
      bug: id ? { ...bugSummary(bug, fields), description: bug.description, created: bug.created } : undefined,
      edit: buildForm({ ...model, mode: id ? 'edit' : 'create' }),
      flows: targets.map(to => buildForm({ ...model, mode: 'flow' }, to))
    });
  }

  async function checkCurrent() {
    const current = await api.detail(project.id, id);
    if (current.modified !== model.bug.modified || current.status !== model.bug.status ||
        current.description !== model.bug.description) {
      throw new Error('此缺陷已被其他人更新。请保留输入内容，刷新列表后重新打开再提交。');
    }
  }

  async function save(message) {
    const allowed = id ? ['edit', 'flow', 'accept'] : ['create'];
    if (!model || !allowed.includes(message.mode)) throw new Error('操作已失效，请重新打开缺陷。');
    const changes = changesFor({ ...model, mode: message.mode }, message.target, message.values);
    if (id) await checkCurrent();
    if (changes.description?.includes('tapd-paste:')) {
      changes.description = await uploadPastedImages({
        api, project: project.id, description: changes.description, files: message.files,
        cache: uploaded, signal: images.signal,
        progress: (index, total) => send({ type: 'progress', text: `正在上传图片 ${index}/${total}` })
      });
      if (closed) return;
      send({ type: 'progress', text: '正在保存缺陷…' });
      if (id) await checkCurrent();
    }
    if (closed) return;
    const updated = await api.save(project.id, changes);
    onSaved();
    if (!closed) panel.dispose();
    if (id) {
      vscode.window.setStatusBarMessage('$(check) 已更新缺陷 #' + shortBugId(updated.id), 3500);
      return;
    }
    const action = await vscode.window.showInformationMessage(
      `已创建缺陷 #${shortBugId(updated.id)}`, '复制 ID');
    if (action) await copy(updated.id);
  }

  web.onDidReceiveMessage(async message => {
    if (closed) return;
    if (message.type === 'members' && model) {
      try {
        send({ type: 'members', ...await api.members(project) });
      } catch {
        send({ type: 'members', scope: 'unavailable' });
      }
      return;
    }
    if (message.type === 'image' && model) {
      const result = await previewImage(api, project.id, message.src, images.signal);
      send({ type: 'image', key: message.key, ...result });
      return;
    }
    if (message.type === 'openImage' && model) {
      try {
        const url = await openImageUrl(api, project.id, message.src, images.signal);
        if (!closed && !await vscode.env.openExternal(vscode.Uri.parse(url.href))) {
          throw new Error('打开失败');
        }
      } catch {
        if (!closed) vscode.window.showWarningMessage('图片无法打开，请在 TAPD 原页查看。');
      }
      return;
    }
    if (busy) return;
    busy = true;
    try {
      if (message.type === 'ready') await load();
      if (message.type === 'copy' && id) await copy(id);
      if (message.type === 'close') panel.dispose();
      if (message.type === 'open' && id) {
        await vscode.env.openExternal(vscode.Uri.parse(`https://www.tapd.cn/${project.id}/bugtrace/bugs/view/${id}`));
      }
      if (message.type === 'save') await save(message);
    } catch (error) {
      send({ type: 'error', message: error.message });
    } finally {
      busy = false;
    }
  });
  render(web);
  return panel;
}

module.exports = { openEditor };
