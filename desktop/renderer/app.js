const REFRESH_MS = 2 * 60 * 1000; // cheap: only changed calendars are downloaded again
const AGENDA_DAYS = 14;

const $ = (id) => document.getElementById(id);
const { t } = window.i18n;
const fmt = (opts) => new Intl.DateTimeFormat(window.i18n.locale(), opts);
let fmtTime, fmtDayLong, fmtDayShort;
function makeFormatters() {
  fmtTime = fmt({ hour: '2-digit', minute: '2-digit' });
  fmtDayLong = fmt({ weekday: 'long', day: 'numeric', month: 'long' });
  fmtDayShort = fmt({ weekday: 'short', day: 'numeric', month: 'short' });
}
makeFormatters();

const state = {
  events: [],
  byDay: new Map(),
  hasCalendars: false,
  loading: false,
  error: null,
  updatedAt: null,
  viewMonth: startOfMonth(new Date()),
  selected: null, // day key or null (= upcoming)
  view: 'full', // 'full' | 'next'
};

function key(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fromKey(k) {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function startOfMonth(d) {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
function addDays(d, n) {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/* ---------- data ---------- */

function indexEvents(raw) {
  const byDay = new Map();
  const events = raw.map((e) => ({ ...e, start: new Date(e.start), end: new Date(e.end) }));
  for (const ev of events) {
    let first, last;
    if (ev.allDay) {
      first = fromKey(ev.startDay);
      last = addDays(fromKey(ev.endDay), -1);
      if (last < first) last = first;
    } else {
      first = new Date(ev.start.getFullYear(), ev.start.getMonth(), ev.start.getDate());
      const endIncl = new Date(Math.max(ev.start.getTime(), ev.end.getTime() - 1));
      last = new Date(endIncl.getFullYear(), endIncl.getMonth(), endIncl.getDate());
    }
    for (let d = first; d <= last; d = addDays(d, 1)) {
      const k = key(d);
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(ev);
    }
  }
  for (const list of byDay.values()) {
    list.sort((a, b) => (b.allDay - a.allDay) || (a.start - b.start));
  }
  state.events = events;
  state.byDay = byDay;
}

async function refresh(force = false) {
  const [urls, g, m] = await Promise.all([window.widget.getCalendars(), window.widget.google.status(), window.widget.microsoft.status()]);
  const anyEnabled = (s) => s.accounts.some((acc) => acc.calendars.some((c) => c.enabled));
  state.hasCalendars = urls.length > 0 || anyEnabled(g) || anyEnabled(m);
  if (!state.hasCalendars) {
    state.events = [];
    state.byDay = new Map();
    render();
    return;
  }
  state.loading = true;
  $('btnRefresh').classList.add('spinning');
  try {
    const res = await window.widget.fetchEvents(force === true);
    indexEvents(res.events);
    state.error = res.errors.length ? res.errors.join(' · ') : null;
    state.updatedAt = new Date(res.updatedAt);
  } catch (err) {
    state.error = err.message || String(err);
  } finally {
    state.loading = false;
    $('btnRefresh').classList.remove('spinning');
    render();
  }
}

/* ---------- render ---------- */

function renderHeader(now) {
  $('todayNum').textContent = now.getDate();
  $('todayWd').textContent = fmt({ weekday: 'long' }).format(now);
  $('todayMy').textContent = fmt({ month: 'long', year: 'numeric' }).format(now);
}

function renderMonth(now) {
  const grid = $('grid');
  grid.replaceChildren();
  const vm = state.viewMonth;
  $('monthLabel').textContent = fmt({ month: 'long', year: 'numeric' }).format(vm);

  // Monday-first week header
  const monday = new Date(2024, 0, 1);
  for (let i = 0; i < 7; i++) {
    grid.append(el('div', 'dow', fmt({ weekday: 'narrow' }).format(addDays(monday, i))));
  }

  const offset = (vm.getDay() + 6) % 7;
  const start = addDays(vm, -offset);
  const todayKey = key(now);
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i);
    if (i >= 35 && d.getMonth() !== vm.getMonth()) break;
    const k = key(d);
    const b = el('button', 'day', d.getDate());
    if (d.getMonth() !== vm.getMonth()) b.classList.add('other');
    if (d.getDay() === 0 || d.getDay() === 6) b.classList.add('weekend');
    if (k === todayKey) b.classList.add('today');
    if (k === state.selected) b.classList.add('selected');
    b.setAttribute('aria-label', fmtDayLong.format(d));

    const evs = state.byDay.get(k);
    if (evs?.length) {
      const dots = el('span', 'dots');
      const colors = [...new Set(evs.map((e) => e.color))].slice(0, 3);
      for (const c of colors) {
        const dot = el('i');
        dot.style.background = c;
        dots.append(dot);
      }
      b.append(dots);
    }
    b.addEventListener('click', () => {
      state.selected = state.selected === k ? null : k;
      if (d.getMonth() !== vm.getMonth()) state.viewMonth = startOfMonth(d);
      render();
    });
    grid.append(b);
  }
}

function eventRow(ev, dayKey, now) {
  const row = el('div', 'ev');
  const bar = el('span', 'bar');
  bar.style.background = ev.color;

  let timeLabel;
  if (ev.allDay) timeLabel = t('allDay');
  else if (key(ev.start) === dayKey) timeLabel = fmtTime.format(ev.start);
  else if (key(new Date(ev.end - 1)) === dayKey) timeLabel = `→ ${fmtTime.format(ev.end)}`;
  else timeLabel = t('allDay');

  const body = el('div');
  body.append(el('div', 'title', ev.title));
  const meta = [];
  if (!ev.allDay && key(ev.start) === dayKey) meta.push(t('until', { time: fmtTime.format(ev.end) }));
  const place = displayLocation(ev);
  if (place) meta.push(place);
  if (meta.length) body.append(el('div', 'loc', meta.join(' · ')));

  row.append(bar, el('div', 'time', timeLabel), body);
  makeOpenable(row, ev);
  if (ev.meetUrl && !(dayKey === key(now) && ev.end <= now)) row.append(joinButton(ev.meetUrl, 'icon'));
  row.title = `${ev.title}\n${ev.calendar}${place ? `\n${place}` : ''}`;

  if (dayKey === key(now) && !ev.allDay) {
    if (ev.end <= now) row.classList.add('past');
    else if (ev.start <= now) row.classList.add('now');
  }
  return row;
}

function groupTitle(d, now) {
  const k = key(d);
  const today = key(now);
  const tomorrow = key(addDays(now, 1));
  const label = k === today ? `${t('today')} · ${fmtDayShort.format(d)}` : k === tomorrow ? `${t('tomorrow')} · ${fmtDayShort.format(d)}` : fmtDayLong.format(d);
  const h = el('div', 'group-title', label);
  if (k === today) h.classList.add('is-today');
  return h;
}

function renderAgenda(now) {
  const agenda = $('agenda');
  agenda.replaceChildren();

  if (!state.hasCalendars) {
    const box = el('div', 'empty');
    box.append(el('div', null, t('noCalendars')));
    const btn = el('button', 'btn', t('connect'));
    btn.addEventListener('click', openSettings);
    box.append(btn);
    agenda.append(box);
    return;
  }

  if (state.selected) {
    const d = fromKey(state.selected);
    agenda.append(groupTitle(d, now));
    const evs = state.byDay.get(state.selected) || [];
    if (!evs.length) agenda.append(el('div', 'empty', t('noEvents')));
    for (const ev of evs) agenda.append(eventRow(ev, state.selected, now));
    return;
  }

  let any = false;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (let i = 0; i < AGENDA_DAYS; i++) {
    const d = addDays(today, i);
    const k = key(d);
    const evs = state.byDay.get(k) || [];
    if (!evs.length) continue;
    any = true;
    agenda.append(groupTitle(d, now));
    for (const ev of evs) agenda.append(eventRow(ev, k, now));
  }
  if (!any && !state.loading) agenda.append(el('div', 'empty', t('noEventsDays', { n: AGENDA_DAYS })));
}

function relative(target, now) {
  const mins = Math.round((target - now) / 60000);
  if (mins < 1) return t('now');
  if (mins < 60) return t('inMin', { m: mins });
  const days = Math.round((fromKey(key(target)) - fromKey(key(now))) / 86400000);
  // Today and tomorrow: countdown in hours (the day itself is already in the "when" line)
  if (days <= 1) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m && h < 10 ? t('inHMin', { h, m }) : t('inH', { h });
  }
  return t('inDays', { d: days });
}

function dayLabel(d, now) {
  const k = key(d);
  if (k === key(now)) return t('today');
  if (k === key(addDays(now, 1))) return t('tomorrow');
  return fmtDayShort.format(d);
}

function renderNext(now) {
  const box = $('next');
  box.replaceChildren();

  if (!state.hasCalendars) {
    const empty = el('div', 'empty');
    empty.append(el('div', null, t('noCalendars')));
    const btn = el('button', 'btn', t('connect'));
    btn.addEventListener('click', openSettings);
    empty.append(btn);
    box.append(empty);
    return;
  }

  // state.events is sorted by start
  const current = state.events.find((e) => !e.allDay && e.start <= now && e.end > now);
  const upcoming = state.events.filter((e) => e.start > now).slice(0, 2);

  if (current) {
    const row = el('div', 'next-now');
    const dot = el('i');
    dot.style.background = current.color;
    row.append(dot, el('span', 'next-now-text', t('inProgress', { title: current.title, time: fmtTime.format(current.end) })));
    if (current.meetUrl) row.append(joinButton(current.meetUrl, 'chip'));
    row.title = current.title;
    makeOpenable(row, current);
    box.append(row);
  }

  if (!upcoming.length) {
    if (!state.loading) box.append(el('div', 'empty', t('noUpcoming')));
    return;
  }

  upcoming.forEach((ev, i) => box.append(nextCard(ev, i === 0 ? t('nextEvent') : t('after'), now, i > 0)));
}

function nextCard(ev, label, now, secondary) {
  const card = el('div', secondary ? 'next-card secondary' : 'next-card');
  const bar = el('span', 'bar');
  bar.style.background = ev.color;
  const body = el('div', 'next-body');
  const top = el('div', 'next-top');
  top.append(el('span', 'next-label', label), el('span', 'next-rel', relative(ev.start, now)));
  body.append(top, el('div', 'next-title', ev.title));
  const when = ev.allDay
    ? `${dayLabel(ev.start, now)} · ${t('allDayLong')}`
    : `${dayLabel(ev.start, now)} · ${fmtTime.format(ev.start)} – ${fmtTime.format(ev.end)}`;
  body.append(el('div', 'next-when', when));
  const place = displayLocation(ev);
  if (place && !secondary) body.append(el('div', 'next-loc', place));
  if (ev.meetUrl) body.append(joinButton(ev.meetUrl, secondary ? 'chip' : 'full'));
  card.append(bar, body);
  makeOpenable(card, ev);
  card.title = `${ev.title}\n${ev.calendar}${place ? `\n${place}` : ''}`;
  return card;
}

/* ---------- video calls ---------- */

const VIDEO_ICON = '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="13" height="12" rx="2.5"/><path d="M16 10.5l5-3v9l-5-3z"/></svg>';

function meetingProvider(url) {
  const host = new URL(url).hostname;
  if (host === 'meet.google.com') return 'Meet';
  if (host.endsWith('zoom.us')) return 'Zoom';
  return 'Teams';
}

/** style: 'full' (button with text), 'chip' (small, with text), 'icon' (icon only) */
function joinButton(url, style) {
  const b = el('button', `join join-${style}`);
  b.innerHTML = VIDEO_ICON;
  const text = t('joinProvider', { p: meetingProvider(url) });
  if (style === 'icon') b.setAttribute('aria-label', text);
  else b.append(el('span', null, style === 'chip' ? t('join') : text));
  b.title = t('joinBrowser', { p: meetingProvider(url) });
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    window.widget.openMeeting(url);
  });
  return b;
}

// Teams and Zoom invites often put the call link in the location: don't show it as a place
function displayLocation(ev) {
  if (!ev.location) return '';
  return /^https?:\/\//i.test(ev.location.trim()) ? '' : ev.location;
}

function renderFooter() {
  const foot = $('foot');
  foot.classList.toggle('error', !!state.error);
  if (state.error) foot.textContent = t('error', { e: state.error });
  else if (state.loading && !state.updatedAt) foot.textContent = t('loading');
  else if (state.updatedAt) foot.textContent = t('updated', { time: fmtTime.format(state.updatedAt) });
  else foot.textContent = t('rightClick');
}

let lastFit = 0;
function fitCompactHeight() {
  if (state.view !== 'next' || !$('settings').hidden) return;
  const h = document.querySelector('.head').offsetHeight + $('next').offsetHeight + $('foot').offsetHeight;
  if (Math.abs(h - lastFit) > 2) {
    lastFit = h;
    window.widget.fitHeight(h);
  }
}

function render() {
  const now = new Date();
  document.body.classList.toggle('view-next', state.view === 'next');
  renderHeader(now);
  if (state.view === 'next') {
    renderNext(now);
    requestAnimationFrame(fitCompactHeight);
  } else {
    renderMonth(now);
    renderAgenda(now);
  }
  renderFooter();
}

/* ---------- settings ---------- */

// selection: calendar id -> checked, kept across re-renders until Save
const gState = { status: null, busy: false, busyLabel: null, error: null, selection: new Map() };

// IPC errors arrive as "Error invoking remote method 'x': Error: message"
const ipcMessage = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** Runs an account action (sign in, sync…) for Google (gState) or Microsoft (msState). */
async function providerAction(st, rerender, fn, label = null) {
  st.busy = true;
  st.busyLabel = label;
  st.error = null;
  rerender();
  try {
    st.status = await fn();
  } catch (err) {
    st.error = ipcMessage(err);
  } finally {
    st.busy = false;
    rerender();
  }
}

const msState = { status: null, busy: false, busyLabel: null, error: null, selection: new Map() };

function renderMicrosoft() {
  const s = msState.status;
  const box = $('msBox');
  const show = !!s?.available;
  box.hidden = !show;
  $('msTitle').hidden = !show;
  if (!show) return;
  box.replaceChildren();
  const m = window.widget.microsoft;
  const act = (fn, label) => providerAction(msState, renderMicrosoft, fn, label);
  for (const acc of s.accounts) box.append(accountBlock(acc, m, msState, renderMicrosoft));
  const signingIn = msState.busy && msState.busyLabel === 'signin';
  const add = el('button', s.accounts.length ? 'btn ghost add-account' : 'btn ms-btn',
    signingIn ? t('finishInBrowser') : s.accounts.length ? t('msAdd') : t('msSignIn'));
  add.disabled = msState.busy;
  add.addEventListener('click', () => act(() => m.signIn(), 'signin'));
  box.append(add);
  if (s.accounts.some((a) => !a.expired)) {
    const links = el('div', 'row links');
    const sync = el('button', 'link', msState.busyLabel === 'sync' && msState.busy ? t('syncing') : t('syncLists'));
    sync.disabled = msState.busy;
    sync.addEventListener('click', () => act(m.sync, 'sync'));
    links.append(sync);
    box.append(links);
  }
  if (msState.error) box.append(el('div', 'err', msState.error));
}

async function googleAction(fn, label = null) {
  gState.busy = true;
  gState.busyLabel = label;
  gState.error = null;
  renderGoogle();
  try {
    gState.status = await fn();
  } catch (err) {
    gState.error = ipcMessage(err);
  } finally {
    gState.busy = false;
    renderGoogle();
  }
}

function renderGoogle() {
  const box = $('googleBox');
  const s = gState.status;
  if (!s) return;
  box.replaceChildren();

  const g = window.widget.google;
  if (!s.hasClient) {
    box.append(el('p', 'hint', t('oauthHint')));
    const row = el('div', 'row');
    const imp = el('button', 'btn small', t('importJson'));
    imp.disabled = gState.busy;
    imp.addEventListener('click', () => googleAction(g.importClient));
    const open = el('button', 'btn small ghost', t('openCloud'));
    open.addEventListener('click', g.openConsole);
    row.append(imp, open);
    box.append(row);
  } else {
    for (const acc of s.accounts) box.append(accountBlock(acc));

    const signingIn = gState.busy && gState.busyLabel === 'signin';
    const add = el('button', s.accounts.length ? 'btn ghost add-account' : 'btn google-btn',
      signingIn ? t('finishInBrowser') : s.accounts.length ? t('addAccount') : t('signInGoogle'));
    add.disabled = gState.busy;
    add.addEventListener('click', () => googleAction(() => g.signIn(), 'signin'));
    box.append(add);

    const links = el('div', 'row');
    if (s.accounts.some((a) => !a.expired)) {
      const sync = el('button', 'link', gState.busyLabel === 'sync' && gState.busy ? t('syncing') : t('syncLists'));
      sync.disabled = gState.busy;
      sync.addEventListener('click', () => googleAction(g.sync, 'sync'));
      links.append(sync);
    }
    // Own OAuth client: optional, for people who prefer their Google Cloud project
    const change = el('button', 'link', s.custom ? t('changeOauth') : t('ownOauth'));
    change.disabled = gState.busy;
    change.addEventListener('click', () => {
      if (s.accounts.length && !confirm(t('reloginWarning'))) return;
      googleAction(g.importClient);
    });
    links.append(change);
    if (s.custom && s.builtin) {
      const back = el('button', 'link', t('builtinOauth'));
      back.disabled = gState.busy;
      back.addEventListener('click', () => {
        if (s.accounts.length && !confirm(t('reloginWarning'))) return;
        googleAction(g.useBuiltin);
      });
      links.append(back);
    }
    links.classList.add('links');
    box.append(links);
  }
  if (gState.error) box.append(el('div', 'err', gState.error));
}

const selKey = (email, id) => `${email}\n${id}`;

function accountBlock(acc, provider = window.widget.google, st = gState, rerender = renderGoogle) {
  const g = provider;
  const googleAction = (fn, label) => providerAction(st, rerender, fn, label);
  const block = el('div', 'acct');

  const row = el('div', 'row');
  const name = el('div', 'account');
  name.append(el('small', null, acc.expired ? t('expiredAccount') : t('connected')), document.createTextNode(acc.email));
  row.append(name);
  if (acc.expired) {
    const again = el('button', 'btn small', t('signIn'));
    again.disabled = st.busy;
    again.addEventListener('click', () => googleAction(() => g.signIn(acc.email), 'signin'));
    row.append(again);
  }
  const out = el('button', 'btn small ghost', t('signOut'));
  out.title = t('disconnect', { email: acc.email });
  out.disabled = st.busy;
  out.addEventListener('click', () => googleAction(() => g.signOut(acc.email)));
  row.append(out);
  block.append(row);

  const list = el('div', 'cal-list');
  if (acc.expired) list.classList.add('dim');
  for (const c of acc.calendars) {
    const item = el('label', 'cal-item');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.dataset.email = acc.email;
    cb.value = c.id;
    const k = selKey(acc.email, c.id);
    cb.checked = st.selection.get(k) ?? c.enabled;
    cb.addEventListener('change', () => st.selection.set(k, cb.checked));
    const sw = el('span', 'swatch');
    sw.style.background = c.color;
    item.append(cb, sw, el('span', 'name', c.name));
    if (c.primary) item.append(el('span', 'tag', t('primary')));
    list.append(item);
  }
  if (!acc.calendars.length) list.append(el('div', 'empty', t('noCalendarsList')));
  block.append(list);
  return block;
}

async function openSettings() {
  closeDetails();
  const urls = await window.widget.getCalendars();
  $('urls').value = urls.join('\n');
  $('icalBox').open = urls.length > 0;
  for (const r of document.querySelectorAll('input[name=view]')) r.checked = r.value === state.view;
  $('reminder').value = String(await window.widget.getReminder());
  for (const r of document.querySelectorAll('input[name=theme]')) r.checked = r.value === window.glassTheme.current();
  langAtOpen = window.i18n.lang();
  for (const r of document.querySelectorAll('input[name=lang]')) r.checked = r.value === langAtOpen;
  themeAtOpen = window.glassTheme.current();
  colorsAtOpen = window.glassTheme.colorScheme();
  for (const r of document.querySelectorAll('input[name=colors]')) r.checked = r.value === colorsAtOpen;
  clarityAtOpen = window.glassTheme.clarity();
  $('clarity').value = clarityAtOpen;
  showClarity();
  gState.status = await window.widget.google.status();
  msState.status = await window.widget.microsoft.status();
  msState.error = null;
  msState.selection = new Map();
  renderMicrosoft();
  gState.error = null;
  gState.selection = new Map();
  renderGoogle();
  window.widget.settingsOpen(true);
  $('settings').hidden = false;
  showStep();
}

/* First run: the settings panel in two steps (language and look, then calendars) */
let setup = { on: false, step: 1 };
function showStep() {
  const box = $('settings');
  box.classList.toggle('setup', setup.on);
  for (const e of box.querySelectorAll('[data-step]')) e.classList.toggle('step-hidden', setup.on && Number(e.dataset.step) !== setup.step);
  $('settingsTitle').dataset.i18n = setup.on ? 'welcome' : 'settings';
  $('settingsTitle').textContent = t($('settingsTitle').dataset.i18n);
  $('setupStep').hidden = !setup.on;
  $('setupStep').textContent = setup.on ? t('step' + setup.step) : '';
  $('btnCancel').hidden = setup.on;
  $('btnBack').hidden = !setup.on || setup.step === 1;
  $('btnNext').hidden = !setup.on || setup.step === 2;
  $('btnSave').hidden = setup.on && setup.step === 1;
  $('btnSave').textContent = t(setup.on ? 'start' : 'save');
  box.querySelector('.settings-scroll').scrollTop = 0;
}
$('btnNext').addEventListener('click', () => {
  setup.step = 2;
  showStep();
});
$('btnBack').addEventListener('click', () => {
  setup.step = 1;
  showStep();
});
function closeSettings() {
  if ($('settings').hidden) return;
  $('settings').hidden = true;
  window.widget.settingsOpen(false);
  lastFit = 0; // the main process restored the default height
  render();
}

$('btnSave').addEventListener('click', async () => {
  const urls = $('urls').value.split(/\r?\n/).map((u) => u.trim()).filter(Boolean);
  const bad = urls.find((u) => !/^(https?|webcal):\/\//i.test(u));
  if (bad) {
    alert(t('badUrl', { url: bad }));
    return;
  }
  await window.widget.setCalendars(urls.map((u) => u.replace(/^webcal:/i, 'https:')));
  if (gState.status?.accounts?.length) {
    const selection = {};
    for (const acc of gState.status.accounts) selection[acc.email] = [];
    for (const cb of document.querySelectorAll('#googleBox .cal-item input:checked')) selection[cb.dataset.email]?.push(cb.value);
    await window.widget.google.setEnabled(selection);
  }
  if (msState.status?.accounts?.length) {
    const selection = {};
    for (const acc of msState.status.accounts) selection[acc.email] = [];
    for (const cb of document.querySelectorAll('#msBox .cal-item input:checked')) selection[cb.dataset.email]?.push(cb.value);
    await window.widget.microsoft.setEnabled(selection);
  }
  const lang = document.querySelector('input[name=lang]:checked')?.value || window.i18n.lang();
  await window.widget.setLang(lang);
  langAtOpen = lang;
  const colors = document.querySelector('input[name=colors]:checked')?.value || 'auto';
  await window.widget.setColorScheme(colors);
  colorsAtOpen = colors;
  await window.widget.setClarity(Number($('clarity').value));
  clarityAtOpen = Number($('clarity').value);
  if (setup.on) {
    setup.on = false;
    await window.widget.setupDone();
  }
  const theme = document.querySelector('input[name=theme]:checked')?.value || 'clear';
  window.glassTheme.apply(theme);
  // May recreate the window (only a new window can switch transparency on or off)
  if (theme !== themeAtOpen) await window.widget.setTheme(theme);
  themeAtOpen = theme;
  await window.widget.setReminder(Number($('reminder').value));
  const view = document.querySelector('input[name=view]:checked')?.value || 'full';
  if (view !== state.view) {
    state.view = view;
    await window.widget.setView(view);
  }
  closeSettings();
  state.error = null;
  refresh();
});
$('btnCancel').addEventListener('click', () => {
  if (setup.on) return;
  // Undo the live previews
  window.glassTheme.setClarity(clarityAtOpen);
  window.glassTheme.apply(themeAtOpen);
  window.glassTheme.setColorScheme(colorsAtOpen);
  window.i18n.set(langAtOpen);
  closeSettings();
});

let clarityAtOpen = 85;
let langAtOpen = window.i18n.lang();
let themeAtOpen = 'clear';
let colorsAtOpen = 'auto';
for (const r of document.querySelectorAll('input[name=colors]')) {
  r.addEventListener('change', () => window.glassTheme.setColorScheme(r.value)); // live preview
}
for (const r of document.querySelectorAll('input[name=lang]')) {
  r.addEventListener('change', () => window.i18n.set(r.value));
}
// Theme preview. Transparency itself only changes once saved (it needs a new window).
for (const r of document.querySelectorAll('input[name=theme]')) {
  r.addEventListener('change', () => window.glassTheme.apply(r.value));
}
window.i18n.onChange(() => {
  makeFormatters();
  if (!$('settings').hidden) {
    showStep();
    renderGoogle();
    renderMicrosoft();
  }
  render();
});
function showClarity() {
  const glassOn = document.querySelector('input[name=theme]:checked')?.value !== 'dark';
  $('clarityField').hidden = !glassOn;
  $('clarityValue').textContent = `${$('clarity').value}%`;
}
$('clarity').addEventListener('input', () => {
  window.glassTheme.setClarity(Number($('clarity').value));
  showClarity();
});
for (const r of document.querySelectorAll('input[name=theme]')) r.addEventListener('change', showClarity);
$('btnSettings').addEventListener('click', openSettings);
$('btnAbout').addEventListener('click', () => window.widget.showAbout());
$('btnDonate').addEventListener('click', () => window.widget.openDonate());
$('btnRefresh').addEventListener('click', () => refresh(true));
$('prevMonth').addEventListener('click', () => {
  state.viewMonth = new Date(state.viewMonth.getFullYear(), state.viewMonth.getMonth() - 1, 1);
  render();
});
$('nextMonth').addEventListener('click', () => {
  state.viewMonth = new Date(state.viewMonth.getFullYear(), state.viewMonth.getMonth() + 1, 1);
  render();
});
$('todayNum').addEventListener('click', () => {
  state.selected = null;
  state.viewMonth = startOfMonth(new Date());
  render();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('settings').hidden) $('btnCancel').click(); // also undoes the preview
});
document.addEventListener('contextmenu', (e) => {
  if (e.target.closest('textarea')) return;
  e.preventDefault();
  window.widget.contextMenu();
});

window.widget.onRefresh(() => refresh(true));
window.widget.onOpenSettings(openSettings);
window.widget.onView((view) => {
  state.view = view;
  lastFit = 0;
  render();
});

// Keep the clock-dependent parts fresh, and follow the month across midnight
let lastDay = key(new Date());
setInterval(() => {
  const today = key(new Date());
  if (today !== lastDay) {
    lastDay = today;
    state.viewMonth = startOfMonth(new Date());
    state.selected = null;
  }
  render();
}, 60 * 1000);
setInterval(refresh, REFRESH_MS);

Promise.all([window.widget.getView(), window.widget.needsSetup()]).then(([view, needsSetup]) => {
  state.view = view;
  render();
  refresh();
  if (needsSetup) {
    setup = { on: true, step: 1 };
    openSettings();
  }
});
