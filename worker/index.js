import {handleContent} from './content-gallery.mjs';
import {handleJobs} from './jobs.mjs';
import {handleBroadway} from './broadway.mjs';
import {handleNewYear27} from './newyear27.mjs';
import {captureWritingResult, saveWritingProvenance, submittedWritingData, withWritingProvenance} from './writing-provenance.mjs';
export {WritingProvenance} from './writing-provenance.mjs';
export {JobsApplication} from './jobs.mjs';
export {BroadwayState} from './broadway.mjs';
export {NewYear27State} from './newyear27.mjs';
export default {
  async fetch(request, env) {
    const url=new URL(request.url);
    if(url.pathname==='/broadway'||url.pathname.startsWith('/broadway/api/')) return handleBroadway(request,env);
    if(url.pathname==='/content'||url.pathname.startsWith('/content/')) return handleContent(request,env);
    if(url.pathname.startsWith('/api/jobs/')) return handleJobs(request,env);
    if(url.pathname.startsWith('/api/newyear27/')) return handleNewYear27(request,env);
    if(url.pathname==='/admin/twitter'||url.pathname.startsWith('/admin/twitter/')){
      const target='https://dmitri.im'+url.pathname.replace(/^\/admin\/twitter\/?/,'/twitter/')+url.search;
      return new Response(null,{status:308,headers:{Location:target,'Cache-Control':'no-store'}});
    }
    if(url.pathname==='/twitter')return new Response(null,{status:308,headers:{Location:'https://dmitri.im/twitter/'+url.search,'Cache-Control':'no-store'}});
    if(url.pathname.startsWith('/twitter/')||url.pathname.startsWith('/api/writing/')){
      if(url.hostname==='www.dmitri.im')return Response.redirect('https://dmitri.im'+url.pathname+url.search,308);
      const path=url.pathname.replace(/^\/twitter\//,'/admin/twitter/').replace(/^\/api\/writing\//,'/api/');
      const upstream=new URL('https://159-223-140-215.sslip.io/writing'+path);
      const headers=new Headers(request.headers);
      headers.set('X-Writing-Origin-Key',env.WRITING_ORIGIN_KEY);
      headers.delete('Host');
      try{
        if (url.pathname === '/api/writing/runner/provenance') return await saveWritingProvenance(request, env, upstream, headers);
        const submitted = await submittedWritingData(url.pathname, request);
        let body = ['GET','HEAD'].includes(request.method) ? undefined : request.body;
        if (url.pathname === '/api/writing/draft' && submitted?.provenance && !submitted.id) {
          submitted.id = crypto.randomUUID();
          body = JSON.stringify(submitted);
          headers.delete('Content-Length');
        }
        const response=await fetch(upstream,{method:request.method,headers,body,redirect:'manual'});
        const result=new Response(response.body,response);
        result.headers.set('Cache-Control','no-store');
        result.headers.set('X-Robots-Tag','noindex, nofollow');
        if (submitted) return captureWritingResult(env, upstream, headers, url.pathname, submitted, result);
        if (url.pathname === '/api/writing/state' && request.method === 'GET') return withWritingProvenance(result, env);
        if (url.pathname === '/twitter/' && request.method === 'GET' && result.status === 200 &&
            result.headers.get('Content-Type')?.startsWith('text/html')) {
          return new HTMLRewriter().on('head', {
            element(head) {
              head.append('<link id="writing-review-styles" rel="stylesheet" href="/assets/writing/review.css" media="(max-width: 760px), (pointer: coarse) and (max-height: 500px)"><script defer src="/assets/writing/review.js"></script>', {html: true});
              head.append('<link rel="stylesheet" href="/assets/writing/provenance.css"><script defer src="/assets/writing/provenance.js"></script>', {html: true});
            }
          }).transform(result);
        }
        return result;
      }catch{return Response.json({error:'Writing is temporarily unavailable. Your text is still in the editor.'},{status:503});}
    }
    return env.ASSETS.fetch(request);
  }
};
