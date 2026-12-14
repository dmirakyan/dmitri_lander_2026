import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {WritingProvenance, captureWritingResult, withWritingProvenance} from '../../worker/writing-provenance.mjs';

const source = {id:'ref', url:'https://x.com/writer/status/123', text:'Research summary.', original_content:null};
const draft = {id:'draft', status:'draft', notes:'Use the purchase example.', created_at:'2026-10-02T03:45:00Z'};
const workspace = () => Response.json({drafts:[{...draft}], sources:[structuredClone(source)]}, {headers:{'Cache-Control':'no-store'}});
const binding = fetch => ({WRITING_PROVENANCE:{idFromName:name=>name, get:()=>({fetch})}});

test('a checked source supplies verbatim text, while the draft, notes and creation date survive', async()=>{
  const env = binding(() => Response.json({
    'sources/ref':{url:source.url, text:'The original words.'},
    'drafts/draft':{model:'sample-model',source_ids:['ref']}
  }));
  const response = await withWritingProvenance(workspace(), env);
  const result = await response.json();
  assert.equal(result.sources[0].original_content.text, 'The original words.');
  assert.equal(result.sources[0].text, 'Research summary.');
  assert.deepEqual(result.drafts[0], {...draft,provenance:{model:'sample-model',source_ids:['ref']}});
  assert.equal(response.headers.get('Cache-Control'),'no-store');
});

test('a different status URL cannot supply a quote and an existing complete original is preserved', async()=>{
  const env = binding(() => Response.json({'sources/ref':{url:'https://x.com/writer/status/456',text:'Different tweet.'}}));
  const result = await (await withWritingProvenance(workspace(), env)).json();
  assert.equal(result.sources[0].original_content,null);
  const exact = {...source, original_content:{text:'Verified text.',text_status:'complete'}};
  const sameUrl = binding(()=>Response.json({'sources/ref':{url:source.url,text:'New text.'}}));
  const retained = await (await withWritingProvenance(Response.json({drafts:[],sources:[exact]}),sameUrl)).json();
  assert.deepEqual(retained.sources,[exact]);
});

test('missing metadata leaves the original workspace usable', async()=>{
  const env = binding(() => {throw new Error('Offline');});
  assert.deepEqual(await (await withWritingProvenance(workspace(),env)).json(),await workspace().json());
});

test('ordinary edits preserve provenance and only explicitly transcribed text is captured', async()=>{
  const saved=[];
  const env=binding((_url, init)=>{saved.push(JSON.parse(init.body)); return Response.json({saved:1});});
  const success=()=>Response.json({ok:true});
  await captureWritingResult(env,null,null,'/api/writing/draft',{id:'draft',text:'Edited'},success());
  await captureWritingResult(env,null,null,'/api/writing/source',source,success());
  await captureWritingResult(env,null,null,'/api/writing/source',{...source,source_text_kind:'verbatim',text:'Exact original'},success());
  assert.deepEqual(saved,[{sources:[{id:'x-123',url:source.url,text:'Exact original'}]}]);
});

test('source details open from a Source button instead of attaching inline to every draft card', () => {
  class FakeElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.className = '';
      this.textContent = '';
      this.attributes = {};
      this.classList = {
        add: (...names) => {
          const parts = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) parts.add(n);
          this.className = [...parts].join(' ');
        },
        contains: name => this.className.split(/\s+/).includes(name),
      };
    }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    getAttribute(k) { return this.attributes[k] ?? null; }
    append(...items) {
      for (const item of items) {
        if (typeof item === 'string') { this.textContent += item; continue; }
        item.parentNode = this;
        this.children.push(item);
      }
    }
    after(...items) {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      for (const item of items) item.parentNode = this.parentNode;
      this.parentNode.children.splice(idx + 1, 0, ...items);
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    replaceChildren(...items) {
      this.children = [];
      this.textContent = '';
      this.append(...items);
    }
    matches(sel) {
      if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
      if (sel === '.dialog-heading h2') return this.tagName === 'H2';
      return this.tagName.toLowerCase() === sel.toLowerCase();
    }
    querySelector(sel) {
      if (sel.startsWith(':scope > ')) {
        const sub = sel.slice(':scope > '.length);
        return this.children.find(c => c.matches(sub)) || null;
      }
      if (sel === '.dialog-heading h2') return this.querySelector('.dialog-heading')?.querySelector('h2') || null;
      if (sel === '.dialog-heading .close') return this.querySelector('.dialog-heading')?.querySelector('.close') || null;
      for (const c of this.children) {
        if (c.matches(sel)) return c;
        const hit = c.querySelector(sel);
        if (hit) return hit;
      }
      return null;
    }
    allText() {
      return [this.textContent, ...this.children.map(c => c.allText())].filter(Boolean).join(' ');
    }
  }

  const refDialog = new FakeElement('dialog');
  const headingWrap = new FakeElement('div');
  headingWrap.className = 'dialog-heading';
  const heading = new FakeElement('h2');
  heading.textContent = 'Reference';
  const closeBtn = new FakeElement('button');
  closeBtn.className = 'close';
  headingWrap.append(heading, closeBtn);
  const refPreview = new FakeElement('div');
  refDialog.append(headingWrap, refPreview);

  const elements = {
    'reference-dialog': refDialog,
    'reference-preview': refPreview,
    'draft-dialog': new FakeElement('dialog'),
    'approve-dialog': new FakeElement('dialog'),
  };
  const openedDialogs = [];
  const sampleSource = {
    id: 'src-1',
    kind: 'tweet',
    url: 'https://x.com/writer/status/123456',
    metrics: '{}',
    original_content: {text: 'Verbatim original tweet text.', text_status: 'complete', author: {handle: 'writer'}},
  };
  const withSource = {
    id: 'd-1',
    status: 'draft',
    text: 'Draft with a source.',
    source_id: 'src-1',
    created_at: '2026-12-11T12:00:00Z',
    provenance: {
      model: 'gemini-4-neon-high',
      written_at: '2026-12-11',
      basis: 'Inspired by the writer post.',
      prompt: {
        archetype: 'Deadpan Micro-Artifact',
        format: 'release note',
        system: 'Keep it light, dry, and under 220 chars.',
        writer: 'Turn the observation into a short release note.',
        reviewer: 'Reject clichés or anything that explains its own joke.'
      }
    },
  };
  const bareDraft = {
    id: 'd-2',
    status: 'draft',
    text: 'Standalone draft with no source.',
    created_at: '2026-12-11T12:00:00Z',
    provenance: {model: 'gemini-4-neon-high', written_at: '2026-12-11'},
  };

  const sandbox = {
    URL,
    Intl,
    Date,
    Number,
    Set,
    Map,
    Array,
    setTimeout,
    navigator: {clipboard: {writeText: async () => {}}},
    MutationObserver: class { observe() {} },
    document: {
      getElementById: id => elements[id] || null,
      createElement: tag => new FakeElement(tag),
    },
    json: value => { try { return JSON.parse(value || '{}'); } catch { return {}; } },
    showDialog: id => openedDialogs.push(id),
    render: () => {},
    state: {
      settings: {timezone: 'America/New_York'},
      drafts: [withSource, bareDraft],
      sources: [sampleSource],
      people: [],
      redraft_jobs: [],
    },
    originalSource: () => new FakeElement('div'),
    draftCard: d => {
      const card = new FakeElement('article');
      const top = new FakeElement('div');
      top.className = 'draft-top';
      if (d.source_id) {
        const oldRef = new FakeElement('button');
        oldRef.className = 'text-button reference-link';
        oldRef.textContent = 'Reference';
        top.append(oldRef);
      }
      const actions = new FakeElement('div');
      actions.className = 'draft-actions';
      card.append(top, actions);
      return card;
    },
  };

  const code = fs.readFileSync(new URL('../../assets/writing/provenance.js', import.meta.url), 'utf8');
  vm.runInNewContext(code, sandbox);

  const card1 = sandbox.draftCard(withSource);
  assert.equal(card1.querySelector('.writing-trail'), null, 'trail must not be attached inline to the draft card');
  assert.ok(card1.querySelector('.writing-byline'), 'compact date/model byline remains on the card');
  const sourceBtn = card1.querySelector('.writing-source-button');
  const promptBtn = card1.querySelector('.writing-prompt-button');
  assert.ok(sourceBtn, 'Source button should appear in the header');
  assert.equal(sourceBtn.textContent, 'Source');
  assert.ok(promptBtn, 'Prompt button should appear in the header when prompt is recorded');
  assert.equal(promptBtn.textContent, 'Prompt');

  sourceBtn.onclick();
  assert.deepEqual(openedDialogs, ['reference-dialog']);
  assert.equal(heading.textContent, 'Source');
  assert.ok(refPreview.querySelector('.writing-trail'), 'clicking Source renders the provenance trail in the dialog');
  const dialogText = refPreview.allText();
  assert.match(dialogText, /Inspired by the writer post\./);
  assert.match(dialogText, /Verbatim original tweet text\./);

  promptBtn.onclick();
  assert.deepEqual(openedDialogs, ['reference-dialog', 'reference-dialog']);
  assert.equal(heading.textContent, 'Prompt');
  const promptText = refPreview.allText();
  assert.match(promptText, /Deadpan Micro-Artifact/);
  assert.match(promptText, /Keep it light, dry, and under 220 chars\./);
  assert.match(promptText, /Turn the observation into a short release note\./);
  assert.match(promptText, /Reject clichés or anything that explains its own joke\./);

  const card2 = sandbox.draftCard(bareDraft);
  assert.equal(card2.querySelector('.writing-trail'), null);
  assert.equal(card2.querySelector('.writing-source-button'), null, 'bare drafts without source or notes should not get a dead Source button');
  assert.equal(card2.querySelector('.writing-prompt-button'), null, 'drafts without a prompt should not get a dead Prompt button');
});

test('WritingProvenance stores structured prompts and rejects invalid prompt fields', async () => {
  const map = new Map();
  const storage = {
    list: async () => map,
    get: async k => map.get(k),
    put: async (k, v) => map.set(k, v),
    transaction: async fn => fn({get: async k => map.get(k), put: async (k, v) => map.set(k, v)}),
  };
  const durable = new WritingProvenance({storage});
  const ok = await durable.fetch(new Request('https://writing.internal/records', {
    method: 'POST',
    body: JSON.stringify({
      drafts: [{
        id: 'd-prompt-1',
        model: 'gemini-4-neon-high',
        written_at: '2026-12-13T18:00:00-05:00',
        prompt: {archetype: 'One-Liner', format: 'observation', system: 'Sys', writer: 'Write it', reviewer: 'Review it'}
      }]
    })
  }));
  assert.equal(ok.status, 200);
  const stored = await (await durable.fetch(new Request('https://writing.internal/records'))).json();
  assert.equal(stored['drafts/d-prompt-1'].prompt.writer, 'Write it');

  const bad = await durable.fetch(new Request('https://writing.internal/records', {
    method: 'POST',
    body: JSON.stringify({drafts: [{id: 'd-prompt-2', prompt: {unknown: 'nope'}}]})
  }));
  assert.equal(bad.status, 400);

  const ver = await durable.fetch(new Request('https://writing.internal/records', {
    method: 'POST',
    body: JSON.stringify({
      prompt_versions: [
        {id: 'v1', title: 'Bare minimal', status: 'retired', created_at: '2026-12-13T19:55:00-05:00', summary: 'No style cues.', prompt: 'Rewrite a variant.'},
        {id: 'v2', title: 'Static + style', status: 'active', created_at: '2026-12-13T20:05:00-05:00', summary: 'Restored Dmitri voice.', prompt: 'Write a short variant in Dmitri voice.'}
      ]
    })
  }));
  assert.equal(ver.status, 200);
  const env = binding(() => durable.fetch(new Request('https://writing.internal/records')));
  const hydrated = await (await withWritingProvenance(workspace(), env)).json();
  assert.equal(hydrated.prompt_versions.length, 2);
  assert.equal(hydrated.prompt_versions[0].id, 'v2', 'newest prompt version appears first');
  assert.equal(hydrated.prompt_versions[1].id, 'v1');
});
