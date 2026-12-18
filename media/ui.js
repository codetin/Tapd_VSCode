'use strict';

const vscode = acquireVsCodeApi();
const app = document.querySelector('#app');
const post = (type, params = {}) => vscode.postMessage({ type, ...params });

function el(tag, className = '', ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter(c => c != null));
  return node;
}

const paths = {
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  bug: 'M6 10a6 6 0 0 1 12 0v5a6 6 0 0 1-12 0zM8.5 5 6 2.5M15.5 5 18 2.5M6 10h12M2 7l4 3m12 0 4-3M2 14h4m12 0h4M3 21l4-3m10 0 4 3M9.5 15l1.8 1.8 3.4-3.6',
  copy: 'M9 9h11v12H9zM15 6V3H4v12h2', add: 'M12 5v14M5 12h14',
  exit: 'M10 4H4v16h6M10 12h11M16 7l5 5-5 5', open: 'M10 5H4v15h15v-6M14 4h6v6M20 4l-10 10',
  next: 'm9 5 7 7-7 7', back: 'm10 5-7 7 7 7M4 12h17', search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21a8 7 0 0 1 16 0',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  edit: 'm4 16 12-12 4 4L8 20l-5 1zM14 6l4 4M13 21h8', accept: 'm4 12 5 5L20 6',
  flow: 'M3 7h17l-4-4m4 4-4 4M21 17H4l4 4m-4-4 4-4',
  refresh: 'M20 4v6h-6M4 20v-6h6M5 8a8 8 0 0 1 15 2M4 14a8 8 0 0 0 15 2',
  key: 'M12 8a6 6 0 1 1 4 5.7L13 17h-3v3H4v-4l8.5-8M17 6.5l1 1',
  flag: 'M5 22V3c5-4 9 4 15 0v10c-6 4-10-4-15 0'
};

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}

function button(text, action, className = '', glyph) {
  const node = el('button', className, glyph ? icon(glyph) : null, text);
  node.type = 'button';
  node.onclick = action;
  return node;
}

function tool(glyph, label, action) {
  const node = button('', action, 'tool', glyph);
  node.title = label;
  node.setAttribute('aria-label', label);
  return node;
}

function copyId(id, action) {
  const node = button(id, action, 'id', 'copy');
  node.title = '复制缺陷 ID';
  return node;
}

function choice(label, options, value, onchange) {
  const node = el('select');
  node.setAttribute('aria-label', label);
  for (const [key, text] of options) node.add(new Option(text, key));
  node.value = value;
  node.onchange = () => onchange(node.value);
  return node;
}
