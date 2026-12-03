'use strict';

const $ = s => document.querySelector(s);
const FLOW_NAMES = {
  lucky_seat: 'Lucky Seat',
  broadway_direct: 'Broadway Direct',
  telecharge: 'Telecharge',
  calendar: 'Availability',
  email: 'Batch emails',
  gemini: 'Gemini agent',
  captcha: 'CAPTCHA (2Captcha)',
  scheduler: 'dot-relay scheduler',
};

let current = null;
let canManage = false;
let prefsLoaded = false;

const esc = value =>
  String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function notice(message) {
  $('#notice').textContent = message || '';
  $('#notice').hidden = !message;
}

async function api(path, body) {
  const response = await fetch('/broadway/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401) canManage = false;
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
  if (!t) return 'Not yet synced';
  return new Date(t * 1000).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function fmtPerformance(iso) {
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

function render(data) {
  current = data;
  $('#workspace').hidden = false;
  document.querySelectorAll('[data-owner]').forEach(el => {
    el.hidden = !canManage;
  });
  $('#access-label').textContent = canManage ? 'YOUR CONTROLS' : 'BROADWAY ACTIVITY';

  const on = Boolean(data.settings?.enabled);
  $('#toggle').setAttribute('aria-checked', String(on));
  $('#runner-state').textContent = on ? 'On. Watching your lotteries.' : 'Paused.';

  const pending = data.pending_run;
  if (pending) {
    $('#runner-detail').textContent = `Queued ${pending.mode} run (${pending.run_id}) — waiting for dot-relay runner to pick it up.`;
  } else if (on) {
    $('#runner-detail').textContent = canManage
      ? 'Runs automatically at 9:05 & 10:05 AM Eastern. Toggle off anytime to pause.'
      : 'Scheduled daily lottery entries are active.';
  } else {
    $('#runner-detail').textContent = canManage
      ? 'Automatic entries are paused. Switch on or trigger a manual run.'
      : 'Automatic entries are currently paused.';
  }

  $('#schedule').textContent = data.schedule || '09:05 & 10:05 AM Eastern · daily';
  const hbAt = data.scheduler?.heartbeat || 0;
  const fresh = hbAt > 0 && Date.now() / 1000 - hbAt < 300;
  $('#heartbeat').textContent = hbAt
    ? `Runner heartbeat: ${fmtTime(hbAt)}${data.scheduler?.host ? ' · ' + data.scheduler.host : ''}`
    : 'Waiting for first runner sync';
  $('#runner-meta').textContent = `Powered by ${data.scheduler?.model || 'gemini-2.5-flash'} + local Playwright via dot-relay.`;

  $('#run').disabled = Boolean(pending);
  $('#inspect').disabled = Boolean(pending);

  const byId = Object.fromEntries((data.integrations || []).map(x => [x.id, x]));
  byId.scheduler = {
    status: fresh ? 'online' : hbAt ? 'stale' : 'not synced',
    reason: data.schedule || '09:05 & 10:05 AM Eastern',
    checked_at: hbAt,
  };

  $('#flows').innerHTML = Object.entries(FLOW_NAMES)
    .map(([id, name]) => {
      const item = byId[id] || { status: 'not checked', reason: '' };
      const good = ['verified', 'sent', 'online', 'checked', 'ok'].includes(item.status);
      const bad = ['blocked', 'failed', 'uncertain', 'error', 'stale'].includes(item.status);
      return `<article class="flow"><span class="badge ${good ? 'good' : bad ? 'bad' : ''}">${esc(item.status)}</span><h3>${esc(name)}</h3><p>${esc(item.reason || fmtTime(item.checked_at))}</p></article>`;
    })
    .join('');

  const upcoming = data.upcoming || [];
  $('#upcoming-title').textContent = `${upcoming.length} upcoming confirmed ${upcoming.length === 1 ? 'entry' : 'entries'}`;
  $('#upcoming').innerHTML = upcoming.length
    ? upcoming
        .map(
          e =>
            `<div class="run"><strong>${esc(e.show)}</strong><p>${esc(FLOW_NAMES[e.provider] || e.provider)} · ${esc(fmtPerformance(e.performance))} · ${esc(e.tickets)} tickets${e.price != null ? ' · $' + esc(e.price) : ''} · ${esc(e.status)}</p></div>`,
        )
        .join('')
    : '<p class="muted">No upcoming confirmed entries recorded yet.</p>';

  const runs = data.runs || [];
  $('#runs').innerHTML = runs.length
    ? runs
        .map(r => {
          const confirmed = r.confirmed_new ?? (r.outcomes || []).filter(o => o.status === 'confirmed').length;
          const unresolved = (r.outcomes || []).filter(o => ['blocked', 'uncertain', 'pending_verification'].includes(o.status)).length;
          const good = ['completed', 'ok'].includes(r.status);
          const bad = ['failed', 'blocked'].includes(r.status);
          return `<article class="run">
            <div class="run-top">
              <strong>${esc(fmtTime(r.created_at))}</strong>
              <span class="badge ${good ? 'good' : bad ? 'bad' : ''}">${esc(r.status)} · ${esc(r.mode)}${r.email_status ? ' · email ' + esc(r.email_status) : ''}</span>
            </div>
            <p>${confirmed} confirmed · ${unresolved} unresolved · ${esc(r.run_id)}</p>
            ${r.summary ? `<p>${esc(r.summary)}</p>` : ''}
            ${
              (r.outcomes || []).length
                ? `<details><summary>View ${(r.outcomes || []).length} outcomes</summary><table><tbody>${r.outcomes
                    .map(
                      o =>
                        `<tr><td>${esc(FLOW_NAMES[o.provider] || o.provider)}</td><td>${esc(o.show || '—')}</td><td>${esc(fmtPerformance(o.performance))}</td><td>${esc(o.status)}</td><td>${esc(o.reason)}</td></tr>`,
                    )
                    .join('')}</tbody></table></details>`
                : ''
            }
          </article>`;
        })
        .join('')
    : '<p class="muted">No batches recorded yet.</p>';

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

$('#inspect').onclick = () =>
  action(async () => {
    await api('runs', { mode: 'inspect' });
    await refresh();
    notice('Read-only inspection queued. Your Mac runner will pick it up shortly.');
  });

$('#run').onclick = () =>
  action(async () => {
    await api('runs', { mode: 'live' });
    await refresh();
    notice('Live lottery run queued. Your Mac runner will pick it up shortly.');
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
          throw new Error('Use YYYY-MM-DD / YYYY-MM-DD for each unavailable range.');
        }
        return { start: parts[0], end: parts[1], inclusive: true, reason: 'Dashboard preference' };
      });
    const lines = text =>
      text
        .split('\n')
        .map(s => s.trim())
        .filter(Boolean);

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
    notice('Preferences saved. Your Mac runner will sync them automatically.');
  });
};

window.addEventListener('hashchange', () => {
  if (new URLSearchParams(location.hash.slice(1)).has('owner')) start();
});

start();
setInterval(() => {
  if (!$('#workspace').hidden) refresh().catch(err => notice(err.message));
}, 15000);
