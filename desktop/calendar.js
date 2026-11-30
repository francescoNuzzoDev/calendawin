const ical = require('node-ical');
const { t } = require('./i18n');
const { findMeetingUrl } = require('./meeting');

const DAYS_AHEAD = 45;

function text(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  return v.val ?? String(v);
}

function dayKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Google updates its iCal links with a delay anyway: download each one at most every 10 minutes
const ICAL_EVERY_MS = 10 * 60 * 1000;
const icalCache = new Map(); // url -> { result, fetchedAt, window }

async function fetchCalendar(cal, from, to, force) {
  const window = `${from.toISOString()}/${to.toISOString()}`;
  const hit = icalCache.get(cal.url);
  if (!force && hit && hit.window === window && Date.now() - hit.fetchedAt < ICAL_EVERY_MS) {
    return { ...hit.result, events: hit.result.events.map((e) => ({ ...e, color: cal.color })) };
  }
  const result = await downloadCalendar(cal, from, to);
  icalCache.set(cal.url, { result, fetchedAt: Date.now(), window });
  return result;
}

async function downloadCalendar(cal, from, to) {
  const res = await fetch(cal.url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = ical.sync.parseICS(await res.text());
  const calName = text(data.vcalendar?.['WR-CALNAME']) || 'Calendario';
  const out = [];
  for (const ev of Object.values(data)) {
    if (!ev || ev.type !== 'VEVENT' || !ev.start) continue;
    if (ev.status === 'CANCELLED') continue;
    let instances;
    try {
      instances = ical.expandRecurringEvent(ev, { from, to, expandOngoing: true });
    } catch {
      continue;
    }
    for (const inst of instances) {
      const src = inst.event || ev;
      if (src.status === 'CANCELLED') continue;
      const start = new Date(inst.start);
      const end = inst.end ? new Date(inst.end) : new Date(start);
      out.push({
        title: text(inst.summary) || t('untitled'),
        location: text(src.location),
        allDay: inst.isFullDay,
        start: start.toISOString(),
        end: end.toISOString(),
        // All-day events: keep local calendar days, end is exclusive
        startDay: inst.isFullDay ? dayKey(start) : null,
        endDay: inst.isFullDay ? dayKey(end) : null,
        color: cal.color,
        calendar: calName,
        // Google adds X-GOOGLE-CONFERENCE; other invites carry the link in the text
        meetUrl: findMeetingUrl(src['GOOGLE-CONFERENCE'], text(src.location), text(src.description)),
        // Details panel only: never written to disk
        description: text(src.description).slice(0, 8000),
        link: null,
        attendees: [],
        attendeeCount: 0,
      });
    }
  }
  return { name: calName, events: out };
}

/**
 * Events from the iCal links plus any extra source (e.g. Google OAuth).
 * An extra source is `async (from, to) => ({ events, errors })`.
 */
async function fetchEvents(calendars, extraSources = [], { force = false } = {}) {
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() - 7);
  const to = new Date(from);
  to.setDate(to.getDate() + DAYS_AHEAD + 7);

  const [icsResults, extraResults] = await Promise.all([
    Promise.allSettled(calendars.map((c) => fetchCalendar(c, from, to, force))),
    Promise.allSettled(extraSources.map((src) => src(from, to, { force }))),
  ]);
  const events = [];
  const errors = [];
  icsResults.forEach((r, i) => {
    if (r.status === 'fulfilled') events.push(...r.value.events);
    else errors.push(`${t('icalLink')} ${i + 1}: ${r.reason?.message || r.reason}`);
  });
  for (const r of extraResults) {
    if (r.status === 'fulfilled') {
      events.push(...r.value.events);
      errors.push(...r.value.errors);
    } else {
      errors.push(r.reason?.message || String(r.reason));
    }
  }
  events.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : Number(b.allDay) - Number(a.allDay)));
  return { events, errors, updatedAt: new Date().toISOString() };
}

module.exports = { fetchEvents };
