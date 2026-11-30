// Helpers shared by the widget (app.js) and the big calendar window (big.js).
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

/** Events from the main process -> Date objects, plus "yyyy-mm-dd" -> events of that day (sorted). */
function indexByDay(raw) {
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
  return { events, byDay };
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
