'use strict';

const vscode = require('vscode');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { transitions, buildForm, changesFor, bugSummary, shortBugId } = require('./model');
const { previewImage, openImageUrl, uploadPastedImages } = require('./images');
const { attachmentDownload, saveAttachment, saveName, collectAttachments, draftDescription, uploadAttachments, insertAttachments } = require('./attachments');

function openEditor({ api, project, id, mode, nick, names, render, copy, onSaved }) {
  const panel = vscode.window.createWebviewPanel(
    'tapdBugs.bug', id ? '缺陷 #' + shortBugId(id) : '新建缺陷 · ' + project.name,
    vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true }
  );
  const web = panel.webview;
  const transfers = new AbortController();
  const uploaded = new Map();
  let closed = false, busy = false, model, pendingCreate;
  panel.onDidDispose(() => { closed = true; transfers.abort(); });
  const send = message => { if (!closed) web.postMessage(message); };

  // TAPD uses the unique account nick in Comment.author. A manually entered
  // nick alone does not prove that the token belongs to that account.
  function canEditComment(comment, user) {
    return !!user?.nick && user.nick === nick && comment.author === user.nick &&
      (comment.author_id == null || (!!user.id && String(comment.author_id) === user.id)) &&
      String(comment.workspace_id) === project.id && String(comment.entry_id) === id &&
      ['bug', 'bug_remark'].includes(comment.entry_type);
  }

  async function load(focusCommentId) {
    const warnings = [];
    const optional = (promise, fallback) => promise.catch(error => {
      warnings.push(error.message);
      return fallback;
    });
    const commentsRequest = id && typeof api.comments === 'function' ? api.comments(project.id, id) : Promise.resolve([]);
    const [bug, fields, raw, comments] = await Promise.all([
      id ? api.detail(project.id, id) : {},
      optional(api.fields(project.id), {}),
      optional(api.transitions(project.id), []),
      id ? optional(commentsRequest, []) : []
    ]);
    const user = comments.some(comment => comment.author === nick)
      ? await api.profile().catch(() => undefined) : undefined;
    const rules = transitions(raw);
    const editableComments = new Map(comments.filter(comment => canEditComment(comment, user))
      .map(comment => [comment.id, comment]));
    model = { bug, nick, mode, rules, names, fields: fields || {}, editableComments };
    const paths = rules.filter(r => r.from === bug.status && r.to !== r.from);
    const targets = [...new Set(paths.map(r => r.to))];
    let accept, transfer;
    if (id) {
      try { accept = buildForm({ ...model, mode: 'accept' }); }
      catch (error) { if (mode === 'accept') warnings.push(error.message); }
      transfer = buildForm({ ...model, mode: 'transfer' });
      if (mode === 'accept' && !accept) mode = 'flow';
      if (mode === 'flow' && !targets.length) {
        mode = 'detail';
        warnings.push('没有可用的流转路径，请检查当前状态与项目工作流。');
      }
    }
    send({
      type: 'loaded', project, nick, mode, names, warnings, accept, transfer,
      bug: id ? { ...bugSummary(bug, fields), description: bug.description, created: bug.created } : undefined,
      focusCommentId,
      comments: comments.map(comment => ({
        id: comment.id, title: comment.title, author: comment.author, description: comment.description,
        created: comment.created, modified: comment.modified, canEdit: editableComments.has(comment.id)
      })),
      edit: buildForm({ ...model, mode: id ? 'edit' : 'create' }),
      flows: targets.map(to => buildForm({ ...model, mode: 'flow' }, to))
    });
  }

  async function checkCurrent() {
    const current = await api.detail(project.id, id);
    // Adding an attachment can advance modified without changing the editable content.
    const attached = [...uploaded.keys()].some(key => key.startsWith('attachment:'));
    const changed = attached
      ? buildForm({ ...model, mode: 'edit' }).fields.some(({ key }) => current[key] !== model.bug[key]) ||
        current.priority !== model.bug.priority
      : current.modified !== model.bug.modified;
    if (changed || current.status !== model.bug.status || current.description !== model.bug.description) {
      throw new Error('此缺陷已被其他人更新。请保留输入内容，刷新列表后重新打开再提交。');
    }
  }

  async function attachFiles(bugId, items) {
    await uploadAttachments({
      api, project: project.id, id: bugId, items, cache: uploaded, signal: transfers.signal,
      onStatus: (key, text) => send({ type: 'attachmentStatus', key, text }),
      progress: (index, total) => send({ type: 'progress', text: `正在上传附件 ${index}/${total}` })
    });
    send({ type: 'progress', text: '正在保存附件链接…' });
  }

  async function downloadAttachment({ href, name }) {
    const { url, filename, fallback } = await attachmentDownload(api, project.id, href, transfers.signal);
    if (closed) return;
    if (fallback) {
      if (!await vscode.env.openExternal(vscode.Uri.parse(fallback.href))) throw new Error('打开失败');
      return;
    }
    const original = saveName(name || filename);
    const target = await vscode.window.showSaveDialog({
      title: '保存 TAPD 附件', defaultUri: vscode.Uri.file(join(homedir(), 'Downloads', original))
    });
    if (closed || !target) return;
    if (target.scheme !== 'file') {
      vscode.window.showWarningMessage('请选择本地目录保存附件。');
      return;
    }
    const status = vscode.window.setStatusBarMessage('$(sync~spin) 正在下载附件…');
    try {
      await saveAttachment(api, url, target.fsPath, transfers.signal);
    } finally {
      status.dispose();
    }
    vscode.window.setStatusBarMessage('$(check) 附件已保存', 3500);
  }

  async function created(bugId) {
    if (!closed) panel.dispose();
    const action = await vscode.window.showInformationMessage(
      `已创建缺陷 #${shortBugId(bugId)}`, '复制 ID');
    if (action) await copy(bugId);
  }

  async function finishAttachments() {
    const { bugId, items } = pendingCreate;
    try {
      await attachFiles(bugId, items);
      if (closed) return;
      const current = await api.detail(project.id, bugId);
      const description = insertAttachments(current.description, items);
      if (closed) return;
      if (description !== current.description) {
        await api.save(project.id, { id: bugId, description, keep_owner: '1', current_user: nick });
        onSaved();
      }
    } catch (error) {
      send({ type: 'attachmentError', message: `缺陷 #${shortBugId(bugId)} 已创建，附件尚未确认完成。\n${error.message}` });
      return;
    }
    pendingCreate = undefined;
    await created(bugId);
  }

  async function save(message) {
    const allowed = id ? ['edit', 'flow', 'accept', 'transfer', 'comment', 'editComment'] : ['create'];
    if (!model || !allowed.includes(message.mode)) throw new Error('操作已失效，请重新打开缺陷。');
    if (message.mode === 'comment' || message.mode === 'editComment') return saveComment(message);
    const changes = changesFor({ ...model, mode: message.mode }, message.target, message.values);
    const items = collectAttachments(changes.description, message.files);
    if (id) await checkCurrent();
    if (changes.description?.includes('tapd-paste:')) {
      changes.description = await uploadPastedImages({
        api, project: project.id, description: changes.description, files: message.files,
        cache: uploaded, signal: transfers.signal,
        progress: (index, total) => send({ type: 'progress', text: `正在上传图片 ${index}/${total}` })
      });
      if (closed) return;
      send({ type: 'progress', text: '正在保存缺陷…' });
      if (id) await checkCurrent();
    }
    if (items.length && id) {
      await attachFiles(id, items);
      if (closed) return;
      await checkCurrent();
      changes.description = insertAttachments(changes.description, items);
    } else if (items.length) {
      changes.description = draftDescription(changes.description, items);
    }
    if (closed) return;
    const updated = await api.save(project.id, changes);
    onSaved();
    if (!id && items.length) {
      pendingCreate = { bugId: updated.id, items };
      if (!closed) await finishAttachments();
      return;
    }
    if (id) {
      vscode.window.setStatusBarMessage('$(check) 已更新缺陷 #' + shortBugId(updated.id), 3500);
      if (closed) return;
      // The write succeeded. A failed read must never enable the old form again.
      mode = 'detail';
      model = undefined;
      uploaded.clear();
      send({ type: 'progress', text: '已保存，正在刷新缺陷详情…' });
      try {
        await load();
      } catch (error) {
        send({ type: 'error', saved: true, message: '缺陷已保存，但刷新详情失败。' + error.message });
      }
      return;
    }
    await created(updated.id);
  }

  async function checkComment(original) {
    const [user, comments] = await Promise.all([
      api.profile(), api.comments(project.id, id, transfers.signal, original.id)
    ]);
    const current = comments.find(comment => comment.id === original.id);
    if (!current || !canEditComment(current, user)) {
      throw new Error('评论不存在或不属于当前账号，无法编辑。');
    }
    if (current.modified !== original.modified || current.description !== original.description) {
      throw new Error('评论已更新，请保留输入内容，重新打开缺陷后再编辑。');
    }
  }

  async function saveComment(message) {
    if (!id) throw new Error('新建缺陷尚未有可关联的评论。');
    let original;
    if (message.mode === 'editComment') {
      original = model.editableComments.get(message.commentId);
      if (!original) throw new Error('只能编辑当前账号发布的评论。');
      if (message.values?.description == null || message.values.description === original.description) {
        throw new Error('评论内容未修改。');
      }
    }
    let description = String(message.values?.description ?? '');
    const hasVisibleContent = description.replace(/<[^>]*>/g, '').trim() ||
      /<(?:img|hr|table)\b/i.test(description);
    if (!hasVisibleContent) throw new Error('请填写评论内容。');
    const items = collectAttachments(description, message.files);
    const hasImages = description.includes('tapd-paste:');
    if (original && (hasImages || items.length)) {
      await checkComment(original);
      if (closed) return;
    }
    if (hasImages) {
      description = await uploadPastedImages({
        api, project: project.id, description, files: message.files,
        cache: uploaded, signal: transfers.signal,
        progress: (index, total) => send({ type: 'progress', text: `正在上传图片 ${index}/${total}` })
      });
      if (closed) return;
    }
    if (items.length) {
      await attachFiles(id, items);
      if (closed) return;
      description = insertAttachments(description, items);
    }
    if (closed) return;
    send({ type: 'progress', text: '正在保存评论…' });
    if (original) {
      await checkComment(original);
      if (closed) return;
      await api.updateComment(project.id, original.id, description);
    } else {
      await api.addComment(project.id, id, description, nick);
    }
    onSaved();
    mode = 'detail';
    model = undefined;
    uploaded.clear();
    send({ type: 'progress', text: '已保存，正在刷新评论…' });
    try {
      await load(original?.id);
    } catch (error) {
      send({ type: 'error', saved: true, message: '评论已保存，但刷新详情失败。' + error.message });
    }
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
      const result = await previewImage(api, project.id, message.src, transfers.signal);
      send({ type: 'image', key: message.key, ...result });
      return;
    }
    if (model && (message.type === 'openImage' || message.type === 'downloadAttachment')) {
      const attachment = message.type === 'downloadAttachment';
      try {
        if (attachment) return await downloadAttachment(message);
        const url = await openImageUrl(api, project.id, message.src, transfers.signal);
        if (!closed && !await vscode.env.openExternal(vscode.Uri.parse(url.href))) {
          throw new Error('打开失败');
        }
      } catch {
        if (!closed) vscode.window.showWarningMessage(attachment
          ? '附件无法下载，请在 TAPD 原页查看。' : '图片无法打开，请在 TAPD 原页查看。');
      }
      return;
    }
    if (busy) return;
    busy = true;
    try {
      if (pendingCreate && message.type === 'retryAttachments') await finishAttachments();
      if (message.type === 'ready') {
        if (!pendingCreate) await load();
        else send({ type: 'attachmentError', message: `缺陷 #${shortBugId(pendingCreate.bugId)} 已创建，附件尚未确认完成。` });
      }
      if (message.type === 'copy' && id) await copy(id);
      if (message.type === 'close') panel.dispose();
      const bugId = id || pendingCreate?.bugId;
      if (message.type === 'open' && bugId) {
        await vscode.env.openExternal(vscode.Uri.parse(`https://www.tapd.cn/${project.id}/bugtrace/bugs/view/${bugId}`));
      }
      if (message.type === 'save' && !pendingCreate) await save(message);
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
