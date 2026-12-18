'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pasteDescription } = require('../media/richtext');

function paste(formats, files = [], accepted = true) {
  const inserted = [];
  const event = {
    clipboardData: { files, getData: key => formats[key] || '' },
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; }
  };
  pasteDescription(event, value => { inserted.push(value); return accepted; });
  return { prevented: event.defaultPrevented, inserted };
}

test('plain text keeps native paste, including multiline code and literal HTML', () => {
  for (const text of ['复制的中文', 'a = 1;\nif (a < 2) return;', '<b>文本</b>']) {
    assert.deepEqual(paste({ 'text/plain': text }), { prevented: false, inserted: [] });
  }
});

test('files still go to the uploader even with clipboard text and HTML', () => {
  assert.deepEqual(paste({ 'text/plain': 'a.png', 'text/html': '<img src="file:///a.png">' }, [{}]),
    { prevented: false, inserted: [] });
});

test('formatted paste uses the sanitized insertion path once', () => {
  const html = '<p><strong>标题</strong></p>';
  assert.deepEqual(paste({ 'text/plain': '标题', 'text/html': html }), { prevented: true, inserted: [html] });
});

test('unusable HTML falls back to escaped text with preserved line breaks', () => {
  const html = '<meta charset="utf-8"><!--StartFragment--><!--EndFragment-->';
  const text = '甲 & 乙\r\n<img src="bad">\n尾行';
  assert.deepEqual(paste({ 'text/plain': text, 'text/html': html }, [], false), {
    prevented: true, inserted: [html, '甲 &amp; 乙<br>&lt;img src="bad"&gt;<br>尾行']
  });
});
