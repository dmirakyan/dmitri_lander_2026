'use strict';

const $ = s => document.querySelector(s);
const PROVIDERS = [
  ['lucky_seat', 'Lucky Seat'],
  ['broadway_direct', 'Broadway Direct'],
  ['telecharge', 'Telecharge'],
];
const PROVIDER_LABEL = Object.fromEntries(PROVIDERS);

let current = null;
let canManage = false;
let prefsLoaded = false;

const esc = v =>
  String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function notice(msg) {
  $('#notice').textContent = msg || '';
  $('#notice').hidden = !msg;
}

async function api(path, body) {
  const res = await fetch('/broadway/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    if (res.status === 401) canManage = false;
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

async function action(fn) {
  try {
    notice('');
    await fn();
  } catch (err) {
    notice(err.message);
  }
}

function fmtTime(t) {
  if (!t) return 'never';
  return new Date(t * 1000).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function fmtPerf(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function fmtPrice(p) {
  if (p == null || p === '') return '—';
  const n = Number(p);
  return Number.isFinite(n) ? '$' + (Number.isInteger(n) ? n : n.toFixed(2)) : String(p);
}

function statusTag(status) {
  const s = String(status || '').toLowerCase();
  const label = {
    confirmed: 'entered',
    eligible_read_only: 'open',
    already_recorded: 'entered',
    pending_verification: 'verify email',
    verified: 'ok',
    blocked: 'blocked',
    closed: 'closed',
    skipped: 'skipped',
  }[s] || s;
  const cls = ['confirmed', 'already_recorded', 'verified', 'eligible_read_only'].includes(s)
    ? 'good'
    : ['blocked', 'failed', 'pending_verification'].includes(s)
      ? 'bad'
      : '';
  return `<span class="tag ${cls}">${esc(label)}</span>`;
}

function populatePreferencesForm(prefs) {
  if (!prefs) return;
  const f = $('#preferences-form');
  f.ticket_count.value = String(prefs.ticket_count ?? 2);
  f.max_price_per_ticket_usd.value = String(prefs.max_price_per_ticket_usd ?? 100);
  const att = prefs.attendance_preferences || {};
  f.weekday_start.value = att.weekdays?.earliest_start || '18:00';
  f.weekend_matinees.checked = Boolean(att.weekends?.matinees ?? true);
  f.weekend_evenings.checked = Boolean(att.weekends?.evenings ?? true);
  f.next_day_allowed.checked = Boolean(att.next_day_allowed ?? true);
  f.skip_trips_away.checked = Boolean(prefs.calendar?.skip_trips_away ?? true);
  f.skip_ordinary_conflicts.checked = Boolean(prefs.calendar?.skip_ordinary_conflicts ?? false);
  f.blackouts.value = (att.unavailable_date_ranges || []).map(r => `${r.start} / ${r.end}`).join('\n');
  f.prioritized.value = (prefs.show_preferences?.prioritized || []).join('\n');
  f.excluded.value = (prefs.show_preferences?.excluded || []).join('\n');
  prefsLoaded = true;
}

function renderOpenShows(runs) {
  const latest = runs.find(r => (r.outcomes || []).some(o => o.status === 'eligible_read_only' || o.status === 'confirmed'));
  const sec = $('#open-section');
  if (!latest) {
    sec.hidden = true;
    return;
  }
  const openItems = (latest.outcomes || []).filter(o => o.status === 'eligible_read_only');
  if (!openItems.length) {
    sec.hidden = true;
    return;
  }
  const grouped = new Map();
  for (const o of openItems) {
    const key = `${o.provider}|${o.show}`;
    if (!grouped.has(key)) {
      grouped.set(key, { show: o.show, provider: o.provider, price: o.price, dates: [] });
    }
    const g = grouped.get(key);
    if (o.performance) g.dates.push(o.performance);
    if (g.price == null && o.price != null) g.price = o.price;
  }
  const rows = [...grouped.values()].sort((a, b) => a.show.localeCompare(b.show));
  $('#open-title').textContent = `Open lotteries (${openItems.length} performances)`;
  $('#open-meta').textContent = `Checked ${fmtTime(latest.created_at)}`;
  $('#open-shows').innerHTML = `<table class="tbl">
    <thead><tr><th>Show</th><th>Provider</th><th>Performances</th><th>Price</th></tr></thead>
    <tbody>${rows
      .map(g => {
        const sorted = g.dates.slice().sort();
        const span = sorted.length === 1
          ? fmtPerf(sorted[0])
          : sorted.length > 1
            ? `${sorted.length} dates (${fmtPerf(sorted[0])} – ${fmtPerf(sorted[sorted.length - 1])})`
            : 'Open';
        return `<tr>
          <td><strong>${esc(g.show)}</strong></td>
          <td>${esc(PROVIDER_LABEL[g.provider] || g.provider)}</td>
          <td>${esc(span)}</td>
          <td class="num">${esc(fmtPrice(g.price))}</td>
        </tr>`;
      })
      .join('')}</tbody>
  </table>`;
  sec.hidden = false;
}

function render(data) {
  current = data;
  $('#workspace').hidden = false;
  document.querySelectorAll('[data-owner]').forEach(el => {
    el.hidden = !canManage;
  });

  const on = Boolean(data.settings?.enabled);
  const pending = data.pending_run;
  const hbAt = data.scheduler?.heartbeat || 0;
  const fresh = hbAt > 0 && Date.now() / 1000 - hbAt < 300;

  const pill = $('#status-pill');
  if (pending) {
    pill.textContent = 'Running';
    pill.className = 'pill good';
  } else if (on && fresh) {
    pill.textContent = 'Active';
    pill.className = 'pill good';
  } else if (on) {
    pill.textContent = 'Offline';
    pill.className = 'pill bad';
  } else {
    pill.textContent = 'Paused';
    pill.className = 'pill';
  }

  $('#meta-line').textContent = pending
    ? `Queued ${pending.mode} run — picking up shortly`
    : `Daily at 9:05 & 10:05 AM ET · Last sync ${fmtTime(hbAt)}`;

  $('#toggle').textContent = on ? 'Pause' : 'Resume';
  $('#toggle').setAttribute('aria-pressed', String(!on));
  $('#run').disabled = Boolean(pending);

  const byId = Object.fromEntries((data.integrations || []).map(x => [x.id, x]));
  const issues = [];
  if (on && !fresh) issues.push(`Runner heartbeat is stale (last seen ${fmtTime(hbAt)}).`);
  if (byId.email?.status === 'failed') issues.push(`Batch email failed: ${byId.email.reason}`);
  const alertEl = $('#health-alert');
  alertEl.textContent = issues.join(' ');
  alertEl.hidden = issues.length === 0;

  const ps = data.preferences_summary;
  $('#prefs-summary').textContent = ps
    ? `${ps.ticket_count} tickets · max ${fmtPrice(ps.max_price_per_ticket_usd)} · ${ps.excluded_count} excluded`
    : '';

  const upcoming = data.upcoming || [];
  $('#upcoming-title').textContent = upcoming.length
    ? `Upcoming entries (${upcoming.length})`
    : 'Upcoming entries';
  $('#upcoming').innerHTML = upcoming.length
    ? `<table class="tbl">
        <thead><tr><th>Show</th><th>Performance</th><th>Provider</th><th>Price</th></tr></thead>
        <tbody>${upcoming
          .map(
            e => `<tr>
              <td><strong>${esc(e.show)}</strong></td>
              <td>${esc(fmtPerf(e.performance))}</td>
              <td>${esc(PROVIDER_LABEL[e.provider] || e.provider)}</td>
              <td class="num">${esc(fmtPrice(e.price))} × ${esc(e.tickets || 2)}</td>
            </tr>`,
          )
          .join('')}</tbody>
      </table>`
    : `<p class="empty">No confirmed entries yet${on ? ' — next scheduled run at 9:05 AM ET.' : '.'}</p>`;

  const runs = data.runs || [];
  renderOpenShows(runs);

  $('#providers').innerHTML = PROVIDERS.map(([id, name]) => {
    const item = byId[id] || { status: 'not checked', reason: '' };
    const cleanReason = (item.reason || '')
      .replace(/\s*via relay\.py broadway login \w+/i, '')
      .replace(/^Inspected all \d+ (?:NYC )?Broadway shows on [^:]+:\s*/i, '')
      .replace(/^Inspected all \d+ NYC shows on [^:]+:\s*/i, '');
    return `<article class="provider">
      <div class="provider-top">
        <strong>${esc(name)}</strong>
        ${statusTag(item.status)}
      </div>
      <p title="${esc(item.reason || '')}">${esc(cleanReason || 'Not checked yet')}</p>
    </article>`;
  }).join('');

  const shownRuns = runs.slice(0, 8);
  $('#runs-meta').textContent = runs.length ? `Last ${shownRuns.length}` : '';
  $('#runs').innerHTML = shownRuns.length
    ? shownRuns
        .map(r => {
          const outcomes = r.outcomes || [];
          const confirmed = r.confirmed_new ?? outcomes.filter(o => o.status === 'confirmed').length;
          const openCount = outcomes.filter(o => o.status === 'eligible_read_only').length;
          const blocked = outcomes.filter(o => ['blocked', 'uncertain', 'pending_verification'].includes(o.status)).length;
          const closed = outcomes.filter(o => o.status === 'closed').length;
          const parts = [];
          if (confirmed) parts.push(`<strong>${confirmed} entered</strong>`);
          if (openCount) parts.push(`${openCount} open`);
          if (blocked) parts.push(`${blocked} blocked`);
          if (closed) parts.push(`${closed} closed`);
          if (!parts.length) parts.push('0 entered');

          const rank = { confirmed: 0, pending_verification: 1, blocked: 2, eligible_read_only: 3, already_recorded: 4, skipped: 5, closed: 6 };
          const ordered = outcomes.slice().sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9));

          return `<details class="run-row">
            <summary>
              <span class="run-main">
                <strong>${esc(fmtTime(r.created_at))}</strong>
                ${r.mode === 'inspect' ? '<span class="tag">check</span>' : ''}
              </span>
              <span class="run-stats">${parts.join(' · ')}</span>
            </summary>
            ${
              ordered.length
                ? `<div class="run-body"><table class="tbl">
                    <thead><tr><th>Show</th><th>Performance</th><th>Provider</th><th>Status</th></tr></thead>
                    <tbody>${ordered
                      .map(
                        o => `<tr>
                          <td>${esc(o.show || '—')}</td>
                          <td>${esc(fmtPerf(o.performance))}</td>
                          <td>${esc(PROVIDER_LABEL[o.provider] || o.provider)}</td>
                          <td>${statusTag(o.status)}</td>
                        </tr>`,
                      )
                      .join('')}</tbody>
                  </table></div>`
                : ''
            }
          </details>`;
        })
        .join('')
    : '<p class="empty">No runs recorded yet.</p>';

  if (canManage && data.preferences && !prefsLoaded) {
    populatePreferencesForm(data.preferences);
  }
}

async function refresh() {
  try {
    render(await api(canManage ? 'status' : 'public/status'));
  } catch (err) {
    if (!canManage) render(await api('public/status'));
    else throw err;
  }
}

async function start() {
  await action(async () => {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const ownerToken = fragment.get('owner');
    if (ownerToken) {
      history.replaceState(null, '', location.pathname + location.search);
      try {
        await api('auth/owner', { token: ownerToken });
      } catch (err) {
        notice(err.message);
      }
    }
    const auth = await api('auth/status');
    canManage = Boolean(auth.authenticated);
    await refresh();
  });
}

$('#toggle').onclick = () =>
  action(async () => {
    await api('toggle', { enabled: !current?.settings?.enabled });
    await refresh();
  });

$('#run').onclick = () =>
  action(async () => {
    await api('runs', { mode: 'live' });
    await refresh();
    notice('Live run queued — dm-bot will pick it up within a minute.');
  });

$('#logout').onclick = () =>
  action(async () => {
    await api('auth/logout', {});
    location.reload();
  });

$('#preferences-form').onsubmit = e => {
  e.preventDefault();
  action(async () => {
    const f = e.target;
    const ranges = f.blackouts.value
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean)
      .map(line => {
        const parts = line.split('/').map(s => s.trim());
        if (parts.length !== 2 || parts.some(d => !/^\d{4}-\d{2}-\d{2}$/.test(d)) || parts[0] > parts[1]) {
          throw new Error('Use YYYY-MM-DD / YYYY-MM-DD for each blackout range.');
        }
        return { start: parts[0], end: parts[1], inclusive: true, reason: 'Dashboard preference' };
      });
    const lines = text => text.split('\n').map(s => s.trim()).filter(Boolean);

    const result = await api('preferences', {
      ticket_count: Number(f.ticket_count.value),
      max_price_per_ticket_usd: Number(f.max_price_per_ticket_usd.value),
      attendance_preferences: {
        timezone: 'America/New_York',
        weekdays: { earliest_start: f.weekday_start.value },
        weekends: {
          matinees: f.weekend_matinees.checked,
          evenings: f.weekend_evenings.checked,
        },
        next_day_allowed: f.next_day_allowed.checked,
        unavailable_date_ranges: ranges,
      },
      calendar: {
        skip_trips_away: f.skip_trips_away.checked,
        skip_ordinary_conflicts: f.skip_ordinary_conflicts.checked,
      },
      show_preferences: {
        prioritized: lines(f.prioritized.value),
        excluded: lines(f.excluded.value),
      },
    });
    populatePreferencesForm(result.preferences);
    notice('Saved — syncs to dm-bot within a minute.');
  });
};

window.addEventListener('hashchange', () => {
  if (new URLSearchParams(location.hash.slice(1)).has('owner')) start();
});

start();
setInterval(() => {
  if (!$('#workspace').hidden) refresh().catch(err => notice(err.message));
}, 15000);
