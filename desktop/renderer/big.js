// Big calendar window: the whole month with event titles in the days, the selected day on the side.
// Events come from the main process (the same data as the widget).

const big = {
  events: [],
  byDay: new Map(),
  month: startOfMonth(new Date()),
  selected: key(new Date()),
  error: null,
};

function loadEvents(res) {
  const { events, byDay } = indexByDay(res.events || []);
  big.events = events;
  big.byDay = byDay;
  big.error = res.errors?.length ? res.errors.join(' · ') : null;
  renderBig();
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function renderBig() {
  const now = new Date();
  const todayKey = key(now);
  $('bTitle').textContent = cap(fmt({ month: 'long', year: 'numeric' }).format(big.month));
  document.title = `CalendaWin · ${$('bTitle').textContent}`;

  // Weekday names, Monday first
  const dows = $('bDows');
  dows.replaceChildren();
  for (let i = 0; i < 7; i++) dows.append(el('div', 'b-dow', fmt({ weekday: 'short' }).format(addDays(new Date(2024, 0, 1), i))));

  // 5 or 6 weeks, as the month needs
  const first = big.month;
  const offset = (first.getDay() + 6) % 7;
  const start = addDays(first, -offset);
  const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const weeks = Math.ceil((offset + daysInMonth) / 7);
  const grid = $('bGrid');
  grid.style.gridTemplateRows = `repeat(${weeks}, 1fr)`;
  grid.replaceChildren();

  // How many event lines fit in a day cell at the current window size
  const cellHeight = grid.clientHeight / weeks;
  const fit = Math.max(1, Math.floor((cellHeight - 30) / 22));

  for (let i = 0; i < weeks * 7; i++) {
    const d = addDays(start, i);
    const k = key(d);
    const cell = el('div', 'b-day');
    if (d.getMonth() !== first.getMonth()) cell.classList.add('other');
    if (d.getDay() === 0 || d.getDay() === 6) cell.classList.add('weekend');
    if (k === todayKey) cell.classList.add('today');
    if (k === big.selected) cell.classList.add('selected');
    cell.append(el('div', 'b-num', d.getDate()));

    const evs = big.byDay.get(k) || [];
    const shown = evs.length > fit ? fit - 1 : fit;
    for (const ev of evs.slice(0, shown)) cell.append(chip(ev, k, now));
    if (evs.length > shown) {
      const more = el('button', 'b-more', t('moreEvents', { n: evs.length - shown }));
      more.addEventListener('click', (e) => {
        e.stopPropagation();
        select(k, d);
      });
      cell.append(more);
    }
    cell.addEventListener('click', () => select(k, d));
    grid.append(cell);
  }
  renderSide(now);
}

function chip(ev, dayKey, now) {
  const c = el('button', ev.allDay ? 'b-chip all' : 'b-chip');
  if (ev.allDay) {
    c.style.background = ev.color;
    c.append(el('span', 'b-chip-title', ev.title));
  } else {
    const dot = el('i');
    dot.style.background = ev.color;
    const time = key(ev.start) === dayKey ? fmtTime.format(ev.start) : '→';
    c.append(dot, el('span', 'b-chip-time', time), el('span', 'b-chip-title', ev.title));
  }
  if (ev.end <= now) c.classList.add('past');
  c.title = `${ev.title}${displayLocation(ev) ? `\n${displayLocation(ev)}` : ''}`;
  c.addEventListener('click', (e) => {
    e.stopPropagation();
    openDetails(ev);
  });
  return c;
}

function select(k, d) {
  big.selected = k;
  if (d.getMonth() !== big.month.getMonth()) big.month = startOfMonth(d);
  renderBig();
}

function renderSide(now) {
  const d = fromKey(big.selected);
  const todayKey = key(now);
  const prefix = big.selected === todayKey ? `${t('today')} · ` : big.selected === key(addDays(now, 1)) ? `${t('tomorrow')} · ` : '';
  $('bDayTitle').textContent = prefix + cap(fmtDayLong.format(d));
  $('bError').hidden = !big.error;
  $('bError').textContent = big.error ? t('error', { e: big.error }) : '';

  const list = $('bDayList');
  list.replaceChildren();
  const evs = big.byDay.get(big.selected) || [];
  if (!evs.length) list.append(el('div', 'empty', t('noEvents')));
  for (const ev of evs) {
    const row = el('div', 'b-row');
    const bar = el('span', 'bar');
    bar.style.background = ev.color;
    const body = el('div', 'b-row-body');
    const when = ev.allDay ? t('allDayLong') : `${fmtTime.format(ev.start)} – ${fmtTime.format(ev.end)}`;
    body.append(el('div', 'b-row-when', when), el('div', 'b-row-title', ev.title));
    const meta = [displayLocation(ev), ev.calendar].filter(Boolean).join(' · ');
    if (meta) body.append(el('div', 'b-row-meta', meta));
    row.append(bar, body);
    if (ev.meetUrl && ev.end > now) row.append(joinButton(ev.meetUrl, 'chip'));
    if (!ev.allDay && ev.end <= now && big.selected === todayKey) row.classList.add('past');
    makeOpenable(row, ev);
    list.append(row);
  }
}

function moveMonth(delta) {
  big.month = new Date(big.month.getFullYear(), big.month.getMonth() + delta, 1);
  renderBig();
}

$('bPrev').addEventListener('click', () => moveMonth(-1));
$('bNext').addEventListener('click', () => moveMonth(1));
$('bToday').addEventListener('click', () => {
  big.month = startOfMonth(new Date());
  big.selected = key(new Date());
  renderBig();
});
$('bFull').addEventListener('click', () => window.widget.toggleFullscreen());
$('bRefresh').addEventListener('click', async () => {
  $('bRefresh').classList.add('spinning');
  try {
    loadEvents(await window.widget.fetchEvents(true));
  } finally {
    $('bRefresh').classList.remove('spinning');
  }
});
document.addEventListener('keydown', (e) => {
  if (detailsOpen || e.target.closest?.('input, textarea')) return;
  if (e.key === 'PageUp' || (e.key === 'ArrowLeft' && e.altKey)) moveMonth(-1);
  else if (e.key === 'PageDown' || (e.key === 'ArrowRight' && e.altKey)) moveMonth(1);
  else if (e.key === 't' || e.key === 'T') $('bToday').click();
});

let resizeFrame = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(renderBig);
});

// Colors and language follow the widget's settings
function applyColors(c) {
  const light = c.scheme === 'light' || (c.scheme === 'auto' && !c.systemDark);
  document.body.classList.toggle('light', light);
  document.documentElement.classList.toggle('light', light);
}
window.widget.getColors().then(applyColors);
window.widget.onColors(applyColors);
window.widget.onLang((lang) => window.i18n.set(lang));
window.i18n.onChange(() => {
  makeFormatters();
  renderBig();
});

window.widget.onEvents(loadEvents);
window.widget.lastEvents().then(loadEvents);
// Clock-dependent parts (past events, today) stay current
setInterval(renderBig, 60 * 1000);
