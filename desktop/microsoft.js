// Outlook / Microsoft 365 calendars through Microsoft Graph: OAuth 2.0 for public clients
// (system browser, loopback redirect, PKCE, no secret). Several accounts can be connected.
// Refresh tokens are encrypted with Windows DPAPI (Electron safeStorage) and never leave this PC.
const { safeStorage, shell } = require('electron');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { t } = require('./i18n');
const { findMeetingUrl } = require('./meeting');

const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPE = 'offline_access User.Read Calendars.Read';
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const REFRESH_MS = 5 * 60 * 1000;
const MAX_DESCRIPTION = 8000;
const MAX_ATTENDEES = 50;

// Outlook's named calendar colors (when hexColor is empty)
const COLOR_NAMES = {
  lightBlue: '#4f8ad8', lightGreen: '#5bb35b', lightOrange: '#f0a24b', lightGray: '#9a9aa8', lightYellow: '#e0c341',
  lightTeal: '#3fb8b0', lightPink: '#e57aa8', lightBrown: '#b08a64', lightRed: '#e2595b', maxColor: '#7aa2f7', auto: '#7aa2f7',
};
// Graph response -> the same names used for Google guests
const RESPONSE = { accepted: 'accepted', organizer: 'accepted', declined: 'declined', tentativelyAccepted: 'tentative' };
const WEB_LINK = /^https:\/\/(outlook\.office\.com|outlook\.office365\.com|outlook\.live\.com)\//;

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

class AuthExpiredError extends Error {}

function loadClientId() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'ms-client.json'), 'utf8')).client_id || null;
  } catch {
    return null;
  }
}

function createMicrosoft({ userDataDir, getConfig, saveConfig }) {
  const clientId = loadClientId();
  const tokensFile = path.join(userDataDir, 'microsoft-tokens.bin');
  const access = new Map(); // email -> { token, expiresAt }
  const cache = new Map(); // "email|calendarId" -> { events, fetchedAt, window }

  // Config shape: microsoft = { accounts: [{ email, name, expired?, calendars: [{ id, name, color, primary, enabled }] }] }
  const ms = () => {
    const cfg = getConfig();
    cfg.microsoft ??= {};
    cfg.microsoft.accounts ??= [];
    return cfg.microsoft;
  };
  const accounts = () => ms().accounts;
  const findAccount = (email) => accounts().find((a) => a.email === email);

  // ---------- refresh tokens (one encrypted file: { email: refreshToken }) ----------

  function readTokens() {
    try {
      return JSON.parse(safeStorage.decryptString(fs.readFileSync(tokensFile)));
    } catch {
      return {};
    }
  }
  function setToken(email, token) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error(t('noEncryption'));
    const tokens = readTokens();
    if (token) tokens[email] = token;
    else delete tokens[email];
    fs.writeFileSync(tokensFile, safeStorage.encryptString(JSON.stringify(tokens)));
  }

  // ---------- login ----------

  async function signIn(loginHint) {
    if (!clientId) throw new Error(t('msUnavailable'));
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));

    const { code, redirectUri } = await new Promise((resolve, reject) => {
      let port;
      let done = false;
      const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname !== '/') {
          res.writeHead(404).end();
          return;
        }
        const error = url.searchParams.get('error');
        const ok = !error && url.searchParams.get('state') === state && url.searchParams.get('code');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(resultPage(ok ? t('loginOk') : t('loginFailed'), ok ? t('loginClose') : `${t('errorWord')}: ${error || t('badResponse')}`));
        finish(ok ? null : new Error(error === 'access_denied' ? t('accessDenied') : t('loginFailed')), ok ? url.searchParams.get('code') : null);
      });
      const timer = setTimeout(() => finish(new Error(t('loginTimeout'))), LOGIN_TIMEOUT_MS);
      function finish(err, c) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        server.close();
        if (err) reject(err);
        else resolve({ code: c, redirectUri: `http://localhost:${port}` });
      }
      server.on('error', (err) => finish(err));
      server.listen(0, '127.0.0.1', () => {
        port = server.address().port;
        const params = new URLSearchParams({
          client_id: clientId,
          response_type: 'code',
          redirect_uri: `http://localhost:${port}`,
          response_mode: 'query',
          scope: SCOPE,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state,
          prompt: 'select_account',
          ...(loginHint && { login_hint: loginHint }),
        });
        shell.openExternal(`${AUTHORITY}/authorize?${params}`);
      });
    });

    const tokens = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier });
    if (!tokens.refresh_token) throw new Error(t('noRefreshToken'));
    const fresh = { token: tokens.access_token, expiresAt: Date.now() + (tokens.expires_in - 60) * 1000 };

    const me = await api(fresh.token, '/me?$select=mail,userPrincipalName,displayName');
    const email = (me.mail || me.userPrincipalName || '').toLowerCase();
    if (!email) throw new Error(t('loginFailed'));
    setToken(email, tokens.refresh_token);
    access.set(email, fresh);

    const calendars = await listCalendars(fresh.token);
    const existing = findAccount(email);
    const previous = new Map((existing?.calendars || []).map((c) => [c.id, c.enabled]));
    const merged = calendars.map((c) => ({ ...c, enabled: previous.get(c.id) ?? c.primary }));
    if (existing) Object.assign(existing, { name: me.displayName || '', calendars: merged, expired: false });
    else accounts().push({ email, name: me.displayName || '', calendars: merged });
    saveConfig();
    return email;
  }

  async function signOut(email) {
    setToken(email, null);
    access.delete(email);
    for (const k of cache.keys()) if (k.startsWith(`${email}|`)) cache.delete(k);
    ms().accounts = accounts().filter((a) => a.email !== email);
    saveConfig();
    // Microsoft has no token revocation endpoint for public clients: the app's access is removed
    // from the account at https://account.live.com/consent/Manage or myapps.microsoft.com
  }

  // ---------- tokens and requests ----------

  async function tokenRequest(params) {
    const res = await fetch(`${AUTHORITY}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, scope: SCOPE, ...params }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (json.error === 'invalid_grant' || json.error === 'interaction_required') throw new AuthExpiredError('expired');
      throw new Error(`Microsoft: ${json.error_description?.split('\r\n')[0] || json.error || `HTTP ${res.status}`}`);
    }
    return json;
  }

  async function accessToken(email) {
    const cached = access.get(email);
    if (cached && Date.now() < cached.expiresAt) return cached.token;
    const refresh = readTokens()[email];
    if (!refresh) throw new AuthExpiredError('expired');
    try {
      const tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh });
      if (tokens.refresh_token && tokens.refresh_token !== refresh) setToken(email, tokens.refresh_token); // Microsoft rotates them
      const fresh = { token: tokens.access_token, expiresAt: Date.now() + (tokens.expires_in - 60) * 1000 };
      access.set(email, fresh);
      const acc = findAccount(email);
      if (acc?.expired) {
        delete acc.expired;
        saveConfig();
      }
      return fresh.token;
    } catch (err) {
      if (err instanceof AuthExpiredError) {
        const acc = findAccount(email);
        if (acc && !acc.expired) {
          acc.expired = true;
          saveConfig();
        }
      }
      throw err;
    }
  }

  async function api(token, pathOrUrl, headers = {}) {
    const res = await fetch(pathOrUrl.startsWith('https://') ? pathOrUrl : `${GRAPH}${pathOrUrl}`, {
      headers: { Authorization: `Bearer ${token}`, ...headers },
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Microsoft: ${json.error?.message || `HTTP ${res.status}`}`);
    return json;
  }

  async function listCalendars(token) {
    const out = [];
    let next = '/me/calendars?$select=id,name,hexColor,color,isDefaultCalendar&$top=100';
    while (next) {
      const page = await api(token, next);
      for (const c of page.value || []) {
        out.push({
          id: c.id,
          name: c.name,
          color: c.hexColor || COLOR_NAMES[c.color] || '#7aa2f7',
          primary: !!c.isDefaultCalendar,
        });
      }
      next = page['@odata.nextLink'];
    }
    return out;
  }

  async function syncCalendars() {
    const errors = [];
    for (const acc of accounts()) {
      if (acc.expired) continue;
      try {
        const fresh = await listCalendars(await accessToken(acc.email));
        const previous = new Map(acc.calendars.map((c) => [c.id, c.enabled]));
        acc.calendars = fresh.map((c) => ({ ...c, enabled: previous.get(c.id) ?? false }));
      } catch (err) {
        errors.push(`${acc.email}: ${err.message}`);
      }
    }
    saveConfig();
    if (errors.length) throw new Error(errors.join(' · '));
  }

  // ---------- events ----------

  async function fetchCalendarEvents(email, cal, from, to) {
    const token = await accessToken(email);
    // Times in the PC's time zone, bodies as plain text
    const headers = { Prefer: `outlook.timezone="${Intl.DateTimeFormat().resolvedOptions().timeZone}", outlook.body-content-type="text"` };
    const select = 'subject,start,end,isAllDay,isCancelled,location,onlineMeeting,onlineMeetingUrl,body,webLink,attendees,organizer,responseStatus';
    let next = `/me/calendars/${encodeURIComponent(cal.id)}/calendarView?startDateTime=${from.toISOString()}&endDateTime=${to.toISOString()}&$top=500&$select=${select}`;
    const events = [];
    while (next) {
      const page = await api(token, next, headers);
      for (const ev of page.value || []) {
        if (ev.isCancelled || ev.responseStatus?.response === 'declined') continue;
        const allDay = !!ev.isAllDay;
        // Local times without an offset: new Date() reads them as local time
        const start = new Date(ev.start.dateTime.slice(0, 19));
        const end = new Date(ev.end.dateTime.slice(0, 19));
        const location = ev.location?.displayName || '';
        const body = (ev.body?.content || '').trim();
        const people = (ev.attendees || []).filter((a) => a.type !== 'resource');
        events.push({
          title: ev.subject || t('untitled'),
          location,
          allDay,
          start: start.toISOString(),
          end: end.toISOString(),
          startDay: allDay ? ev.start.dateTime.slice(0, 10) : null,
          endDay: allDay ? ev.end.dateTime.slice(0, 10) : null,
          color: cal.color,
          calendar: cal.name,
          meetUrl: findMeetingUrl(ev.onlineMeeting?.joinUrl, ev.onlineMeetingUrl, location, body),
          // Details panel only: never written to disk
          description: body.slice(0, MAX_DESCRIPTION),
          link: WEB_LINK.test(ev.webLink || '') ? ev.webLink : null,
          attendees: people.slice(0, MAX_ATTENDEES).map((a) => {
            const address = a.emailAddress?.address || '';
            const isOrganizer = address && address.toLowerCase() === ev.organizer?.emailAddress?.address?.toLowerCase();
            return {
              name: a.emailAddress?.name || address,
              email: address,
              status: isOrganizer ? 'accepted' : RESPONSE[a.status?.response] || 'needsAction',
              organizer: !!isOrganizer,
              self: address.toLowerCase() === email,
            };
          }),
          attendeeCount: people.length,
        });
      }
      next = page['@odata.nextLink'];
    }
    return events;
  }

  async function calendarEvents(email, cal, from, to, force) {
    const k = `${email}|${cal.id}`;
    const hit = cache.get(k);
    const window = `${from.toISOString()}/${to.toISOString()}`;
    // Outlook has no cheap "changed since" query for a calendar view: download again every few minutes
    if (!force && hit && hit.window === window && Date.now() - hit.fetchedAt < REFRESH_MS) return hit.events;
    const events = await fetchCalendarEvents(email, cal, from, to);
    cache.set(k, { events, fetchedAt: Date.now(), window });
    return events;
  }

  async function fetchEvents(from, to, { force = false } = {}) {
    if (!clientId) return { events: [], errors: [] };
    const jobs = [];
    const errors = [];
    for (const acc of accounts()) {
      const enabled = acc.calendars.filter((c) => c.enabled);
      if (!enabled.length) continue;
      if (acc.expired) {
        errors.push(`${acc.email}: ${t('msExpired')}`);
        continue;
      }
      for (const cal of enabled) jobs.push({ acc, cal });
    }
    const results = await Promise.allSettled(jobs.map(({ acc, cal }) => calendarEvents(acc.email, cal, from, to, force)));
    const events = [];
    const expired = new Set();
    results.forEach((r, i) => {
      const { acc, cal } = jobs[i];
      if (r.status === 'fulfilled') events.push(...r.value);
      else if (r.reason instanceof AuthExpiredError) expired.add(acc.email);
      else errors.push(`${cal.name}: ${r.reason?.message || r.reason}`);
    });
    for (const email of expired) errors.push(`${email}: ${t('msExpired')}`);
    return { events, errors };
  }

  function status() {
    return {
      available: !!clientId,
      accounts: accounts().map((a) => ({
        email: a.email,
        expired: !!a.expired,
        calendars: a.calendars.map(({ id, name, color, enabled, primary }) => ({ id, name, color, enabled, primary })),
      })),
    };
  }

  /** selection: { [email]: [calendarId, ...] } */
  function setEnabled(selection) {
    for (const acc of accounts()) {
      if (!selection[acc.email]) continue;
      const set = new Set(selection[acc.email]);
      for (const c of acc.calendars) c.enabled = set.has(c.id);
    }
    saveConfig();
  }

  return { signIn, signOut, syncCalendars, fetchEvents, status, setEnabled };
}

function resultPage(title, text) {
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return `<!doctype html><meta charset="utf-8"><title>CalendaWin</title>
<body style="font:16px 'Segoe UI',sans-serif;background:#18181e;color:#ececf1;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><h1 style="font-weight:600;font-size:22px">${esc(title)}</h1><p style="color:#9a9aa8">${esc(text)}</p></div>`;
}

module.exports = { createMicrosoft };
