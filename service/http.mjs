import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createWorkflow } from './request-workflow.mjs';

const LIMIT = 4096;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const requestPath = new RegExp('^/requests/(' + UUID + ')(?:/(approve|reject|reconcile))?$');
const escape = value => String(value).replace(/[&<>"']/g, char => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
})[char]);

function httpsOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value) throw new Error('Expected exact HTTPS origin.');
  return value;
}
function respond(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type, 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'strict-origin',
    'Content-Security-Policy':"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}
function page(res, status, title, content) {
  respond(res,status,'<!doctype html><html lang="en"><meta charset="utf-8"><title>' +
    escape(title) + '</title><h1>' + escape(title) + '</h1>' + content +
    '<p><a href="/">Review requests</a></p></html>', 'text/html; charset=utf-8');
}
async function readBody(req) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > LIMIT) throw new Error('Body too large.');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
}
function contentType(req, expected) {
  return req.headers['content-type']?.split(';')[0].trim().toLowerCase() === expected;
}

// Separate servers. Private review server requires Unix domain socket transport by default
// and trusts only the qualified local Serve proxy for identity. No production entrypoint.
export function createRequestServers(options) {
  const {
    store,
    validate,
    ownerLogin,
    now = Date.now,
    allowInsecureLoopbackTcpForTests = false,
  } = options;
  if (allowInsecureLoopbackTcpForTests === true && process.env.NODE_ENV === 'production')
    throw new Error('Insecure loopback TCP private transport is not allowed in production.');
  const siteOrigin = httpsOrigin(options.siteOrigin);
  const adminOrigin = httpsOrigin(options.adminOrigin);
  if (siteOrigin === adminOrigin || typeof ownerLogin !== 'string' || !ownerLogin.trim())
    throw new Error('Distinct origins and an administrator identity are required.');
  const workflow = createWorkflow({...options, adminOrigin});
  const csrfKey = randomBytes(32);
  const sign = (id,action,expires) => createHmac('sha256',csrfKey)
    .update(JSON.stringify([ownerLogin,id,action,expires])).digest('hex');
  function token(id,action) {
    const expires = now() + 600_000;
    return expires + '.' + sign(id,action,expires);
  }
  function validToken(value,id,action) {
    if (typeof value !== 'string' || !/^\d{1,16}\.[a-f0-9]{64}$/.test(value)) return false;
    const [raw,mac] = value.split('.');
    const expires = Number(raw);
    return expires > now() && expires <= now()+600_000 &&
      timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(sign(id,action,expires),'hex'));
  }
  function form(id,action) {
    return '<form method="post" action="/requests/' + id + '/' + action +
      '"><input type="hidden" name="csrf" value="' + token(id,action) +
      '"><button type="submit">' + escape(action) + '</button></form>';
  }
  function server(handler) {
    return createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:8192},(req,res)=>{
      void handler(req,res).catch(()=>{
        if (!res.headersSent && !res.destroyed) respond(res,503,{error:'Service unavailable.'});
        else res.destroy();
      });
    });
  }
  const publicServer = server(async(req,res)=>{
    const actionMatch = new RegExp('^/requests/(' + UUID + ')/(verify|resend)$').exec(req.url ?? '');
    if (req.url !== '/requests' && !actionMatch) return respond(res,404,{error:'Not found.'});
    if (req.headers.origin !== siteOrigin) return respond(res,403,{error:'Origin not allowed.'});
    res.setHeader('Access-Control-Allow-Origin',siteOrigin);
    res.setHeader('Vary','Origin');
    if (req.method === 'OPTIONS') {
      res.writeHead(204,{'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type','Cache-Control':'no-store'});
      return res.end();
    }
    if (req.method !== 'POST') return respond(res,405,{error:'Method not allowed.'});
    if (!contentType(req,'application/json')) return respond(res,415,{error:'Expected JSON.'});
    let data;
    try {
      data = JSON.parse(await readBody(req));
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid body.');
    } catch { return respond(res,400,{error:'Invalid request.'}); }

    let result;
    if (req.url === '/requests') {
      try { validate(data); }
      catch { return respond(res,400,{error:'Invalid request.'}); }
      result = await workflow.submit(data);
    } else {
      const [,id,action] = actionMatch;
      if (action === 'verify' && (Object.keys(data).length !== 1 || typeof data.code !== 'string' || data.code.length > 32))
        return respond(res,400,{error:'Invalid verification request.'});
      if (action === 'resend' && Object.keys(data).length !== 0)
        return respond(res,400,{error:'Invalid resend request.'});
      result = action === 'verify'
        ? await workflow.verifyEmail(id,data.code)
        : await workflow.resendEmail(id);
    }
    const status = result?.status;
    if (status === 'rate_limited' || status === 'locked') return respond(res,429,{status,error:'Too many attempts. Try again later.'});
    if (status === 'cooldown') return respond(res,429,{status,error:'Please wait before requesting another code.'});
    if (status === 'verification_unavailable' || status === 'eligibility_unavailable' || status === 'automatic_unavailable' || status === 'unavailable')
      return respond(res,503,{error:'This access path is not currently available.'});
    if (status === 'invalid' || status === 'expired' || status === 'already_verified' || status === 'ineligible' ||
        status === 'identity_required' || status === 'policy_changed')
      return respond(res,status === 'already_verified' ? 409 : 400,{status});
    if (status === 'verification_delivery_failed')
      return respond(res,503,{status,requestId:result.requestId});
    if (status === 'applied') return respond(res,200,{status});
    if (status === 'failed' || status === 'uncertain')
      return respond(res,503,{status:'processing_unconfirmed'});
    if (status === 'duplicate') return respond(res,202,{status:'already_received'});
    return respond(res,202,result);
  });
  const privateServer = server(async(req,res)=>{
    const isUnixSocket = typeof privateServer.address() === 'string';
    const trustedTransport = isUnixSocket
      ? req.socket.remoteAddress === undefined
      : allowInsecureLoopbackTcpForTests === true &&
        process.env.NODE_ENV !== 'production' &&
        req.socket.remoteAddress === '127.0.0.1';
    if (!trustedTransport || req.headers['tailscale-user-login'] !== ownerLogin)
      return respond(res,403,{error:'Administrator access required.'});
    const privateUrl = new URL(req.url ?? '/', adminOrigin);
    if (req.method === 'GET' && privateUrl.pathname === '/') {
      const keys = [...privateUrl.searchParams.keys()];
      const cursors = privateUrl.searchParams.getAll('before');
      if (keys.some(key => key !== 'before') || cursors.length > 1)
        return respond(res,400,{error:'Invalid review cursor.'});
      let before = null;
      if (cursors.length) {
        const value = cursors[0];
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(value))
          return respond(res,400,{error:'Invalid review cursor.'});
        const decoded = Buffer.from(value,'base64url').toString('utf8');
        const cursor = /^(\d{1,16}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(decoded);
        if (!cursor || Buffer.from(decoded).toString('base64url') !== value ||
            !Number.isSafeInteger(Number(cursor[1])))
          return respond(res,400,{error:'Invalid review cursor.'});
        before = {createdAt:Number(cursor[1]),id:cursor[2]};
      }
      const result = store.listReviewable({before});
      const rows = result.items;
      const next = result.nextCursor
        ? Buffer.from(result.nextCursor.createdAt + ':' + result.nextCursor.id).toString('base64url')
        : null;
      const navigation = (before ? '<p><a href="/">Newest requests</a></p>' : '') +
        (next ? '<p><a href="/?before=' + next + '">Older requests</a></p>' : '');
      return page(res,200,'Review requests','<ul>'+rows.map(row=>
        '<li><a href="/requests/'+row.id+'">'+escape(row.username)+' — '+escape(row.realm_id)+
        '</a> ('+escape(row.state)+', email '+escape(row.notification)+')</li>').join('')+'</ul>' + navigation);
    }
    const match = requestPath.exec(privateUrl.pathname);
    if (!match || privateUrl.search) return respond(res,404,{error:'Not found.'});
    const [,id,action] = match;
    if (req.method === 'GET' && !action) {
      const row = store.get(id);
      if (!row) return page(res,404,'Request not found','');
      const emailVerified = row.email_verification_required === 0 || row.email_verified_at !== null;
      const eligibilityPassed = row.eligibility_mode === 'manual_review'
        ? row.eligibility_status === 'not_required'
        : row.eligibility_status === 'eligible';
      const pending = row.state==='pending' && row.expires_at>now() && emailVerified && eligibilityPassed && row.approval_mode==='manual';
      const state = row.state==='pending' && row.expires_at<=now() ? 'expired' :
        row.state==='pending' && !emailVerified ? 'awaiting email verification' :
        row.state==='pending' && !eligibilityPassed ? 'awaiting eligibility check' : row.state;
      return page(res,200,'Whitelist request',
        '<dl><dt>World</dt><dd>'+escape(row.realm_id)+'</dd><dt>Edition</dt><dd>'+escape(row.edition)+
        '</dd><dt>Username</dt><dd>'+escape(row.username)+'</dd><dt>Reason</dt><dd>'+escape(row.reason)+
        '</dd><dt>State</dt><dd>'+escape(state)+'</dd><dt>Applicant email</dt><dd>'+escape(row.email_verified_at ? row.applicant_email : row.email_verification_required ? 'not verified' : 'not collected')+'</dd><dt>Owner notification</dt><dd>'+escape(row.notification)+'</dd></dl>'+
        (pending?form(id,'approve')+form(id,'reject'):row.state==='uncertain'?form(id,'reconcile'):''));
    }
    if (req.method !== 'POST' || !action) return respond(res,405,{error:'Method not allowed.'});
    if (req.headers.origin !== adminOrigin) return respond(res,403,{error:'Origin not allowed.'});
    if (!contentType(req,'application/x-www-form-urlencoded')) return respond(res,415,{error:'Expected form.'});
    let data;
    try { data = new URLSearchParams(await readBody(req)); } catch { return respond(res,400,{error:'Invalid form.'}); }
    if ([...data.keys()].length!==1 || !validToken(data.get('csrf'),id,action))
      return respond(res,403,{error:'Invalid or expired confirmation.'});
    let result;
    try { result = await workflow[action](id); }
    catch { return page(res,409,'Decision not completed','<p>Review current policy and request state before taking further action.</p>'); }
    return page(res,result==='unavailable'?409:200,'Decision result','<p>'+escape(result)+'</p>');
  });
  return {publicServer,privateServer};
}
