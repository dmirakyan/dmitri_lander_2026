(() => {
  if (typeof draftCard !== 'function' || typeof originalSource !== 'function') return;
  const byId = id => document.getElementById(id);
  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  let indexed, drafts, sources, jobs, dateFormat;
  function indexWorkspace() {
    if (indexed === state) return;
    indexed = state;
    drafts = new Map(state.drafts.map(d => [d.id, d]));
    sources = new Map(state.sources.map(s => [s.id, s]));
    jobs = new Map((state.redraft_jobs || []).map(j => [j.id, j]));
    dateFormat = new Intl.DateTimeFormat('en-US', {
      timeZone: state.settings.timezone, month: 'short', day: 'numeric', year: 'numeric'
    });
  }
  function date(value) {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) value += 'T12:00:00Z';
    return Number.isFinite(Date.parse(value)) ? dateFormat.format(new Date(value)) : '';
  }
  function byline(draft) {
    const line = node('div', '', 'writing-byline');
    const written = draft.provenance?.written_at || draft.created_at;
    const label = draft.provenance?.written_at ? 'Written ' : 'First saved ';
    const time = node('time', date(written) ? label + date(written) : 'Writing date unavailable');
    if (date(written)) time.dateTime = written;
    const model = draft.provenance?.model || draft.writing_model;
    const family = draft.provenance?.model_family;
    line.append(time, node('span', model ? 'Model · ' + model : family ? 'Model · ' + family + ' (version not recorded)' : 'Model not recorded'));
    return line;
  }
  function quote(text, label) {
    const box = node('div', '', 'writing-quote');
    const block = node('blockquote', text);
    box.append(block);
    const limit = 320;
    if (text.length <= limit) return box;
    const prefix = text.slice(0, limit).replace(/\s+\S*$/, '').trimEnd() || text.slice(0, limit);
    block.textContent = prefix + '…';
    const toggle = node('button', 'Read full ' + label, 'text-button writing-expand');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.onclick = () => {
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(open));
      block.textContent = open ? text : prefix + '…';
      toggle.textContent = open ? 'Show less' : 'Read full ' + label;
    };
    box.append(toggle);
    return box;
  }
  function publicLink(label, value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password) return node('span', label);
      const link = node('a', label);
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      return link;
    } catch { return node('span', label); }
  }
  function sourceEntry(container, label, text, url, author, published, type) {
    const entry = node('div', '', 'writing-source');
    const header = node('div', '', 'writing-source-heading');
    header.append(node('strong', label));
    if (url) header.append(publicLink(author || 'Open original ↗', url));
    else if (author) header.append(node('span', author));
    if (date(published)) header.append(node('span', date(published)));
    entry.append(header);
    if (text) entry.append(quote(text, type));
    container.append(entry);
  }
  function sourceEntries(container, source, seen) {
    const metrics = json(source.metrics);
    const emit = (label, text, url, author, at, type, id) => {
      const postId = typeof url === 'string' && url.match(/^https:\/\/(?:www\.)?(?:x|twitter)\.com\/\w+\/status\/(\d+)(?:[/?#]|$)/i)?.[1];
      const key = id || (postId ? 'tweet:' + postId : url || source.id);
      if (seen.has(key)) return;
      seen.add(key);
      sourceEntry(container, label, text, url, author, at, type);
    };
    if (source.kind === 'pattern' && Array.isArray(metrics.examples) && metrics.examples.length) {
      for (const e of metrics.examples) {
        if (e.text) emit('Source tweet', e.text, e.url, e.handle ? '@' + e.handle.replace(/^@/, '') : '', e.posted_at, 'tweet');
      }
      return;
    }
    const original = source.original_content;
    if (source.kind === 'tweet') {
      const handle = original?.author?.handle || state.people.find(p => p.id === source.person_id)?.handle;
      emit(original?.text ? (original.text_status === 'partial' ? 'Source tweet excerpt' : 'Source tweet') : 'Original tweet',
        original?.text, source.url, handle ? '@' + handle : '', original?.posted_at || metrics.posted_at, 'tweet');
      if (!original?.text && source.text) sourceEntry(container, 'Saved source note', source.text, '', '', '', 'note');
      for (const [key, label] of [['quoted_post', 'Quoted tweet'], ['parent_post', 'In reply to']]) {
        const item = original?.[key];
        if (item?.text) emit(label, item.text, item.id ? 'https://x.com/i/status/' + item.id : '', item.author?.handle ? '@' + item.author.handle : '', item.posted_at, 'tweet', key + ':' + (item.id || source.id));
      }
    } else if (source.kind === 'imessage') {
      emit('Source message', original?.text || source.text, '', '', metrics.posted_at, 'message');
    } else if (source.kind === 'essay') {
      emit(original?.text ? 'Source essay' : source.excerpt ? 'Saved essay excerpt' : 'Original essay', original?.text || source.excerpt,
        source.url, source.title, '', 'passage');
      if (!original?.text && !source.excerpt && source.text) sourceEntry(container, 'Saved source note', source.text, '', '', '', 'note');
    } else {
      emit('Source summary', source.text, source.url, metrics.outlet || source.title, metrics.published_at, 'summary');
    }
  }
  function trailData(draft) {
    const prov = draft.provenance || {};
    const parent = drafts.get(draft.parent_id);
    const job = jobs.get(draft.redraft_job_id);
    const ids = [...new Set([draft.source_id || parent?.source_id, ...(prov.source_ids || [])].filter(Boolean))];
    const linked = ids.map(id => sources.get(id)).filter(Boolean);
    const pattern = linked.find(s => s.kind === 'pattern');
    const message = !linked.length && draft.notes?.match(/^Claude draft from your iMessages \((\d{4}-\d{2}-\d{2})\)\.\s*Your original words:\s*([\s\S]+)$/);
    const patternNote = pattern && (!draft.notes || draft.notes === 'Recent-tweet pattern candidate. Review before approval.');
    const basis = prov.basis || (job ? job.feedback : patternNote
      ? pattern.text.split('\n\nRecent tweet examples:')[0]
      : message ? 'Adapted from your saved message.' : draft.notes);
    return {prov, parent, job, linked, message, basis};
  }
  function hasTrail(data) {
    return Boolean(data.basis || data.parent || data.job || data.message || data.linked.length);
  }
  function trail(draft, data = trailData(draft)) {
    const info = node('section', '', 'writing-trail');
    const {prov, parent, job, linked, message, basis} = data;
    info.append(node('h3', 'How it was written'));
    if (basis) {
      if (job && !prov.basis) info.append(node('strong', 'Feedback used for this rewrite'));
      info.append(node('p', basis, 'writing-basis'));
    }
    else if (parent) info.append(node('p', 'A new version of the earlier draft below.'));
    else if (linked.length) info.append(node('p', 'The saved source for this draft is shown below.'));
    else info.append(node('p', 'No source or writing note was saved for this draft.'));
    if (job?.original_text || parent?.text) sourceEntry(info, 'Earlier draft', job?.original_text || parent.text, '', '', '', 'draft');
    if (message) sourceEntry(info, 'Source message excerpt', message[2], '', '', message[1], 'message');
    const seen = new Set();
    const completeTweets = linked.filter(s => s.kind === 'tweet' && s.original_content?.text_status === 'complete');
    for (const source of [...completeTweets, ...linked.filter(s => !completeTweets.includes(s))]) sourceEntries(info, source, seen);
    return info;
  }
  function openSourceDialog(draft) {
    indexWorkspace();
    const dialog = byId('reference-dialog');
    const preview = byId('reference-preview');
    if (!dialog || !preview) return;
    const heading = dialog.querySelector('.dialog-heading h2');
    if (heading) heading.textContent = 'Source';
    const close = dialog.querySelector('.dialog-heading .close');
    if (close) close.setAttribute('aria-label', 'Close source');
    const line = byline(draft);
    line.classList.add('writing-dialog-byline');
    preview.replaceChildren(line, trail(draft));
    if (typeof showDialog === 'function') showDialog('reference-dialog');
    else dialog.showModal();
  }

  function promptData(draft) {
    const raw = draft.provenance?.prompt;
    if (typeof raw === 'string' && raw.trim()) return {raw, version: '', meta: [], sections: [{label: 'Prompt', text: raw}]};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const version = typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : '';
    const meta = [];
    if (version) meta.push('Version · ' + version);
    if (typeof raw.archetype === 'string' && raw.archetype.trim()) meta.push('Archetype · ' + raw.archetype.trim());
    if (typeof raw.format === 'string' && raw.format.trim()) meta.push('Format · ' + raw.format.trim());
    const labels = [
      ['system', 'System / Voice rules'],
      ['writer', 'Writer prompt'],
      ['reviewer', 'Reviewer prompt'],
      ['notes', 'Prompt notes']
    ];
    const sections = labels
      .filter(([key]) => typeof raw[key] === 'string' && raw[key].trim())
      .map(([key, label]) => ({label, text: raw[key]}));
    if (!meta.length && !sections.length) return null;
    return {raw, version, meta, sections};
  }
  function promptCopyText(parsed) {
    const parts = [];
    if (parsed.meta.length) parts.push(parsed.meta.join(' · '));
    for (const section of parsed.sections) parts.push('## ' + section.label + '\n' + section.text);
    return parts.join('\n\n');
  }
  function openPromptDialog(draft) {
    indexWorkspace();
    const parsed = promptData(draft);
    const dialog = byId('reference-dialog');
    const preview = byId('reference-preview');
    if (!parsed || !dialog || !preview) return;
    const heading = dialog.querySelector('.dialog-heading h2');
    if (heading) heading.textContent = 'Prompt';
    const close = dialog.querySelector('.dialog-heading .close');
    if (close) close.setAttribute('aria-label', 'Close prompt');
    const line = byline(draft);
    line.classList.add('writing-dialog-byline');
    const container = node('section', '', 'writing-trail writing-prompt');
    const topBar = node('div', '', 'writing-prompt-bar');
    if (parsed.meta.length) topBar.append(node('p', parsed.meta.join(' · '), 'writing-prompt-meta'));
    const copy = node('button', 'Copy prompt', 'text-button writing-prompt-copy');
    copy.type = 'button';
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(promptCopyText(parsed));
        copy.textContent = 'Copied';
        setTimeout(() => { copy.textContent = 'Copy prompt'; }, 1800);
      } catch {
        copy.textContent = 'Copy failed';
      }
    };
    topBar.append(copy);
    container.append(topBar);
    for (const section of parsed.sections) {
      const block = node('div', '', 'writing-prompt-section');
      block.append(node('h3', section.label), node('pre', section.text, 'writing-prompt-block'));
      container.append(block);
    }
    preview.replaceChildren(line, container);
    if (typeof showDialog === 'function') showDialog('reference-dialog');
    else dialog.showModal();
  }

  const baseCard = draftCard;
  draftCard = function(draft, options) {
    const card = baseCard(draft, options);
    indexWorkspace();
    const header = card.querySelector(':scope > .draft-top');
    header?.after(byline(draft));
    header?.querySelector('.reference-link')?.remove();
    const data = trailData(draft);
    const hasSource = hasTrail(data);
    const parsedPrompt = promptData(draft);
    if (header && hasSource) {
      const sourceButton = node('button', 'Source', 'text-button reference-link writing-source-button');
      sourceButton.type = 'button';
      sourceButton.onclick = () => openSourceDialog(draft);
      header.append(sourceButton);
    }
    if (header && parsedPrompt) {
      const label = parsedPrompt.version ? 'Prompt · ' + parsedPrompt.version : 'Prompt';
      const promptButton = node('button', label, 'text-button reference-link writing-prompt-button');
      promptButton.type = 'button';
      promptButton.onclick = () => openPromptDialog(draft);
      header.append(promptButton);
    }
    return card;
  };
  function renderPromptChangelog() {
    const styleView = byId('style-view');
    const styleForm = byId('style-form');
    if (!styleView || !styleForm || !state) return;
    indexWorkspace();
    let section = byId('prompt-changelog-section');
    if (!section) {
      section = node('section', '', 'writing-changelog');
      section.id = 'prompt-changelog-section';
      styleForm.after(section);
    }
    const versions = Array.isArray(state.prompt_versions) ? state.prompt_versions : [];
    section.replaceChildren();
    if (!versions.length) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    section.append(
      node('h2', 'Prompt changelog', 'spaced'),
      node('p', 'Versioned static writer prompts so you can compare drafts across iterations and roll back anytime.', 'muted')
    );
    const list = node('div', '', 'writing-changelog-list');
    for (const v of versions) {
      const item = node('article', '', 'writing-changelog-item');
      const top = node('div', '', 'writing-changelog-top');
      top.append(node('span', v.id, 'writing-version-badge'));
      if (v.title) top.append(node('strong', v.title));
      const statusLabel = {active: 'Active', retired: 'Retired', experiment: 'Experiment'}[v.status] || v.status || '';
      if (statusLabel) top.append(node('span', statusLabel, 'writing-status-pill writing-status-' + (v.status || 'retired')));
      const matching = state.drafts.filter(d => d.provenance?.prompt?.version === v.id);
      const approved = matching.filter(d => ['queued', 'publishing', 'published', 'missed', 'failed', 'review'].includes(d.status)).length;
      const passed = matching.filter(d => d.status === 'rejected').length;
      const metaParts = [];
      if (date(v.created_at)) metaParts.push(date(v.created_at));
      if (matching.length) {
        let stats = matching.length + (matching.length === 1 ? ' draft' : ' drafts');
        if (approved || passed) stats += ' · ' + approved + ' approved · ' + passed + ' passed';
        metaParts.push(stats);
      }
      if (metaParts.length) top.append(node('span', metaParts.join(' · '), 'writing-changelog-meta'));
      item.append(top);
      if (v.summary) item.append(node('p', v.summary, 'writing-changelog-summary'));
      if (v.prompt) {
        const box = node('details', '', 'writing-changelog-details');
        if (v.status === 'active') box.open = true;
        box.append(node('summary', 'View prompt template'));
        const copy = node('button', 'Copy prompt', 'text-button writing-prompt-copy');
        copy.type = 'button';
        copy.onclick = async () => {
          try {
            await navigator.clipboard.writeText(v.prompt);
            copy.textContent = 'Copied';
            setTimeout(() => { copy.textContent = 'Copy prompt'; }, 1800);
          } catch {
            copy.textContent = 'Copy failed';
          }
        };
        const bar = node('div', '', 'writing-prompt-bar');
        bar.append(copy);
        box.append(bar, node('pre', v.prompt, 'writing-prompt-block'));
        item.append(box);
      }
      list.append(item);
    }
    section.append(list);
  }
  if (typeof renderStyle === 'function') {
    const baseRenderStyle = renderStyle;
    renderStyle = function() {
      baseRenderStyle();
      renderPromptChangelog();
    };
  }
  const STRATEGY_STORAGE_KEY = 'tweet-strategy-filter';
  let selectedStrategy = '';
  try { selectedStrategy = localStorage.getItem(STRATEGY_STORAGE_KEY) || ''; } catch {}
  function saveStrategy(value) {
    selectedStrategy = value || '';
    try {
      if (selectedStrategy) localStorage.setItem(STRATEGY_STORAGE_KEY, selectedStrategy);
      else localStorage.removeItem(STRATEGY_STORAGE_KEY);
    } catch {}
  }
  function activeStrategies() {
    const versions = Array.isArray(state?.prompt_versions) ? state.prompt_versions : [];
    return versions
      .filter(v => v && v.status === 'active' && v.id)
      .slice()
      .sort((a, b) => (a.created_at || '').localeCompare(b.created_at || '') || a.id.localeCompare(b.id));
  }
  function strategyShortName(version) {
    const raw = (version.title || version.id).trim();
    return raw.replace(/^Strategy\s*[·:-]\s*/i, '').trim() || version.id;
  }
  function openStrategyPromptDialog(version) {
    const dialog = byId('reference-dialog');
    const preview = byId('reference-preview');
    if (!dialog || !preview || !version) return;
    const heading = dialog.querySelector('.dialog-heading h2');
    if (heading) heading.textContent = strategyShortName(version) + ' · Prompt';
    const close = dialog.querySelector('.dialog-heading .close');
    if (close) close.setAttribute('aria-label', 'Close prompt');
    const container = node('section', '', 'writing-trail writing-prompt');
    const topBar = node('div', '', 'writing-prompt-bar');
    topBar.append(node('p', 'Version ' + version.id, 'writing-prompt-meta'));
    const copy = node('button', 'Copy prompt', 'text-button writing-prompt-copy');
    copy.type = 'button';
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(version.prompt || '');
        copy.textContent = 'Copied';
        setTimeout(() => { copy.textContent = 'Copy prompt'; }, 1800);
      } catch {
        copy.textContent = 'Copy failed';
      }
    };
    topBar.append(copy);
    container.append(topBar);
    if (version.summary) container.append(node('p', version.summary, 'writing-changelog-summary'));
    if (version.prompt) {
      const block = node('div', '', 'writing-prompt-section');
      block.append(node('h3', 'Static prompt template'), node('pre', version.prompt, 'writing-prompt-block'));
      container.append(block);
    }
    preview.replaceChildren(container);
    if (typeof showDialog === 'function') showDialog('reference-dialog');
    else dialog.showModal();
  }
  function renderStrategyBar() {
    const feedView = byId('drafts-view');
    const toolbar = feedView?.querySelector('.feed-toolbar');
    if (!feedView || !toolbar || !state) return;
    const strategies = activeStrategies();
    let bar = byId('strategy-switcher');
    if (!strategies.length) {
      bar?.remove();
      return;
    }
    if (!bar) {
      bar = node('section', '', 'writing-strategy-bar');
      bar.id = 'strategy-switcher';
      bar.setAttribute('aria-label', 'Filter drafts by strategy');
      toolbar.before(bar);
    }
    const validIds = new Set(['', '__active__', ...strategies.map(v => v.id)]);
    if (!validIds.has(selectedStrategy)) saveStrategy('');

    const activeIdSet = new Set(strategies.map(v => v.id));
    const allDrafts = state.drafts || [];
    const pendingAll = allDrafts.filter(d => d.status === 'draft');
    const pendingByStrat = new Map(strategies.map(v => [v.id, 0]));
    let pendingActiveTotal = 0;
    for (const d of pendingAll) {
      const vid = d.provenance?.prompt?.version;
      if (vid && activeIdSet.has(vid)) {
        pendingActiveTotal += 1;
        pendingByStrat.set(vid, (pendingByStrat.get(vid) || 0) + 1);
      }
    }

    const header = node('div', '', 'writing-strategy-header');
    header.append(node('span', 'Strategies', 'writing-strategy-label'));
    const pills = node('div', '', 'writing-strategy-pills');
    const makePill = (id, label, count) => {
      const btn = node('button', '', 'writing-strategy-pill' + (selectedStrategy === id ? ' is-active' : ''));
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(selectedStrategy === id));
      btn.append(node('span', label));
      if (typeof count === 'number') btn.append(node('span', String(count), 'writing-strategy-count'));
      btn.onclick = () => {
        const next = selectedStrategy === id ? '' : id;
        saveStrategy(next);
        if (next) {
          const wf = byId('writer-filter');
          if (wf) wf.value = '';
          if (typeof selectedPerson !== 'undefined') selectedPerson = '';
          if (typeof saveView === 'function') saveView();
        }
        renderFeed();
      };
      return btn;
    };

    pills.append(makePill('__active__', 'All active', pendingActiveTotal));
    for (const v of strategies) {
      pills.append(makePill(v.id, strategyShortName(v), pendingByStrat.get(v.id) || 0));
    }
    pills.append(makePill('', 'All drafts', pendingAll.length));
    bar.replaceChildren(header, pills);

    const current = strategies.find(v => v.id === selectedStrategy);
    if (current) {
      const matching = allDrafts.filter(d => d.provenance?.prompt?.version === current.id);
      const pending = matching.filter(d => d.status === 'draft').length;
      const approved = matching.filter(d => ['queued', 'publishing', 'published', 'missed', 'failed', 'review'].includes(d.status)).length;
      const passed = matching.filter(d => d.status === 'rejected').length;
      const info = node('div', '', 'writing-strategy-detail');
      const top = node('div', '', 'writing-strategy-detail-top');
      top.append(
        node('strong', strategyShortName(current)),
        node('span', `${pending} pending · ${approved} approved · ${passed} passed`, 'writing-strategy-stats')
      );
      const viewPrompt = node('button', 'View prompt', 'text-button writing-strategy-action');
      viewPrompt.type = 'button';
      viewPrompt.onclick = () => openStrategyPromptDialog(current);
      top.append(viewPrompt);
      info.append(top);
      if (current.summary) info.append(node('p', current.summary, 'writing-strategy-summary'));
      bar.append(info);
    }
  }
  const writerFilterEl = byId('writer-filter');
  if (writerFilterEl) {
    writerFilterEl.addEventListener('change', () => {
      if (writerFilterEl.value && selectedStrategy) saveStrategy('');
    });
  }
  if (typeof renderFeed === 'function') {
    const baseRenderFeed = renderFeed;
    renderFeed = function() {
      indexWorkspace();
      renderStrategyBar();
      if (!selectedStrategy || !state) return baseRenderFeed();
      const strategies = activeStrategies();
      const activeIdSet = new Set(strategies.map(v => v.id));
      const origDrafts = state.drafts;
      const byIdMap = new Map(origDrafts.map(d => [d.id, d]));
      const draftMatchesStrategy = d => {
        let cur = d;
        const seen = new Set();
        while (cur && !seen.has(cur.id)) {
          seen.add(cur.id);
          const vid = cur.provenance?.prompt?.version;
          if (selectedStrategy === '__active__' ? (vid && activeIdSet.has(vid)) : vid === selectedStrategy) return true;
          cur = cur.parent_id ? byIdMap.get(cur.parent_id) : null;
        }
        return false;
      };
      try {
        state.drafts = origDrafts.filter(d => d.status !== 'draft' || draftMatchesStrategy(d));
        baseRenderFeed();
      } finally {
        state.drafts = origDrafts;
      }
      const totalPending = origDrafts.filter(d => d.status === 'draft').length;
      const shownCount = byId('drafts')?.querySelectorAll(':scope > .draft').length || 0;
      const activeObj = strategies.find(v => v.id === selectedStrategy);
      const scopeLabel = activeObj ? strategyShortName(activeObj) : 'active strategies';
      const countEl = byId('selection-count');
      if (countEl) countEl.textContent = `${shownCount} in ${scopeLabel} · ${totalPending} total`;
    };
  }
  const baseSource = originalSource;
  originalSource = function(source) {
    if (source.original_content?.text || !['tweet', 'essay'].includes(source.kind)) return baseSource(source);
    indexWorkspace();
    const content = node('div', '', 'reference-content');
    sourceEntries(content, source, new Set());
    return content;
  };
  const sourceForm = byId('source-form');
  const sourceText = sourceForm?.elements.namedItem('text');
  if (sourceText) {
    const label = sourceText.closest('label');
    if (label?.firstChild?.nodeType === Node.TEXT_NODE) label.firstChild.textContent = 'Original post or essay text';
    const format = document.createElement('input');
    format.type = 'hidden';
    format.name = 'source_text_kind';
    format.value = 'verbatim';
    sourceForm.append(format);
  }
  for (const [dialogId, idField, targetSelector] of [
    ['draft-dialog', 'draft-id', '.dialog-heading'],
    ['approve-dialog', 'approve-id', '#approve-text']
  ]) {
    const dialog = byId(dialogId);
    new MutationObserver(() => {
      if (!dialog.open || !state) return;
      indexWorkspace();
      dialog.querySelector('.writing-dialog-byline')?.remove();
      const draft = drafts.get(byId(idField).value);
      if (!draft) return;
      const line = byline(draft);
      line.classList.add('writing-dialog-byline');
      const target = dialog.querySelector(targetSelector);
      if (dialogId === 'approve-dialog') target.before(line);
      else target.after(line);
    }).observe(dialog, {attributes:true, attributeFilter:['open']});
  }
  if (typeof state !== 'undefined' && state) render();
})();
