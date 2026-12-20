'use strict';

const labels = {
  title: '标题', description: '详细描述', priority_label: '优先级', severity: '严重程度',
  current_owner: '处理人', module: '模块', deadline: '解决期限', resolution: '解决方法',
  remarks: '备注', te: '测试人员', de: '开发人员', auditer: '审核人', confirmer: '验证人',
  fixer: '修复人', closer: '关闭人', begin: '预计开始', due: '预计结束', cc: '抄送人', participator: '参与人',
  iteration_id: '迭代 ID', version_report: '发现版本', version_fix: '合入版本', bugtype: '缺陷类型',
  frequency: '重现规律', label: '标签', feature: '特性'
};
const common = ['title', 'description', 'current_owner', 'priority_label', 'severity', 'module', 'deadline'];
const people = new Set(['current_owner', 'te', 'de', 'auditer', 'confirmer', 'fixer', 'closer', 'cc', 'participator']);
const severity = { fatal: '致命', serious: '严重', normal: '一般', prompt: '提示', advice: '建议' };
const priority = { urgent: '紧急', high: '高', medium: '中', low: '低', insignificant: '无关紧要' };
const protectedKeys = new Set(['id', 'workspace_id', 'status', 'v_status', 'reporter', 'current_user',
  'lastmodify', 'access_token', 'template_id', 'keep_owner', 'created', 'modified']);

function entries(input) {
  if (!input || typeof input !== 'object') return [];
  if (input.StepNext || input.FieldName || input.Type) return [input];
  return Object.values(input);
}

function transitions(data) {
  // Different API versions group the rules by name, by state or in a flat array.
  const rules = [];
  function visit(obj) {
    if (obj?.StepPrevious && obj.StepNext) {
      rules.push({
        from: obj.StepPrevious, to: obj.StepNext,
        fields: entries(obj.Appendfield).sort((a, b) => Number(a.Sort) - Number(b.Sort))
      });
    } else if (obj && typeof obj === 'object') Object.values(obj).forEach(visit);
  }
  visit(data);
  return rules;
}

function optionsFor(key, meta) {
  const options = meta?.options;
  const values = Object.entries(options || {}).flatMap(([k, v]) => {
    if (v && typeof v === 'object') {
      if (v.value == null) return [];
      return [[String(v.value), String(v.label ?? v.value)]];
    }
    return v ? [[Array.isArray(options) ? String(v) : k, String(v)]] : [];
  });
  if (key === 'priority_label') return values.map(([, label]) => [label, label]);
  if (key === 'severity' && !values.length) return Object.entries(severity);
  return values;
}

function priorityName(bug, fields) {
  return bug.priority_label || fields?.priority?.options?.[bug.priority] || priority[bug.priority] || bug.priority || '';
}

// TAPD long IDs contain a two-digit prefix, the workspace ID and a zero-padded
// nine-digit work item number. Keep the original string for all API requests.
function shortBugId(id) {
  const value = String(id);
  return /^\d{19}$/.test(value) ? value.slice(-9).replace(/^0+(?=\d)/, '') : value;
}

function bugSummary(bug, fields) {
  return {
    id: bug.id, shortId: shortBugId(bug.id), title: bug.title || '未命名缺陷', status: bug.status,
    owner: bug.current_owner || '', priority: priorityName(bug, fields),
    severity: fields?.severity?.options?.[bug.severity] || severity[bug.severity] || bug.severity,
    modified: bug.modified, reporter: bug.reporter, module: bug.module
  };
}

function fieldSpec(key, fields, bug, rule, nick, accepting) {
  const meta = fields[key] || (key === 'priority_label' && fields.priority) || {};
  const user = people.has(key) || meta.html_type === 'user_chooser';
  const type = user ? 'person' : ['description', 'remarks'].includes(key) || /text_area|textarea|rich_edit/.test(meta.html_type)
    ? 'textarea' : ['begin', 'due', 'deadline'].includes(key) || meta.html_type === 'dateinput' ? 'date' : 'text';
  const original = String(key === 'priority_label' ? priorityName(bug, fields) : bug[key] ?? '');
  const defaults = entries(rule?.DefaultValue)[0];
  let value = original;
  if (defaults?.Type === 'record_value') value = bug[defaults.Field] || original;
  if (defaults?.Type === 'default_value') value = defaults.Value || original;
  if (accepting && (key === 'current_owner' || key === 'de')) value = nick;
  return {
    key, label: meta.label || labels[key] || key, type, original, value: String(value),
    required: key === 'title' || ['yes', '1', 'true'].includes(String(rule?.Notnull).toLowerCase()),
    options: optionsFor(key, meta)
  };
}

function buildForm({ mode, bug = {}, fields = {}, rules, names, nick }, target) {
  const creating = mode === 'create';
  const flowing = mode === 'accept' || mode === 'flow';
  const transferring = mode === 'transfer';
  const paths = rules.filter(r => r.from === bug.status && r.to !== r.from);
  const accept = paths.find(r => r.to === 'in_progress') ||
    paths.find(r => /^(接受|已接受|接受处理|接受\/处理|处理中)$/.test(names[r.to]));
  if (mode === 'accept' && !accept) throw new Error('当前状态没有可识别的接受路径，请使用「流转」选择项目状态。');
  const rule = creating ? rules.find(r => r.from === 'start') :
    mode === 'accept' ? accept : flowing ? paths.find(r => r.to === target) : undefined;
  if (flowing && !rule) throw new Error('项目工作流不允许此流转，请刷新缺陷后重试。');

  const specs = new Map();
  function add(key, config) {
    if (key === 'priority') key = 'priority_label';
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key) || protectedKeys.has(key) || key.startsWith('is_')) return;
    specs.set(key, fieldSpec(key, fields, bug, config, nick, mode === 'accept'));
  }
  for (const key of flowing || transferring ? ['current_owner'] : common) add(key);
  if (transferring) specs.get('current_owner').required = true;
  for (const field of rule?.fields || []) if (field.FieldName) add(field.FieldName, field);
  if (mode === 'flow' && (rule.to === 'resolved' || names?.[rule.to]?.trim() === '已解决') && bug.reporter?.trim()) {
    const owner = specs.get('current_owner');
    owner.value = bug.reporter.trim();
    owner.defaultsToReporter = true;
  }
  if (flowing && rule.to === 'resolved' && !specs.has('resolution')) add('resolution');
  if (mode === 'flow') {
    // A workflow may omit the description or give it a default. Always start
    // from the actual bug, retaining any required-field flag from the rule.
    if (!specs.has('description')) add('description');
    const description = specs.get('description');
    description.value = description.original;
  }
  if (!flowing && !transferring) {
    for (const key of new Set([...Object.keys(labels), ...Object.keys(fields).filter(k => /^custom_(plan_)?field_/.test(k))])) {
      if (!specs.has(key) && (fields[key] || key === 'cc')) {
        add(key);
        if (specs.has(key)) specs.get(key).extra = true;
      }
    }
  }
  return { fields: [...specs.values()], to: flowing ? rule.to : undefined };
}

function changesFor(model, target, values) {
  const { bug, nick, mode } = model;
  const { fields, to } = buildForm(model, target);
  const changes = {};
  const creating = mode === 'create';
  for (const field of fields) {
    const { key, required, original } = field;
    const value = Object.hasOwn(values, key) ? values[key] : field.value;
    if (typeof value !== 'string' || (required && !value.trim())) throw new Error(`请填写「${field.label}」。`);
    if (creating ? !value : value === original && !(to && (required || key === 'current_owner'))) continue;
    changes[key] = key === 'title' ? value.trim() : value;
  }
  if (creating) {
    return { ...changes, reporter: nick, is_apply_template_default_value: '1', is_validate_template_required_fields: '1' };
  }
  if (to) {
    Object.assign(changes, {
      status: to, is_validate_workflow_transition: '1', is_validate_workflow_condition: '1',
      is_validate_workflow_required_fields: '1', is_validate_workflow_access: '1'
    });
    if (mode === 'accept') changes.current_owner = nick;
  }
  if (!Object.keys(changes).length) throw new Error('没有需要保存的修改。');
  if (!Object.hasOwn(changes, 'current_owner') && !to) changes.keep_owner = '1';
  return { ...changes, current_user: nick, id: bug.id };
}

module.exports = { transitions, buildForm, changesFor, bugSummary, shortBugId };
