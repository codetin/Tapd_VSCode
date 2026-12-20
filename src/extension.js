'use strict';

const vscode = require('vscode');
const { randomBytes } = require('node:crypto');
const { Tapd, TapdError, TOKEN_URL } = require('./tapd');
const { bugSummary, shortBugId } = require('./model');
const { openEditor } = require('./editor');

const SECRET = 'tapdBugs.account';
const { window, commands, env, Uri } = vscode;

function render(root, webview, name) {
  const media = Uri.joinPath(root, 'media');
  const asset = file => webview.asWebviewUri(Uri.joinPath(media, file));
  const nonce = randomBytes(18).toString('base64');
  const html = `<!doctype html>
    <html lang="zh-CN"><head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; ${name === 'editor' ? 'img-src data: blob:;' : ''} style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="${asset('base.css')}">
    <link rel="stylesheet" href="${asset(name + '.css')}">
    </head><body><main id="app"></main>
    <script nonce="${nonce}" src="${asset('ui.js')}"></script>
    ${name === 'editor' ? `<script nonce="${nonce}" src="${asset('attachments.js')}"></script>
    <script nonce="${nonce}" src="${asset('images.js')}"></script>
    <script nonce="${nonce}" src="${asset('richtext.js')}"></script>
    <script nonce="${nonce}" src="${asset('people.js')}"></script>` : ''}
    <script nonce="${nonce}" src="${asset(name + '.js')}"></script>
    </body></html>`;
  // Set the policy on the initial document before enabling scripts.
  webview.html = html;
  webview.options = { enableScripts: true, localResourceRoots: [media] };
}

async function copy(id) {
  const shortId = shortBugId(id);
  await env.clipboard.writeText(shortId);
  window.setStatusBarMessage('$(check) 已复制缺陷 ID ' + shortId, 2800);
}

class Explorer {
  constructor(context) {
    this.context = context;
    this.panels = new Set();
    this.bugs = new Map();
    this.pending = false;
    this.ready = this.restore().catch(error => this.fail(error));
  }

  async restore() {
    const raw = await this.context.secrets.get(SECRET);
    if (!raw) {
      if (this.api) this.connect(undefined, undefined);
      return;
    }
    const { token, nick, company } = JSON.parse(raw);
    if (this.api?.token === token && this.profile.nick === nick && this.profile.company === company) return;
    this.connect(new Tapd(token), { nick, company });
    await this.loadProjects();
  }

  resolveWebviewView(view) {
    this.view = view;
    view.onDidDispose(() => { if (view === this.view) this.view = undefined; });
    view.webview.onDidReceiveMessage(message => {
      if (this.view === view) this.handle(message).catch(error => this.fail(error));
    });
    render(this.context.extensionUri, view.webview, 'sidebar');
  }

  async handle({ type, id, project }) {
    if (type === 'ready') return this.sync();
    if (type === 'tokenPage') return env.openExternal(Uri.parse(TOKEN_URL));
    await this.ready;
    if (type === 'login') return this.login();
    if (!this.api) return;
    if (type === 'logout') return this.logout();
    if (type === 'projects') return this.showProjects();
    if (type === 'refresh') return this.refresh();
    if (type === 'project') {
      const selected = this.projects.find(p => p.id === id);
      if (selected) return this.loadBugs(selected);
    }
    if (!this.project || project !== this.project.id) return;
    if (type === 'create') return this.editor(type);
    if (!this.bugs.has(id)) return;
    if (type === 'copy') return copy(id);
    if (['detail', 'edit', 'accept', 'flow', 'transfer'].includes(type)) this.editor(type, id);
  }

  sync() {
    if (!this.view) return;
    this.view.webview.postMessage({
      type: 'state', nick: this.profile?.nick, projects: this.projects,
      project: this.project, statuses: this.workflow?.names || {},
      bugs: [...this.bugs.values()], loading: this.loading, error: this.error, pending: this.pending
    });
  }

  fail(error) {
    this.loading = false;
    this.error = error.message;
    this.sync();
    if (!this.view?.visible) window.showErrorMessage(error.message);
  }

  resetList() {
    this.listRequest?.abort();
    this.project = this.workflow = this.error = undefined;
    this.bugs.clear();
    this.loading = false;
    commands.executeCommand('setContext', 'tapdBugs.inProject', false);
  }

  dispose() {
    this.listRequest?.abort();
    this.api?.dispose();
    for (const panel of this.panels) panel.dispose();
    this.panels.clear();
  }

  connect(api, profile, projects = []) {
    this.dispose();
    this.resetList();
    this.api = api;
    this.profile = profile;
    this.projects = projects;
    commands.executeCommand('setContext', 'tapdBugs.connected', !!api);
    this.sync();
  }

  async login() {
    if (this.pending) return;
    this.pending = true;
    this.sync();
    let api;
    try {
      if (this.panels.size) {
        const confirm = await window.showWarningMessage('重新绑定会关闭缺陷页面，未保存的内容会丢失。', { modal: true }, '继续绑定');
        if (!confirm) return;
      }
      const token = (await window.showInputBox({
        title: '绑定 TAPD 账号', password: true, ignoreFocusOut: true,
        placeHolder: '粘贴个人访问令牌',
        prompt: `在 [TAPD 我的设置](${TOKEN_URL}) 创建个人访问令牌。请勿输入网页登录密码。`,
        validateInput: value => !/^[\x21-\x7e]+$/.test(value.trim()) ? '请粘贴完整的个人访问令牌。' : undefined
      }))?.trim();
      if (!token) return;
      api = new Tapd(token);
      let profile;
      try {
        profile = await api.profile();
      } catch (error) {
        if (!(error instanceof TapdError) || error.code === 401 || error.code == null ||
            /令牌失效|令牌过期|invalid token|expired token|unauthorized/i.test(error.message)) throw error;
        const nick = await window.showInputBox({
          title: 'TAPD 未返回当前用户，请填写本人昵称', prompt: '将用本人昵称查询参与的项目，项目访问权限由个人令牌决定。',
          placeHolder: '项目中的成员昵称（nick）', ignoreFocusOut: true
        });
        if (!nick?.trim()) return;
        profile = { nick: nick.trim(), company: '' };
      }
      let projects;
      try {
        projects = await api.projects(profile);
      } catch (error) {
        if (profile.company || !/公司|企业|company|参数缺失|缺少参数/i.test(error.message)) throw error;
        const company = await window.showInputBox({
          title: 'TAPD 需要企业 ID', placeHolder: '公司 ID（company_id）',
          validateInput: input => /^\d+$/.test(input.trim()) ? undefined : '请输入数字 ID。'
        });
        if (!company) return;
        profile.company = company.trim();
        projects = await api.projects(profile);
      }
      await this.context.secrets.store(SECRET, JSON.stringify({ token, ...profile }));
      this.connect(api, profile, projects);
    } finally {
      if (api !== this.api) api?.dispose();
      this.pending = false;
      this.sync();
    }
  }

  async logout() {
    if (!this.api || this.pending) return;
    const choice = await window.showWarningMessage(
      `解除 ${this.profile.nick} 的绑定？将清除本机令牌并关闭缺陷页面，未保存的内容会丢失。`,
      { modal: true }, '解除绑定');
    if (!choice) return;
    await this.context.secrets.delete(SECRET);
    this.connect(undefined, undefined);
  }

  async loadProjects() {
    const api = this.api;
    this.resetList();
    this.loading = true;
    this.sync();
    try {
      const projects = await api.projects(this.profile);
      if (this.api !== api || this.project) return;
      this.projects = projects;
      this.loading = false;
      this.sync();
    } catch (error) {
      if (this.api === api && !this.project) this.fail(error);
    }
  }

  showProjects() {
    this.resetList();
    this.sync();
  }

  refresh() {
    return this.project ? this.loadBugs(this.project) : this.loadProjects();
  }

  async loadBugs(project) {
    this.resetList();
    this.project = project;
    this.loading = true;
    this.sync();
    const request = this.listRequest = new AbortController();
    const { signal } = request;
    const api = this.api;
    try {
      const workflow = await api.workflow(project.id, signal);
      if (signal.aborted) return;
      this.workflow = workflow;
      commands.executeCommand('setContext', 'tapdBugs.inProject', true);
      for await (const page of api.openBugs(project.id, workflow, signal)) {
        if (signal.aborted) return;
        for (const bug of page) this.bugs.set(bug.id, bugSummary(bug));
        if (this.bugs.size <= 200) this.sync();
      }
      if (signal.aborted) return;
      this.loading = false;
      this.sync();
    } catch (error) {
      if (!signal.aborted) this.fail(error);
    }
  }

  editor(mode, id) {
    if (!this.project || !this.workflow) {
      window.showInformationMessage('请先在 TAPD 侧栏选择项目并等待工作流加载完成。');
      return;
    }
    const project = this.project;
    const panel = openEditor({
      project, id, mode, api: this.api, nick: this.profile.nick, names: this.workflow.names,
      render: webview => render(this.context.extensionUri, webview, 'editor'),
      copy, onSaved: () => {
        if (this.project?.id === project.id) this.loadBugs(project);
      }
    });
    this.panels.add(panel);
    panel.onDidDispose(() => this.panels.delete(panel));
  }
}

function activate(context) {
  const explorer = new Explorer(context);
  context.subscriptions.push(context.secrets.onDidChange(({ key }) => {
    if (key === SECRET && !explorer.pending) explorer.restore().catch(error => explorer.fail(error));
  }));
  context.subscriptions.push(explorer, window.registerWebviewViewProvider('tapdBugs.explorer', explorer, {
    webviewOptions: { retainContextWhenHidden: true }
  }));
  for (const type of ['login', 'logout', 'refresh', 'projects', 'create']) {
    context.subscriptions.push(commands.registerCommand('tapdBugs.' + type, async () => {
      await commands.executeCommand('tapdBugs.explorer.focus');
      await explorer.ready;
      try {
        if (!explorer.api && type !== 'logout') return await explorer.login();
        if (type === 'create') explorer.editor('create');
        else await explorer.handle({ type, project: explorer.project?.id });
      } catch (error) {
        explorer.fail(error);
      }
    }));
  }
}
module.exports = { activate };
