import assert from 'node:assert/strict';
import test from 'node:test';
import {captureWritingResult, withWritingProvenance} from '../../worker/writing-provenance.mjs';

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
