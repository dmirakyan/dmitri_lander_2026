import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.id = '';
    this.hidden = false;
    this.attributes = {};
    this.listeners = {};
    this.classList = {
      add: (...names) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        names.forEach(n => set.add(n));
        this.className = [...set].join(' ');
      },
      remove: (...names) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        names.forEach(n => set.delete(n));
        this.className = [...set].join(' ');
      },
      contains: name => this.className.split(/\s+/).includes(name),
    };
  }
  get nextSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    return idx >= 0 ? this.parentNode.children[idx + 1] || null : null;
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  append(...items) {
    for (const item of items) {
      if (typeof item === 'string') { this.textContent += item; continue; }
      if (item.parentNode) {
        const i = item.parentNode.children.indexOf(item);
        if (i >= 0) item.parentNode.children.splice(i, 1);
      }
      item.parentNode = this;
      this.children.push(item);
    }
  }
  insertBefore(node, ref) {
    const idx = this.children.indexOf(ref);
    node.parentNode = this;
    if (idx < 0) this.children.push(node);
    else this.children.splice(idx, 0, node);
  }
  before(...items) {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    for (const item of items) item.parentNode = this.parentNode;
    this.parentNode.children.splice(idx, 0, ...items);
  }
  after(...items) {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    for (const item of items) item.parentNode = this.parentNode;
    this.parentNode.children.splice(idx + 1, 0, ...items);
  }
  replaceChildren(...items) {
    this.children = [];
    this.textContent = '';
    this.append(...items);
  }
  matches(sel) {
    if (sel === 'button:not([type="button"])') return this.tagName === 'BUTTON' && this.attributes.type !== 'button';
    if (sel.startsWith('option[value="') && sel.endsWith('"]')) {
      return this.tagName === 'OPTION' && this.value === sel.slice('option[value="'.length, -2);
    }
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    if (sel.startsWith('[') && sel.endsWith(']')) return (sel.slice(1, -1)) in this.attributes;
    return this.tagName.toLowerCase() === sel.toLowerCase();
  }
  querySelector(sel) {
    for (const c of this.children) {
      if (c.matches(sel)) return c;
      const hit = c.querySelector(sel);
      if (hit) return hit;
    }
    return null;
  }
}

test('approve dialog adds next-available-slot front option and submits shift_queue payload', () => {
  const byIdMap = new Map();
  const reg = (id, tag = 'div') => {
    const n = new FakeNode(tag);
    n.id = id;
    byIdMap.set(id, n);
    return n;
  };

  const styleLink = reg('writing-review-styles', 'link');
  styleLink.media = '(max-width: 760px)';
  const feed = reg('drafts-view', 'section');
  const heading = new FakeNode('div'); heading.className = 'feed-heading';
  const toolbar = new FakeNode('div'); toolbar.className = 'feed-toolbar';
  feed.append(heading, toolbar);
  const queueParent = new FakeNode('div');
  const queueNew = reg('queue-new', 'button');
  queueParent.append(queueNew);

  reg('feed-collection', 'select').value = 'all';
  reg('writer-filter', 'select').value = '';
  reg('feed-sort', 'select').value = 'mixed';
  reg('feed-search', 'input').value = '';
  reg('selection-count', 'span');
  reg('draft-count', 'span').textContent = '3';
  reg('message', 'p');
  reg('queue', 'div');

  const dialog = reg('approve-dialog', 'dialog');
  const form = reg('approve-form', 'form');
  dialog.append(form);
  const dHeading = new FakeNode('div'); dHeading.className = 'dialog-heading';
  dHeading.append(new FakeNode('h2'));
  const approveId = reg('approve-id', 'input');
  approveId.value = 'draft-42';
  const placement = reg('placement', 'select');
  const optNext = new FakeNode('option'); optNext.value = 'next'; optNext.textContent = 'Next free slot';
  const optExact = new FakeNode('option'); optExact.value = 'exact'; optExact.textContent = 'Choose date & time';
  placement.append(optNext, optExact);
  placement.value = 'next';
  const exactTime = reg('exact-time', 'input');
  exactTime.value = '2026-12-24T10:30';
  const confirm = new FakeNode('button');
  form.append(dHeading, approveId, placement, exactTime, confirm);

  let registered = null;
  const ctx = {
    document: {
      getElementById: id => byIdMap.get(id) || null,
      createElement: tag => new FakeNode(tag),
      querySelector: () => null,
    },
    window: {
      matchMedia: () => ({matches: false, addEventListener() {}}),
    },
    MutationObserver: class { observe() {} },
    CSS: { escape: s => s },
    submit(id, action, getData, dialogId) {
      registered = {id, action, getData, dialogId};
    },
    setTimeout,
    clearTimeout,
  };

  const src = fs.readFileSync(new URL('../../assets/writing/review.js', import.meta.url), 'utf8');
  vm.runInNewContext(src, ctx);

  const values = placement.children.map(o => o.value);
  assert.deepEqual(values, ['next', 'front', 'exact']);
  assert.equal(placement.children[1].textContent, 'Next available slot — push the rest back');
  assert.ok(registered);
  assert.equal(registered.id, 'approve-form');
  assert.equal(registered.action, 'approve');
  assert.equal(registered.dialogId, 'approve-dialog');

  placement.value = 'front';
  assert.deepEqual({...registered.getData()}, {id: 'draft-42', placement: 'front', shift_queue: true});

  placement.value = 'next';
  assert.deepEqual({...registered.getData()}, {id: 'draft-42', local_time: undefined});

  placement.value = 'exact';
  assert.deepEqual({...registered.getData()}, {id: 'draft-42', local_time: '2026-12-24T10:30'});
});
