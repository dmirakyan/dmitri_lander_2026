const COOKIE_NAME = '__Secure-broadway';
const PUBLIC_ORIGINS = new Set(['https://dmitri.im', 'https://www.dmitri.im', 'http://127.0.0.1:8787', 'http://localhost:8787']);

const jsonReply = (body, status = 200, extraHeaders = {}) =>
  Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      ...extraHeaders,
    },
  });

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value ?? ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function parseCookie(header, name) {
  if (!header) return '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return '';
}

function randomToken(bytes = 32) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return btoa(String.fromCharCode(...arr)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function validatePreferences(body, existing = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid preferences payload.');
  const ticketCount = Number(body.ticket_count ?? existing.ticket_count ?? 2);
  if (![1, 2].includes(ticketCount)) throw new Error('Tickets must be 1 or 2.');
  const maxPrice = Number(body.max_price_per_ticket_usd ?? existing.max_price_per_ticket_usd ?? 100);
  if (!Number.isFinite(maxPrice) || maxPrice <= 0 || maxPrice > 1000) throw new Error('Max price must be between $1 and $1,000.');

  const att = body.attendance_preferences ?? existing.attendance_preferences ?? {};
  const earliest = String(att?.weekdays?.earliest_start ?? '18:00');
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(earliest)) throw new Error('Use HH:MM for weekday earliest start.');

  const rawRanges = Array.isArray(att.unavailable_date_ranges) ? att.unavailable_date_ranges : [];
  const ranges = rawRanges.map(r => {
    const start = String(r?.start ?? '').trim();
    const end = String(r?.end ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) {
      throw new Error('Unavailable ranges must be YYYY-MM-DD with start <= end.');
    }
    return {
      start,
      end,
      inclusive: true,
      reason: String(r?.reason ?? 'Dashboard preference').slice(0, 140),
    };
  });

  const cleanList = list => {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const s = String(item ?? '').trim();
      if (!s || s.length > 150) continue;
      const key = s.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(s);
      }
    }
    return out.slice(0, 100);
  };

  const showPrefs = body.show_preferences ?? existing.show_preferences ?? {};
  const excluded = cleanList(showPrefs.excluded);
  const prioritized = cleanList(showPrefs.prioritized);
  const exclSet = new Set(excluded.map(s => s.toLowerCase()));
  if (prioritized.some(s => exclSet.has(s.toLowerCase()))) {
    throw new Error('A show cannot be both prioritized and excluded.');
  }

  return {
    ticket_count: ticketCount,
    max_price_per_ticket_usd: maxPrice,
    attendance_preferences: {
      timezone: 'America/New_York',
      weekdays: { earliest_start: earliest },
      weekends: {
        matinees: Boolean(att?.weekends?.matinees ?? true),
        evenings: Boolean(att?.weekends?.evenings ?? true),
      },
      next_day_allowed: Boolean(att?.next_day_allowed ?? true),
      unavailable_date_ranges: ranges,
    },
    calendar: {
      skip_trips_away: Boolean(body.calendar?.skip_trips_away ?? existing.calendar?.skip_trips_away ?? true),
      skip_ordinary_conflicts: Boolean(body.calendar?.skip_ordinary_conflicts ?? existing.calendar?.skip_ordinary_conflicts ?? false),
    },
    show_preferences: {
      excluded,
      prioritized,
      editable: true,
    },
  };
}

export async function handleBroadway(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/broadway') {
    return new Response(null, {
      status: 308,
      headers: { Location: url.origin + '/broadway/' + url.search, 'Cache-Control': 'no-store' },
    });
  }
  if (!url.pathname.startsWith('/broadway/api/')) {
    const upstream = await env.ASSETS.fetch(request);
    const response = new Response(upstream.body, upstream);
    response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
  }
  if (!env.BROADWAY_STATE) {
    return jsonReply({ error: 'Broadway state binding is not configured.' }, 503);
  }
  const id = env.BROADWAY_STATE.idFromName('primary');
  const stub = env.BROADWAY_STATE.get(id);
  const subPath = url.pathname.slice('/broadway/api'.length);
  const forwarded = new Request('https://broadway.internal' + subPath + url.search, {
    method: request.method,
    headers: request.headers,
    body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
  });
  return stub.fetch(forwarded);
}

export class BroadwayState {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async readJson(request, limit = 1_000_000) {
    const ct = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    if (ct !== 'application/json') throw Object.assign(new Error('Expected JSON.'), { status: 415 });
    const text = await request.text();
    if (text.length > limit) throw Object.assign(new Error('Request too large.'), { status: 413 });
    try {
      return JSON.parse(text);
    } catch {
      throw Object.assign(new Error('Invalid JSON.'), { status: 400 });
    }
  }

  async isOwner(request) {
    const token = parseCookie(request.headers.get('Cookie'), COOKIE_NAME);
    if (!token) return false;
    const hash = await sha256Hex(token);
    const sessions = (await this.state.storage.get('sessions')) || {};
    const exp = sessions[hash];
    return typeof exp === 'number' && exp > Date.now() / 1000;
  }

  async isSyncAuthorized(request) {
    const secret = this.env.BROADWAY_SYNC_SECRET || '';
    if (!secret) return false;
    const auth = request.headers.get('Authorization') || '';
    if (!auth.startsWith('Bearer ')) return false;
    const provided = auth.slice(7).trim();
    const [a, b] = await Promise.all([sha256Hex(provided), sha256Hex(secret)]);
    return timingSafeEqual(a, b);
  }

  async buildStatus(includeOwner = false) {
    const [settings, preferences, prefVersion, runs, upcoming, integrations, heartbeat, pendingRun] = await Promise.all([
      this.state.storage.get('settings'),
      this.state.storage.get('preferences'),
      this.state.storage.get('preferences_version'),
      this.state.storage.get('runs'),
      this.state.storage.get('upcoming'),
      this.state.storage.get('integrations'),
      this.state.storage.get('heartbeat'),
      this.state.storage.get('pending_run'),
    ]);

    const safeSettings = settings || { enabled: true, changed_at: 0 };
    const safeRuns = Array.isArray(runs) ? runs : [];
    const safeUpcoming = Array.isArray(upcoming) ? upcoming : [];
    const safeIntegrations = integrations && typeof integrations === 'object' ? integrations : {};
    const safeHeartbeat = heartbeat || { at: 0, host: '', model: 'gemini-2.5-flash' };

    const base = {
      access: includeOwner ? 'owner' : 'public',
      settings: { enabled: Boolean(safeSettings.enabled), changed_at: safeSettings.changed_at || 0 },
      schedule: '09:05 & 10:05 AM Eastern · daily (via dot-relay)',
      scheduler: {
        heartbeat: safeHeartbeat.at || 0,
        host: safeHeartbeat.host || '',
        model: safeHeartbeat.model || 'gemini-2.5-flash',
      },
      pending_run: pendingRun || null,
      integrations: Object.entries(safeIntegrations).map(([id, val]) => ({
        id,
        status: val?.status || 'not checked',
        reason: val?.reason || '',
        checked_at: val?.checked_at || 0,
      })),
      upcoming: safeUpcoming.map(e => ({
        provider: e.provider || '',
        show: e.show || '',
        performance: e.performance || '',
        tickets: e.tickets || 2,
        price: e.price ?? null,
        status: e.status || 'confirmed',
      })),
      runs: safeRuns.slice(0, 30).map(r => ({
        run_id: r.run_id || '',
        source: r.source || '',
        mode: r.mode || 'live',
        status: r.status || 'completed',
        created_at: r.created_at || 0,
        finished_at: r.finished_at || 0,
        summary: r.summary || '',
        email_status: r.email_status || '',
        confirmed_new: r.confirmed_new ?? (r.outcomes || []).filter(o => o.status === 'confirmed').length,
        outcomes: (r.outcomes || []).map(o => ({
          provider: o.provider || '',
          show: o.show || '',
          performance: o.performance || '',
          tickets: o.tickets ?? 2,
          price: o.price ?? null,
          status: o.status || '',
          reason: o.reason || '',
        })),
      })),
      preferences_version: prefVersion || 0,
      authorization: {
        free_entries: true,
        required_terms: true,
        captcha: true,
        purchases: false,
      },
    };

    if (includeOwner) {
      base.preferences = preferences || null;
    } else if (preferences) {
      base.preferences_summary = {
        ticket_count: preferences.ticket_count,
        max_price_per_ticket_usd: preferences.max_price_per_ticket_usd,
        excluded_count: (preferences.show_preferences?.excluded || []).length,
      };
    }

    return base;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      if (path === '/healthz' && method === 'GET') {
        const hb = (await this.state.storage.get('heartbeat')) || {};
        return jsonReply({ ok: true, heartbeat: hb.at || 0 });
      }

      if (path === '/public/status' && method === 'GET') {
        return jsonReply(await this.buildStatus(false));
      }

      if (path === '/auth/status' && method === 'GET') {
        return jsonReply({ authenticated: await this.isOwner(request) });
      }

      if (path === '/sync' && method === 'POST') {
        if (!(await this.isSyncAuthorized(request))) {
          return jsonReply({ error: 'Unauthorized' }, 401);
        }
        const body = await this.readJson(request, 2_000_000);
        return await this.state.blockConcurrencyWhile(async () => {
          const now = Date.now() / 1000;
          if (body.heartbeat && typeof body.heartbeat === 'object') {
            await this.state.storage.put('heartbeat', {
              at: body.heartbeat.at || now,
              host: String(body.heartbeat.host || '').slice(0, 80),
              model: String(body.heartbeat.model || 'gemini-2.5-flash').slice(0, 80),
              runner_version: String(body.heartbeat.runner_version || '1.0').slice(0, 32),
            });
          } else {
            const prev = (await this.state.storage.get('heartbeat')) || {};
            await this.state.storage.put('heartbeat', { ...prev, at: now });
          }

          if (Array.isArray(body.runs)) {
            const existing = (await this.state.storage.get('runs')) || [];
            const byId = new Map();
            for (const r of existing) if (r?.run_id) byId.set(r.run_id, r);
            for (const r of body.runs) if (r?.run_id) byId.set(r.run_id, r);
            const merged = Array.from(byId.values())
              .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
              .slice(0, 60);
            await this.state.storage.put('runs', merged);
          }

          if (Array.isArray(body.upcoming)) {
            await this.state.storage.put('upcoming', body.upcoming.slice(0, 200));
          }

          if (body.integrations && typeof body.integrations === 'object') {
            const prev = (await this.state.storage.get('integrations')) || {};
            await this.state.storage.put('integrations', { ...prev, ...body.integrations });
          }

          const currentPrefVersion = (await this.state.storage.get('preferences_version')) || 0;
          const currentPrefs = await this.state.storage.get('preferences');
          if (!currentPrefs && body.preferences && typeof body.preferences === 'object') {
            const clean = validatePreferences(body.preferences);
            await this.state.storage.put('preferences', clean);
            await this.state.storage.put('preferences_version', 1);
          }

          let pending = await this.state.storage.get('pending_run');
          if (body.ack_run_id && pending && pending.run_id === body.ack_run_id) {
            await this.state.storage.delete('pending_run');
            pending = null;
          }

          const settings = (await this.state.storage.get('settings')) || { enabled: true, changed_at: 0 };
          const prefs = await this.state.storage.get('preferences');
          const ver = (await this.state.storage.get('preferences_version')) || currentPrefVersion;

          return jsonReply({
            ok: true,
            enabled: Boolean(settings.enabled),
            preferences: prefs || null,
            preferences_version: ver,
            pending_run: pending || null,
          });
        });
      }

      // Origin check for browser mutations
      if (method !== 'GET' && method !== 'HEAD') {
        const origin = request.headers.get('Origin') || '';
        if (!PUBLIC_ORIGINS.has(origin)) {
          return jsonReply({ error: 'Invalid request origin.' }, 403);
        }
      }

      if (path === '/auth/owner' && method === 'POST') {
        const expected = this.env.BROADWAY_OWNER_TOKEN || '';
        if (!expected) return jsonReply({ error: 'Owner token is not configured.' }, 503);
        const body = await this.readJson(request, 4096);
        const [a, b] = await Promise.all([sha256Hex(body.token || ''), sha256Hex(expected)]);
        if (!timingSafeEqual(a, b)) return jsonReply({ error: 'This management link is not valid.' }, 401);
        const sessionToken = randomToken(36);
        const sessionHash = await sha256Hex(sessionToken);
        const now = Date.now() / 1000;
        const sessions = (await this.state.storage.get('sessions')) || {};
        for (const [k, exp] of Object.entries(sessions)) if (exp < now) delete sessions[k];
        sessions[sessionHash] = now + 365 * 86400;
        await this.state.storage.put('sessions', sessions);
        const secure = url.protocol === 'https:' || request.headers.get('Origin')?.startsWith('https://');
        return jsonReply(
          { ok: true },
          200,
          {
            'Set-Cookie': `${COOKIE_NAME}=${sessionToken}; HttpOnly; ${secure ? 'Secure; ' : ''}SameSite=Strict; Path=/broadway/api/; Max-Age=31536000`,
          },
        );
      }

      if (path === '/auth/logout' && method === 'POST') {
        const token = parseCookie(request.headers.get('Cookie'), COOKIE_NAME);
        if (token) {
          const hash = await sha256Hex(token);
          const sessions = (await this.state.storage.get('sessions')) || {};
          delete sessions[hash];
          await this.state.storage.put('sessions', sessions);
        }
        return jsonReply(
          { ok: true },
          200,
          { 'Set-Cookie': `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Path=/broadway/api/; Max-Age=0` },
        );
      }

      // Everything below requires owner auth
      if (!(await this.isOwner(request))) {
        return jsonReply({ error: 'Sign in required.' }, 401);
      }

      if (path === '/status' && method === 'GET') {
        return jsonReply(await this.buildStatus(true));
      }

      if (path === '/toggle' && method === 'POST') {
        const body = await this.readJson(request, 1024);
        const enabled = Boolean(body.enabled);
        await this.state.storage.put('settings', { enabled, changed_at: Date.now() / 1000 });
        return jsonReply({ enabled });
      }

      if (path === '/preferences' && method === 'GET') {
        return jsonReply((await this.state.storage.get('preferences')) || {});
      }

      if (path === '/preferences' && method === 'POST') {
        const body = await this.readJson(request, 65536);
        return await this.state.blockConcurrencyWhile(async () => {
          const existing = (await this.state.storage.get('preferences')) || {};
          const clean = validatePreferences(body, existing);
          const nextVer = ((await this.state.storage.get('preferences_version')) || 0) + 1;
          await this.state.storage.put('preferences', clean);
          await this.state.storage.put('preferences_version', nextVer);
          return jsonReply({ ok: true, preferences: clean, preferences_version: nextVer });
        });
      }

      if (path === '/runs' && method === 'POST') {
        const body = await this.readJson(request, 1024);
        const mode = body.mode === 'inspect' ? 'inspect' : 'live';
        return await this.state.blockConcurrencyWhile(async () => {
          const existing = await this.state.storage.get('pending_run');
          if (existing) return jsonReply({ error: 'A run is already queued for the local runner.' }, 409);
          const pending = {
            run_id: `remote-${Date.now()}-${randomToken(4)}`,
            mode,
            requested_at: Date.now() / 1000,
          };
          await this.state.storage.put('pending_run', pending);
          return jsonReply({ ok: true, pending_run: pending });
        });
      }

      return jsonReply({ error: 'Not found.' }, 404);
    } catch (error) {
      return jsonReply({ error: error.message || 'Request failed.' }, error.status || 400);
    }
  }
}
