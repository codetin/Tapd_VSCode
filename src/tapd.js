'use strict';

const PAGE_SIZE = 200;
const MEMBER_TTL = 5 * 60 * 1000;
const LIST_FIELDS = 'id,title,status,current_owner,priority,priority_label,severity,modified,reporter,module';
const TOKEN_URL = 'https://www.tapd.cn/personal_settings/index?tab=personal_token';

class TapdError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function parseResponse(body) {
  return JSON.parse(body, (key, value, context) => {
    // Most IDs arrive quoted. Newer JS engines also expose the original numeric literal.
    if (typeof value === 'number' && /(^|_)id$/.test(key)) {
      if (Number.isSafeInteger(value)) return String(value);
      if (/^\d+$/.test(context?.source)) return context.source;
      throw new TapdError('TAPD 返回了无法精确读取的长 ID，请升级 VS Code。');
    }
    return value;
  });
}

function idOf(item) {
  const id = String(item?.id ?? '');
  if (!/^\d+$/.test(id)) throw new TapdError('TAPD 返回的数据缺少有效 ID。');
  return id;
}

function rows(data, key) {
  if (!data) return [];
  if (!Array.isArray(data)) throw new TapdError(`无法识别 TAPD 的 ${key} 列表。`);
  return data.map(entry => {
    const item = entry[key] ?? entry;
    return { ...item, id: idOf(item) };
  });
}

function statusNames(data) {
  if (!data || Array.isArray(data)) return {};
  return Object.fromEntries(Object.entries(data).filter(([, name]) => typeof name === 'string'));
}

class Tapd {
  constructor(token, request = fetch) {
    this.token = token;
    this.request = request;
    this.abort = new AbortController();
    this.directories = new Map();
  }

  dispose() {
    this.abort.abort();
    this.directories.clear();
  }

  async call(path, params = {}, method = 'GET', signal = this.abort.signal) {
    const url = new URL('https://api.tapd.cn/' + path);
    const multipart = params instanceof FormData;
    const body = multipart ? params : new URLSearchParams(params);
    const headers = { Authorization: 'Bearer ' + this.token, Accept: 'application/json' };
    if (method === 'GET') url.search = body.toString();
    else if (!multipart) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    const timeout = AbortSignal.timeout(path === 'files/upload_attachment' ? 120000 : 25000);
    let response, payload;
    try {
      response = await this.request(url, {
        method, headers, redirect: 'error',
        body: method === 'POST' ? body : undefined,
        signal: AbortSignal.any([timeout, signal, this.abort.signal])
      });
      payload = parseResponse(await response.text());
    } catch (error) {
      if (error instanceof TapdError) throw error;
      if (signal.aborted || this.abort.signal.aborted) throw new TapdError('请求已取消。');
      const reason = timeout.aborted ? '请求超时' : response ? '响应格式异常' : '网络连接失败';
      const hint = path === 'files/upload_attachment' ? '附件上传结果未知，请先在 TAPD 核对附件再重试。' :
        multipart ? '图片上传结果未知，缺陷尚未提交。' :
        method === 'POST' ? '提交结果未知，请刷新确认后再操作。' : '请检查网络或稍后重试。';
      throw new TapdError(`TAPD ${reason}${response ? ' (HTTP ' + response.status + ')' : ''}。${hint}`, response?.status);
    }
    if (!response.ok || Number(payload?.status) !== 1) {
      const info = String(payload?.info || payload?.message || '请检查访问权限和请求参数')
        .replaceAll(this.token, '***').slice(0, 450);
      const code = response.ok ? payload?.status : response.status;
      throw new TapdError(`TAPD (${code}) ${info}`, code);
    }
    return payload.data;
  }

  async profile() {
    const data = await this.call('users/info');
    const user = data?.User || data;
    if (!user?.nick) throw new TapdError('无法识别当前账号，请检查个人令牌。', 'MISSING_NICK');
    return { id: String(user.id ?? ''), nick: user.nick, company: user.company_id ? String(user.company_id) : '' };
  }

  async projects({ nick, company }) {
    const params = { nick };
    if (company) params.company_id = company;
    const data = await this.call('workspaces/user_participant_projects', params);
    return rows(data, 'Workspace').filter(p => p.category !== 'organization')
      .map(({ id, name, status, company_id }) => ({
        id, name: name || id, status, company: String(company_id || company || '')
      }));
  }

  async members(project) {
    // Older project listings may omit the company ID. Resolve it only on first use.
    try {
      if (!project.company) {
        const info = await this.call('workspaces/get_workspace_info', { workspace_id: project.id });
        project.company = String((info?.Workspace ?? info)?.company_id || '');
      }
      if (project.company) {
        return { scope: 'company', ...await this.directory(project.company) };
      }
    } catch (error) {
      if (this.abort.signal.aborted) throw error;
      // A token may have project access but no company directory permission.
    }
    return { scope: 'project', ...await this.directory(project.id) };
  }

  async directory(workspace_id) {
    const cached = this.directories.get(workspace_id);
    if (cached?.expires > Date.now()) return cached.request;
    const expires = Date.now() + MEMBER_TTL;
    const request = this.call('workspaces/users', { workspace_id, fields: 'user,name' }).then(data => {
      const members = new Map();
      for (const entry of Array.isArray(data) ? data : []) {
        const member = entry?.UserWorkspace ?? entry;
        if (typeof member?.user !== 'string') continue;
        const nick = member.user.trim();
        const name = typeof member.name === 'string' ? member.name.trim() : '';
        if (nick && (name || !members.has(nick))) members.set(nick, { nick, name });
      }
      if (!members.size) throw new TapdError('无法获取成员名单。');
      const collator = new Intl.Collator('zh-CN', { numeric: true });
      const items = [...members.values()].sort((a, b) =>
        collator.compare(a.name || a.nick, b.name || b.nick) || collator.compare(a.nick, b.nick));
      return { items, expires };
    });
    // Share concurrent requests across editors, but allow a failed lookup to be retried.
    this.directories.set(workspace_id, { request, expires });
    try {
      return await request;
    } catch (error) {
      this.directories.delete(workspace_id);
      throw error;
    }
  }

  async workflow(workspace_id, signal) {
    const params = { workspace_id, system: 'bug' };
    const get = path => this.call(path, params, 'GET', signal);
    const [ends, names] = await Promise.all([
      get('workflows/last_steps'),
      get('workflows/status_map').catch(() => ({}))
    ]);
    const last = Object.keys(statusNames(ends));
    if (!last.length) throw new TapdError('无法确定工作流结束状态，请检查项目的工作流配置和读取权限。');
    return { last, names: statusNames(names) };
  }

  async *openBugs(workspace_id, { last }, signal) {
    const params = { workspace_id, fields: LIST_FIELDS, order: 'id desc', limit: String(PAGE_SIZE) };
    // TAPD supports a single <> comparison. Filter multiple terminal states locally.
    if (last.length === 1) params.status = '<>' + last[0];
    const seen = new Set();
    for (let page = 1; ; page++) {
      const data = await this.call('bugs', { ...params, page: String(page) }, 'GET', signal);
      const all = rows(data, 'Bug');
      const before = seen.size;
      const open = [];
      for (const bug of all) {
        if (seen.has(bug.id)) continue;
        seen.add(bug.id);
        if (!bug.status) throw new TapdError('缺陷缺少状态，无法确认是否开放。');
        if (!last.includes(bug.status)) open.push(bug);
      }
      if (before === seen.size && all.length === PAGE_SIZE) {
        throw new TapdError('TAPD 重复返回相同的分页，请刷新列表。');
      }
      yield open;
      if (all.length < PAGE_SIZE) break;
    }
  }

  async detail(workspace_id, id) {
    const data = await this.call('bugs', { workspace_id, id });
    const bug = rows(data, 'Bug').find(b => b.id === id);
    if (!bug) throw new TapdError('缺陷已删除或无权查看，请刷新列表。');
    return bug;
  }

  async comments(workspace_id, entry_id, signal, commentId) {
    const params = { workspace_id, entry_id, entry_type: 'bug|bug_remark', limit: '200', order: 'created asc' };
    if (commentId) params.id = commentId;
    const comments = [];
    const seen = new Set();
    for (let page = 1; ; page++) {
      const data = await this.call('comments', { ...params, page: String(page) }, 'GET', signal);
      const batch = rows(data, 'Comment');
      const before = seen.size;
      for (const comment of batch) {
        if (seen.has(comment.id)) continue;
        seen.add(comment.id);
        if ((!commentId || comment.id === commentId) &&
            String(comment.workspace_id ?? workspace_id) === String(workspace_id) &&
            String(comment.entry_id ?? entry_id) === String(entry_id)) comments.push(comment);
      }
      if (before === seen.size && batch.length === 200) {
        throw new TapdError('TAPD 重复返回相同的评论分页，请刷新详情。');
      }
      if (commentId || batch.length < 200) break;
    }
    return comments;
  }

  fields(workspace_id) {
    return this.call('bugs/get_fields_info', { workspace_id });
  }

  transitions(workspace_id) {
    return this.call('workflows/all_transitions', { workspace_id, system: 'bug' });
  }

  async save(workspace_id, changes) {
    const data = await this.call('bugs', { ...changes, workspace_id }, 'POST');
    const bug = data?.Bug ?? data?.[0]?.Bug;
    if (!bug?.id) throw new TapdError('TAPD 已受理请求但未返回缺陷 ID，请先刷新列表确认。');
    return { ...bug, id: idOf(bug) };
  }

  async addComment(workspace_id, entry_id, description, author) {
    const data = await this.call('comments', {
      workspace_id, entry_type: 'bug', entry_id, description, author
    }, 'POST');
    const comment = data?.Comment ?? data?.[0]?.Comment;
    if (!comment?.id) throw new TapdError('TAPD 已受理评论但未返回评论 ID，请刷新详情确认。');
    return { ...comment, id: idOf(comment) };
  }

  async updateComment(workspace_id, id, description) {
    // Let TAPD record the authenticated caller as the modifier.
    const data = await this.call('comments', { workspace_id, id, description }, 'POST');
    const comment = data?.Comment ?? data?.[0]?.Comment ?? data;
    if (String(comment?.id) !== id) throw new TapdError('TAPD 返回的评论 ID 不一致，请刷新详情确认。');
    return { ...comment, id };
  }
}

module.exports = { Tapd, TapdError, TOKEN_URL, parseResponse };
