// Event details panel: opens when an event is clicked (agenda, next event, event in progress).
// Uses helpers from app.js (el, t, fmt, key, fromKey, addDays, joinButton, displayLocation).

const PIN_ICON = '<svg viewBox="0 0 24 24"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/></svg>';
const PEOPLE_ICON = '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3 19.5a6 6 0 0 1 12 0"/><path d="M16 5a3.2 3.2 0 0 1 0 6.2M21 19.5a6 6 0 0 0-3.5-5.4"/></svg>';
const TEXT_ICON = '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 11h16M4 16h10"/></svg>';
const MAX_SHOWN_ATTENDEES = 8;

let detailsOpen = false;

function openDetails(ev) {
  const box = $('detailsBody');
  box.replaceChildren();
  const now = new Date();

  const head = el('div', 'd-head');
  const bar = el('span', 'bar');
  bar.style.background = ev.color;
  const titles = el('div');
  titles.append(el('h2', 'd-title', ev.title), el('div', 'd-when', whenText(ev)));
  head.append(bar, titles);
  box.append(head);

  const cal = el('div', 'd-cal');
  const sw = el('span', 'swatch');
  sw.style.background = ev.color;
  cal.append(sw, el('span', null, ev.calendar));
  box.append(cal);

  if (ev.meetUrl && ev.end > now) box.append(joinButton(ev.meetUrl, 'full'));

  const place = displayLocation(ev);
  if (place) {
    const row = detailRow(PIN_ICON);
    const link = el('button', 'link d-link', place);
    link.title = t('openMaps');
    link.addEventListener('click', () =>
      window.widget.openLink(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`));
    row.body.append(link);
    box.append(row.row);
  }

  if (ev.attendees?.length) {
    const row = detailRow(PEOPLE_ICON);
    row.body.append(el('div', 'd-sub', t('attendees', { n: ev.attendeeCount || ev.attendees.length })));
    const list = el('ul', 'd-people');
    // Organizer first, then who accepted, then the others
    const order = { accepted: 0, tentative: 1, needsAction: 2, declined: 3 };
    const people = [...ev.attendees].sort((a, b) => (b.organizer - a.organizer) || (order[a.status] - order[b.status]));
    for (const p of people.slice(0, MAX_SHOWN_ATTENDEES)) {
      const li = el('li', `d-person s-${p.status}`);
      li.append(el('span', 'd-status', statusMark(p.status)));
      const name = el('span', 'd-name', p.name);
      if (p.email && p.email !== p.name) name.title = p.email;
      li.append(name);
      const tags = [p.self ? t('you') : '', p.organizer ? t('organizer') : ''].filter(Boolean).join(' · ');
      if (tags) li.append(el('span', 'd-tag', tags));
      li.title = `${p.name}${p.email && p.email !== p.name ? ` <${p.email}>` : ''} · ${t(`st_${p.status}`)}`;
      list.append(li);
    }
    row.body.append(list);
    const more = (ev.attendeeCount || ev.attendees.length) - Math.min(people.length, MAX_SHOWN_ATTENDEES);
    if (more > 0) row.body.append(el('div', 'd-sub', t('andMore', { n: more })));
    box.append(row.row);
  }

  const text = descriptionText(ev.description);
  if (text) {
    const row = detailRow(TEXT_ICON);
    row.body.append(linkified(text));
    box.append(row.row);
  }

  $('btnOpenGoogle').hidden = !ev.link;
  $('btnOpenGoogle').onclick = () => window.widget.openLink(ev.link);

  if (!detailsOpen) window.widget.settingsOpen(true); // full height, also in the compact view
  detailsOpen = true;
  $('details').hidden = false;
  $('details').querySelector('.details-scroll').scrollTop = 0;
  $('btnDetailsBack').focus();
}

function closeDetails() {
  if (!detailsOpen) return;
  detailsOpen = false;
  $('details').hidden = true;
  window.widget.settingsOpen(false);
  lastFit = 0;
  render();
}

function detailRow(icon) {
  const row = el('div', 'd-row');
  const ic = el('span', 'd-icon');
  ic.innerHTML = icon;
  const body = el('div', 'd-row-body');
  row.append(ic, body);
  return { row, body };
}

function whenText(ev) {
  const long = fmt({ weekday: 'long', day: 'numeric', month: 'long' });
  const short = fmt({ day: 'numeric', month: 'short' });
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  if (ev.allDay) {
    const first = fromKey(ev.startDay);
    const last = addDays(fromKey(ev.endDay), -1);
    return key(last) <= key(first)
      ? `${cap(long.format(first))} · ${t('allDayLong')}`
      : `${short.format(first)} → ${short.format(last)} · ${t('allDayLong')}`;
  }
  if (key(ev.start) === key(new Date(ev.end - 1))) {
    return `${cap(long.format(ev.start))} · ${fmtTime.format(ev.start)} – ${fmtTime.format(ev.end)}`;
  }
  return `${short.format(ev.start)} ${fmtTime.format(ev.start)} → ${short.format(ev.end)} ${fmtTime.format(ev.end)}`;
}

function statusMark(status) {
  return { accepted: '✓', declined: '✕', tentative: '?' }[status] || '•';
}

/** Google descriptions may be HTML: plain text with line breaks, link targets kept. Nothing is rendered as HTML. */
function descriptionText(raw) {
  if (!raw) return '';
  if (!/<[a-z][\s\S]*>/i.test(raw)) return raw.trim();
  const doc = new DOMParser().parseFromString(raw, 'text/html'); // inert document: no scripts run
  let out = '';
  const walk = (node) => {
    for (const n of node.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) out += n.textContent;
      else if (n.nodeType === Node.ELEMENT_NODE) {
        const tag = n.tagName;
        if (tag === 'BR') out += '\n';
        else if (tag === 'SCRIPT' || tag === 'STYLE') continue;
        else {
          const block = /^(P|DIV|LI|UL|OL|H[1-6]|TR)$/.test(tag);
          if (block) out += '\n';
          if (tag === 'LI') out += '• ';
          walk(n);
          const href = tag === 'A' ? n.getAttribute('href') || '' : '';
          if (href && /^https?:\/\//i.test(href) && !n.textContent.includes(href)) out += ` (${href})`;
          if (block) out += '\n';
        }
      }
    }
  };
  walk(doc.body);
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n+(?=• )/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Text with its web addresses turned into links that open in the browser. */
function linkified(text) {
  const p = el('div', 'd-desc');
  const re = /https?:\/\/[^\s<>()"]+[^\s<>()".,;:!?]/gi;
  let last = 0;
  for (const m of text.matchAll(re)) {
    p.append(document.createTextNode(text.slice(last, m.index)));
    const a = el('button', 'link d-url', m[0]);
    a.addEventListener('click', () => window.widget.openLink(m[0]));
    p.append(a);
    last = m.index + m[0].length;
  }
  p.append(document.createTextNode(text.slice(last)));
  return p;
}

/** Makes an event row or card open the details on click or Enter. */
function makeOpenable(node, ev) {
  node.classList.add('openable');
  node.tabIndex = 0;
  node.setAttribute('role', 'button');
  node.addEventListener('click', () => openDetails(ev));
  node.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target === node) {
      e.preventDefault();
      openDetails(ev);
    }
  });
}

$('btnDetailsBack').addEventListener('click', closeDetails);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && detailsOpen) closeDetails();
});
