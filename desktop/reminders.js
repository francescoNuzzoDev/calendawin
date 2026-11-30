// Windows notifications a few minutes before each timed event.
// Clicking a reminder opens the video call when there is one, otherwise shows the widget.
const { Notification } = require('electron');
const { meetingProvider } = require('./meeting');

const CHECK_EVERY_MS = 20 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function createReminders({ getMinutes, t, locale, iconPath, onClick }) {
  let events = [];
  const shown = new Map(); // "title|start" -> start time, so each event is announced once
  const live = new Set(); // notifications must stay referenced, or their click is lost

  function update(list) {
    events = list;
    check();
  }

  function check() {
    const minutes = getMinutes();
    if (!minutes || !Notification.isSupported()) return;
    const now = Date.now();
    for (const ev of events) {
      if (ev.allDay) continue;
      const start = new Date(ev.start).getTime();
      const until = start - now;
      if (until <= 0 || until > minutes * 60 * 1000) continue;
      const key = `${ev.title}|${start}`;
      if (shown.has(key)) continue;
      shown.set(key, start);
      show(ev, start, Math.max(1, Math.round(until / 60000)));
    }
    for (const [key, start] of shown) if (start < now - DAY_MS) shown.delete(key);
  }

  function show(ev, start, mins) {
    const time = new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit' });
    const lines = [`${t('reminderIn').replace('{m}', mins)} · ${time.format(start)} – ${time.format(new Date(ev.end))}`];
    if (ev.location && !/^https?:\/\//i.test(ev.location.trim())) lines.push(ev.location);
    if (ev.meetUrl) lines.push(t('reminderJoin').replace('{p}', meetingProvider(ev.meetUrl)));

    const n = new Notification({ title: ev.title, body: lines.join('\n'), icon: iconPath });
    live.add(n);
    n.on('click', () => onClick(ev));
    n.on('close', () => live.delete(n));
    n.show();
  }

  setInterval(check, CHECK_EVERY_MS);
  return { update, check };
}

module.exports = { createReminders };
