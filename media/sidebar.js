'use strict';

let state;
let query = '', mine = false, status = '', limit = 80;
const list = el('section', 'list');
const count = el('span', 'muted');
const search = el('input');
search.type = 'search';
search.oninput = () => { query = search.value.trim().toLowerCase(); filterChanged(); };

function login() {
  const start = button(state.pending ? '正在验证账号…' : '绑定 TAPD 账号', () => post('login'), 'primary', 'key');
  start.disabled = state.pending;
  const card = el('section', 'welcome',
    el('div', 'logo', icon('bug')), el('h1', '', 'TAPD 缺陷助手'),
    el('p', 'muted', '绑定账号后，在这里查看项目、跟进缺陷和流转状态。'),
    start, button('创建个人访问令牌', () => post('tokenPage'), 'link', 'open'),
    el('p', 'note muted', '令牌保存在 VS Code 加密存储中。'));
  app.replaceChildren(card);
  if (state.error) card.append(el('div', 'error', state.error));
}

function projectRow(project) {
  const row = button('', () => post('project', { id: project.id }), 'project');
  row.append(el('span', 'tile', icon('grid')),
    el('span', 'grow', el('strong', 'cut', project.name),
      el('span', 'sub muted', project.id, project.status && project.status !== 'normal' ? ' · ' + project.status : '')),
    icon('next'));
  row.title = project.name;
  return row;
}

function bugRow(bug) {
  const run = type => post(type, { id: bug.id, project: state.project.id });
  const title = button('', () => run('detail'), 'title');
  title.append(el('span', '', bug.title));
  title.title = bug.title;
  const actions = el('div', 'row actions',
    tool('edit', '编辑缺陷', () => run('edit')),
    tool('accept', '接受缺陷', () => run('accept')),
    tool('flow', '流转缺陷', () => run('flow')),
    tool('transfer', '转交处理', () => run('transfer')));
  const badge = el('span', 'tag cut', state.statuses[bug.status] || bug.status);
  const owner = el('span', 'row grow cut', icon('user'), el('span', 'cut', bug.owner.replace(/;+$/, '') || '未分配'));
  owner.title = bug.owner;
  const priority = el('span', 'row cut priority', icon('flag'), bug.priority || bug.severity || '—');
  priority.dataset.priority = String(bug.priority || '').replace(/\s+/g, '').toLowerCase();
  priority.title = '优先级 ' + (bug.priority || '—') + ' · 严重程度 ' + (bug.severity || '—');
  return el('article', 'bug', el('div', 'row', copyId(bug.shortId, () => run('copy')),
    el('span', 'grow'), actions), title, el('div', 'row meta muted', badge, owner, priority));
}

function filterChanged() {
  limit = 80;
  list.scrollTop = 0;
  drawList();
}

function drawList() {
  const { project, nick, projects, bugs, loading, error } = state;
  const rows = project ? bugs.filter(bug => {
    if (mine && !bug.owner.split(/[;,，；]/).some(name => name.trim() === nick)) return false;
    if (status && bug.status !== status) return false;
    return [bug.id, bug.title, bug.owner, bug.module, bug.reporter].join(' ').toLowerCase().includes(query);
  }) : projects.filter(p => (p.name + ' ' + p.id).toLowerCase().includes(query));
  count.textContent = (loading ? '读取中 · ' : '') + rows.length + (project ? ' 条' : ' 个');
  const nodes = rows.slice(0, limit).map(project ? bugRow : projectRow);
  if (rows.length > limit) {
    nodes.push(button(`显示更多（剩余 ${rows.length - limit}）`, () => { limit += 80; drawList(); }, 'link more'));
  }
  if (!rows.length && !error) {
    const text = loading ? '正在读取 TAPD…' : query || mine || status ? '没有匹配的结果' :
      project ? '当前项目没有开放缺陷' : '当前账号没有可见项目';
    nodes.push(el('div', 'empty', text));
  }
  if (error) {
    nodes.unshift(el('div', 'error', el('p', '', error),
      button('重试', () => post('refresh'), 'link', 'refresh'),
      button('重新绑定', () => post('login'), 'link')));
  }
  list.replaceChildren(...nodes);
}

function header() {
  const { project, statuses } = state;
  const top = project ? el('div', 'row top',
    tool('back', '返回项目列表', () => post('projects')),
    el('h2', 'grow cut', project.name),
    button('新建', () => post('create', { project: project.id }), 'primary', 'add')) :
    el('div', 'row top', el('h2', 'grow', '我的项目'), count);
  if (project) top.querySelector('h2').title = project.name;
  search.placeholder = project ? '搜索标题、ID、成员或模块' : '搜索项目名称或 ID';
  search.setAttribute('aria-label', search.placeholder);
  const head = el('header', '', top, el('div', 'row search', icon('search'), search));
  if (project) {
    const options = [...new Set(state.bugs.map(b => b.status))].map(key => [key, statuses[key] || key]);
    if (status && !options.some(([k]) => k === status) && !state.loading) status = '';
    const select = choice('按状态筛选', [['', '全部开放'], ...options], status,
      value => { status = value; filterChanged(); });
    const toggle = button('我的', () => {
      mine = !mine;
      toggle.setAttribute('aria-pressed', String(mine));
      filterChanged();
    }, '', 'user');
    toggle.title = '只看由我处理的缺陷';
    toggle.setAttribute('aria-pressed', String(mine));
    head.append(el('div', 'row filters', select, toggle, el('span', 'grow'), count));
  }
  return head;
}

window.addEventListener('message', event => {
  const next = event.data;
  if (next.type !== 'state') return;
  const changed = state?.nick !== next.nick || state?.project?.id !== next.project?.id;
  const scroll = changed ? 0 : list.scrollTop;
  const focused = document.activeElement === search;
  state = next;
  if (!state.nick) return login();
  if (changed) {
    search.value = query = status = '';
    mine = false;
    limit = 80;
  }
  const footer = el('footer', 'row muted', icon('user'), el('span', 'cut grow', state.nick),
    tool('exit', '解除绑定', () => post('logout')));
  app.replaceChildren(header(), list, footer);
  drawList();
  list.scrollTop = scroll;
  if (focused && !changed) search.focus();
});
post('ready');
