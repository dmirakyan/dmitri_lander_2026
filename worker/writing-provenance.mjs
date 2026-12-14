const recordId = /^[\w-]{1,128}$/;
const modelId = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,119}$/;
const reply = (data, status = 200) => Response.json(data, {
  status, headers: {'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow'}
});

const promptFields = ['version', 'archetype', 'format', 'system', 'writer', 'reviewer', 'notes'];
const promptStatuses = new Set(['active', 'retired', 'experiment']);

function parseDateValue(value) {
  const dayOnly = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
    (dayOnly ? new Date(value).toISOString().slice(0, 10) === value : /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value));
}

function parsePrompt(value) {
  if (typeof value === 'string') {
    if (!value.trim() || value.length > 30000) throw Error('Invalid writing prompt.');
    return value;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid writing prompt.');
  const result = {};
  let total = 0;
  for (const key of Object.keys(value)) {
    if (!promptFields.includes(key)) throw Error('Invalid writing prompt field.');
    const field = value[key];
    if (field === undefined || field === null || field === '') continue;
    if (typeof field !== 'string' || field.length > 15000) throw Error('Invalid writing prompt.');
    total += field.length;
    if (total > 30000) throw Error('Writing prompt is too large.');
    result[key] = field;
  }
  if (!Object.keys(result).length) throw Error('Invalid writing prompt.');
  return result;
}

function draftRecord(row) {
  if (row.model !== undefined && !modelId.test(typeof row.model === 'string' ? row.model : '')) throw Error('Invalid writing model.');
  if (row.basis !== undefined && (typeof row.basis !== 'string' || row.basis.length > 5000)) throw Error('Invalid writing note.');
  if (row.source_ids !== undefined && (!Array.isArray(row.source_ids) || row.source_ids.length > 12 ||
      !row.source_ids.every(id => typeof id === 'string' && recordId.test(id)))) throw Error('Invalid source IDs.');
  if (row.written_at !== undefined && !parseDateValue(row.written_at)) throw Error('Invalid writing date.');
  if (row.model_family !== undefined && (typeof row.model_family !== 'string' || !modelId.test(row.model_family))) throw Error('Invalid model family.');
  const record = Object.fromEntries(['model', 'model_family', 'basis', 'source_ids', 'written_at'].filter(key => row[key] !== undefined).map(key => [key, row[key]]));
  if (row.prompt !== undefined) record.prompt = parsePrompt(row.prompt);
  return record;
}

function promptVersionRecord(row) {
  const record = {};
  if (row.title !== undefined) {
    if (typeof row.title !== 'string' || !row.title.trim() || row.title.length > 200) throw Error('Invalid prompt version title.');
    record.title = row.title.trim();
  }
  if (row.status !== undefined) {
    if (typeof row.status !== 'string' || !promptStatuses.has(row.status)) throw Error('Invalid prompt version status.');
    record.status = row.status;
  }
  if (row.created_at !== undefined) {
    if (!parseDateValue(row.created_at)) throw Error('Invalid prompt version date.');
    record.created_at = row.created_at;
  }
  if (row.summary !== undefined) {
    if (typeof row.summary !== 'string' || row.summary.length > 5000) throw Error('Invalid prompt version summary.');
    record.summary = row.summary;
  }
  if (row.prompt !== undefined) {
    if (typeof row.prompt !== 'string' || !row.prompt.trim() || row.prompt.length > 30000) throw Error('Invalid prompt template.');
    record.prompt = row.prompt;
  }
  return record;
}

function publicSourceKey(value) {
  let url;
  try { url = new URL(value); } catch { return ''; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
  if (/^(?:www\.)?(?:x|twitter)\.com$/.test(url.hostname)) {
    const match = url.pathname.match(/^\/[\w]+\/status\/(\d+)\/?$/);
    return match ? 'x-' + match[1] : '';
  }
  const essay = url.hostname === 'dmitri.im' && url.pathname.match(/^\/blog\/([a-z\d-]+)\/?$/);
  return essay ? 'essay-' + essay[1] : '';
}

function sourceRecord(row) {
  if (!publicSourceKey(row.url)) throw Error('Expected a public source post or essay URL.');
  if (typeof row.text !== 'string' || !row.text.trim() || row.text.length > 30000) throw Error('Include the verified original text.');
  return {url: row.url, text: row.text};
}

export class WritingProvenance {
  constructor(state) { this.storage = state.storage; }
  async fetch(request) {
    if (request.method === 'GET') return reply(Object.fromEntries(await this.storage.list()));
    if (request.method !== 'POST') return reply({error: 'Method unavailable.'}, 405);
    let rows;
    try {
      const input = await request.json();
      rows = [];
      for (const [kind, parse] of [['drafts', draftRecord], ['sources', sourceRecord], ['prompt_versions', promptVersionRecord]]) {
        const entries = input[kind] ?? [];
        if (!Array.isArray(entries) || entries.length > 128) throw Error('Send up to 128 records per collection.');
        for (const row of entries) {
          if (!row || typeof row.id !== 'string' || !recordId.test(row.id)) throw Error('Invalid record ID.');
          const value = parse(row);
          if (!Object.keys(value).length) throw Error('Include provenance to save.');
          rows.push([kind + '/' + row.id, value]);
        }
      }
      if (!rows.length) throw Error('Include at least one record.');
    } catch (error) { return reply({error: error.message}, 400); }
    await this.storage.transaction(async txn => {
      for (const [key, changes] of rows) await txn.put(key, {...await txn.get(key), ...changes});
    });
    return reply({saved: rows.length});
  }
}

function records(env) {
  return env.WRITING_PROVENANCE.get(env.WRITING_PROVENANCE.idFromName('writing-room'));
}

const capturePaths = new Set(['/api/writing/source', '/api/writing/draft', '/api/writing/runner/topical-import', '/api/writing/runner/rewrite-finish']);
export function submittedWritingData(path, request) {
  if (request.method !== 'POST' || !capturePaths.has(path)) return null;
  return request.clone().json().catch(() => null);
}

export async function captureWritingResult(env, upstream, headers, path, data, response) {
  if (!data || !response.ok) return response;
  let metadata;
  try {
    if (path === '/api/writing/source') {
      if (data.source_text_kind !== 'verbatim') return response;
      metadata = {sources:[{id:publicSourceKey(data.url), url:data.url, text:data.text}]};
    } else if (path === '/api/writing/draft') {
      if (!data.provenance) return response;
      metadata = {drafts:[{...data.provenance, id:data.id}]};
    } else {
      const expected = new Map();
      if (path.endsWith('/topical-import')) {
        for (const item of data.items || []) {
          for (const [index, take] of item.takes.entries()) {
            const model = item.writing_models?.[index] || data.writing_model;
            const basis = item.writing_notes?.[index];
            const prompt = item.writing_prompts?.[index] || data.writing_prompt;
            if (model || basis || prompt || data.written_at) expected.set(take.trim(), {...(model && {model}), ...(basis && {basis}), ...(prompt && {prompt}), ...(data.written_at && {written_at:data.written_at})});
          }
        }
      } else {
        for (const v of data.variants || []) if (v.writing_model) expected.set(v.text.trim(), {model:v.writing_model});
      }
      if (!expected.size) return response;
      const readHeaders = new Headers(headers);
      readHeaders.delete('Content-Length');
      const current = await fetch(new URL('/writing/api/state', upstream), {headers:readHeaders, redirect:'manual'});
      if (!current.ok) throw Error('Workspace read failed.');
      const {drafts} = await current.json();
      metadata = {drafts:drafts.filter(d => expected.has(d.text) &&
        (path.endsWith('/topical-import') ? d.batch === data.batch : d.redraft_job_id === data.job))
        .map(d => ({id:d.id, ...expected.get(d.text)}))};
      if (!metadata.drafts.length) return response;
    }
    const stored = await records(env).fetch('https://writing.internal/records', {method:'POST', body:JSON.stringify(metadata)});
    if (!stored.ok) throw Error('Metadata write failed.');
    response.headers.set('X-Writing-Provenance', 'saved');
  } catch {
    // The original write already succeeded. Let the importer retry its metadata separately.
    response.headers.set('X-Writing-Provenance', 'pending');
  }
  return response;
}

export async function saveWritingProvenance(request, env, upstream, headers) {
  if (request.method !== 'POST') return reply({error: 'POST required.'}, 405);
  if (!headers.get('Authorization')?.startsWith('Bearer ')) return reply({error: 'Runner authentication required.'}, 403);
  if (!headers.get('Content-Type')?.startsWith('application/json')) return reply({error: 'JSON required.'}, 415);
  // Let the writing service verify its own runner credential with its read-only status action.
  const verifyHeaders = new Headers(headers);
  verifyHeaders.delete('Content-Length');
  const verified = await fetch(new URL('/writing/api/runner/status', upstream), {
    method:'POST', headers:verifyHeaders, body:'{"platform":"x"}', redirect:'manual'
  });
  if (!verified.ok) return reply({error: 'Writing service could not verify the runner.'}, verified.status);
  await verified.body?.cancel();
  const body = await request.arrayBuffer();
  if (body.byteLength > 1024 * 1024) return reply({error: 'Split this import into smaller batches.'}, 413);
  return records(env).fetch('https://writing.internal/records', {method:'POST', body});
}

export async function withWritingProvenance(response, env) {
  if (response.status !== 200 || !response.headers.get('Content-Type')?.startsWith('application/json')) return response;
  // A metadata outage must leave the hosted editor and its approval flow available.
  let raw;
  const headers = new Headers(response.headers);
  for (const key of ['Content-Length', 'Content-Encoding', 'ETag']) headers.delete(key);
  try {
    const stored = await records(env).fetch('https://writing.internal/records');
    if (!stored.ok) return response;
    const metadata = await stored.json();
    if (!Object.keys(metadata).length) return response;
    raw = await response.text();
    const workspace = JSON.parse(raw);
    for (const draft of workspace.drafts) {
      const provenance = metadata['drafts/' + draft.id];
      if (provenance) draft.provenance = {...draft.provenance, ...provenance};
    }
    for (const source of workspace.sources) {
      if (source.original_content?.text && source.original_content.text_status !== 'partial') continue;
      const key = publicSourceKey(source.url);
      const exact = metadata['sources/' + source.id] || (key && metadata['sources/' + key]);
      if (exact && publicSourceKey(exact.url) === key) {
        source.original_content = {...source.original_content, text: exact.text, text_status: 'complete'};
      }
    }
    const promptVersions = Object.entries(metadata)
      .filter(([key]) => key.startsWith('prompt_versions/'))
      .map(([key, value]) => ({id: key.slice('prompt_versions/'.length), ...value}))
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '') || b.id.localeCompare(a.id, undefined, {numeric: true}));
    if (promptVersions.length) workspace.prompt_versions = promptVersions;
    return Response.json(workspace, {headers});
  } catch { return raw === undefined ? response : new Response(raw, {headers}); }
}
