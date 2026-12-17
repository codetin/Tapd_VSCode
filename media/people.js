'use strict';

let directory, loadingMembers = false, refreshPicker;

function receiveMembers(message) {
  loadingMembers = false;
  directory = message;
  refreshPicker?.();
}

// A TAPD people field can contain multiple nicknames. Edit only the name at the caret.
function memberToken(value, start, end) {
  const text = value.replaceAll('；', ';');
  const from = text.slice(0, start).lastIndexOf(';') + 1;
  const next = text.indexOf(';', end);
  const to = next < 0 ? text.length : next;
  return { from, to, query: text.slice(from, to).trim().toLowerCase() };
}

function matchingMembers(items, query) {
  if (!query) return items;
  const exact = [], prefix = [], other = [];
  for (const item of items) {
    const name = item.name.toLowerCase(), nick = item.nick.toLowerCase();
    if (name === query || nick === query) exact.push(item);
    else if (name.startsWith(query) || nick.startsWith(query)) prefix.push(item);
    else if (name.includes(query) || nick.includes(query)) other.push(item);
  }
  return exact.concat(prefix, other);
}

function enableMemberPicker(input) {
  const wrapper = el('div', 'memberPicker');
  const heading = el('div', 'memberHeading muted');
  heading.setAttribute('aria-live', 'polite');
  const list = el('div', 'memberList');
  list.id = input.id + '-members';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '成员');
  const popup = el('div', 'memberPopup', heading, list);
  popup.hidden = true;
  const toggle = tool('next', '选择成员', () => {
    if (!popup.hidden) close();
    else if (document.activeElement === input) show(false);
    else input.focus();
  });
  toggle.tabIndex = -1;
  input.replaceWith(wrapper);
  wrapper.append(input, toggle, popup);
  input.autocomplete = 'off';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id);
  input.setAttribute('aria-expanded', 'false');

  let matches = [], active = -1, filtering = false;

  function close() {
    popup.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    refreshPicker = undefined;
    matches = [];
    list.replaceChildren();
  }

  function token() {
    return memberToken(input.value, input.selectionStart, input.selectionEnd);
  }

  function select(nick) {
    const { from, to } = token();
    input.value = input.value.replaceAll('；', ';');
    input.setRangeText(nick, from, to, 'end');
    close();
  }

  // Search the whole directory, but only create more DOM nodes as the list scrolls.
  function appendRows() {
    const end = Math.min(list.childElementCount + 60, matches.length);
    for (let i = list.childElementCount; i < end; i++) {
      const { nick, name } = matches[i];
      const row = el('div', 'row memberOption', el('span', 'cut grow', name || nick),
        name && name !== nick ? el('span', 'cut muted', nick) : null);
      row.id = list.id + '-' + i;
      row.title = name && name !== nick ? name + ' · ' + nick : nick;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      row.setAttribute('aria-posinset', i + 1);
      row.setAttribute('aria-setsize', matches.length);
      row.onclick = () => select(nick);
      list.append(row);
    }
  }

  function highlight(index) {
    list.children[active]?.setAttribute('aria-selected', 'false');
    if (index === list.childElementCount) appendRows();
    const row = list.children[index];
    active = index;
    row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
  }

  function render() {
    active = -1;
    input.removeAttribute('aria-activedescendant');
    list.replaceChildren();
    list.scrollTop = 0;
    const query = filtering ? token().query : '';
    matches = matchingMembers(directory?.items || [], query);
    if (loadingMembers) heading.textContent = '正在加载组织成员…';
    else if (!directory?.items) heading.textContent = '名单加载失败，可手动输入昵称或重新展开重试';
    else {
      const scope = directory.scope === 'company' ? '组织成员' : '组织名单不可用，仅显示项目成员';
      heading.textContent = scope + ' · ' + (matches.length ? matches.length + ' 人' : '没有匹配的成员');
      appendRows();
      if (query && matches.length) highlight(0);
    }
  }

  function show(filter) {
    filtering = filter;
    if (popup.hidden) {
      const { top, bottom } = input.getBoundingClientRect();
      popup.classList.toggle('above', innerHeight - bottom < 270 && top > innerHeight - bottom);
      popup.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      refreshPicker = render;
      if (!loadingMembers && !(directory?.expires > Date.now())) {
        directory = undefined;
        loadingMembers = true;
        post('members');
      }
    }
    render();
  }

  list.onscroll = () => {
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 60) appendRows();
  };
  // Keep the caret and selection intact when clicking a candidate or the arrow.
  toggle.onmousedown = popup.onmousedown = event => event.preventDefault();
  input.onfocus = () => {
    if (/^[^;；]+[;；]?$/.test(input.value)) input.select();
    show(false);
  };
  input.onclick = () => { if (popup.hidden) show(false); };
  input.onblur = close;
  input.oninput = () => show(true);
  input.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (popup.hidden) show(false);
      if (matches.length) {
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        highlight(Math.min(matches.length - 1, Math.max(0, active + delta)));
      }
    } else if (!popup.hidden && (event.key === 'Escape' || event.key === 'Enter')) {
      event.preventDefault();
      if (event.key === 'Enter' && active >= 0) select(matches[active].nick);
      else close();
    }
  };
}

if (typeof module !== 'undefined') module.exports = { memberToken, matchingMembers };
