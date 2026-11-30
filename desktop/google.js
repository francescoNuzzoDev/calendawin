// Google Calendar via OAuth 2.0 for installed apps: system browser, loopback redirect, PKCE.
// Several Google accounts can be connected. Refresh tokens are encrypted with Windows DPAPI
// (Electron safeStorage) and never leave this PC.
const { safeStorage, shell } = require('electron');
const { t } = require('./i18n');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { findMeetingUrl } = require('./meeting');

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/calendar/v3';
const SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_DESCRIPTION = 8000;
// Light check every refresh ("anything changed since?"); full download at least this often
const FULL_REFRESH_MS = 30 * 60 * 1000;
const CLOCK_MARGIN_MS = 2 * 60 * 1000; // our clock and Google's may differ a little
const MAX_ATTENDEES = 50;

// CalendaWin's own OAuth client ("Desktop app"), shipped with the app. For installed apps Google
// does not treat the client secret as confidential: PKCE protects the sign-in.
// The file is not in source control; without it users import their own client.
function loadBuiltinClient() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(__dirname, 'oauth-client.json'), 'utf8'));
    return c.client_id && c.client_secret ? { id: c.client_id, secret: c.client_secret } : null;
  } catch {
    return null;
  }
}
const BUILTIN = loadBuiltinClient();

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

class AuthExpiredError extends Error {}

function createGoogle({ userDataDir, getConfig, saveConfig }) {
  const tokensFile = path.join(userDataDir, 'google-tokens.bin');
  const access = new Map(); // email -> { token, expiresAt }
  const cache = new Map(); // "email|calendarId" -> { events, fetchedAt, window }

  // Config shape: google = { clientId?, clientSecret? (own client, else the built-in one), accounts: [{ email, calendars: [{ id, name, color, primary, enabled }] }] }
  const g = () => {
    const cfg = getConfig();
    cfg.google ??= {};
    cfg.google.accounts ??= [];
    return cfg.google;
  };
  const accounts = () => g().accounts;
  const findAccount = (email) => accounts().find((a) => a.email === email);

  migrateSingleAccount();
  // An imported client identical to the built-in one is just the built-in one
  if (BUILTIN && g().clientId === BUILTIN.id) {
    delete g().clientId;
    delete g().clientSecret;
    saveConfig();
  }

  // ---------- client credentials ----------

  /** Reads the client JSON downloaded from Google Cloud Console ("Desktop app" client). */
  function importClientFile(file) {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    const c = json.installed || json.web;
    if (!c?.client_id || !c?.client_secret) throw new Error(t('badClientFile'));
    if (!json.installed) throw new Error(t('webClient'));
    if (BUILTIN && c.client_id === BUILTIN.id) return useBuiltinClient();
    if (c.client_id === client()?.id) return;
    Object.assign(g(), { clientId: c.client_id, clientSecret: c.client_secret });
    clientChanged();
  }

  /** Back to CalendaWin's own client after importing one. */
  function useBuiltinClient() {
    if (!BUILTIN || !g().clientId) return;
    delete g().clientId;
    delete g().clientSecret;
    clientChanged();
  }

  // Refresh tokens belong to the client that issued them: every account has to sign in again
  function clientChanged() {
    try {
      writeTokens({});
    } catch (err) {
      console.error('google tokens', err);
    }
    access.clear();
    cache.clear();
    for (const acc of accounts()) acc.expired = true;
    saveConfig();
  }

  const client = () => (g().clientId && g().clientSecret ? { id: g().clientId, secret: g().clientSecret } : BUILTIN);
  const hasClient = () => !!client();

  // ---------- refresh tokens (one encrypted file: { email: refreshToken }) ----------

  function readTokens() {
    try {
      return JSON.parse(safeStorage.decryptString(fs.readFileSync(tokensFile)));
    } catch {
      return {};
    }
  }

  function writeTokens(tokens) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error(t('noEncryption'));
    fs.writeFileSync(tokensFile, safeStorage.encryptString(JSON.stringify(tokens)));
  }

  function setToken(email, token) {
    const tokens = readTokens();
    if (token) tokens[email] = token;
    else delete tokens[email];
    writeTokens(tokens);
  }

  /** Version 1.3 stored a single account in google.account + google-token.bin. */
  function migrateSingleAccount() {
    const google = g();
    const oldFile = path.join(userDataDir, 'google-token.bin');
    if (!google.account && !fs.existsSync(oldFile)) return;
    try {
      if (google.account && fs.existsSync(oldFile)) {
        setToken(google.account, safeStorage.decryptString(fs.readFileSync(oldFile)));
        if (!findAccount(google.account)) accounts().push({ email: google.account, calendars: google.calendars || [] });
      }
    } catch (err) {
      console.error('google migration', err);
    }
    delete google.account;
    delete google.calendars;
    try {
      fs.unlinkSync(oldFile);
    } catch {}
    saveConfig();
  }

  // ---------- login ----------

  /** Opens the browser to add an account (or renew an expired one). Returns its email. */
  async function signIn(loginHint) {
    if (!hasClient()) throw new Error(t('importFirst'));
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));

    const { code, redirectUri } = await new Promise((resolve, reject) => {
      let port;
      let done = false;
      const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname !== '/') {
          res.writeHead(404).end();
          return;
        }
        const error = url.searchParams.get('error');
        const ok = !error && url.searchParams.get('state') === state && url.searchParams.get('code');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(resultPage(ok ? t('loginOk') : t('loginFailed'),
          ok ? t('loginClose') : `${t('errorWord')}: ${error || t('badResponse')}`));
        finish(ok ? null : new Error(error === 'access_denied' ? t('accessDenied') : t('loginFailed')),
          ok ? url.searchParams.get('code') : null);
      });
      const timer = setTimeout(() => finish(new Error(t('loginTimeout'))), LOGIN_TIMEOUT_MS);

      function finish(err, code) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        server.close();
        if (err) reject(err);
        else resolve({ code, redirectUri: `http://127.0.0.1:${port}` });
      }

      server.listen(0, '127.0.0.1', () => {
        port = server.address().port;
        const params = new URLSearchParams({
          client_id: client().id,
          redirect_uri: `http://127.0.0.1:${port}`,
          response_type: 'code',
          scope: SCOPE,
          access_type: 'offline',
          prompt: 'consent select_account',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state,
          ...(loginHint && { login_hint: loginHint }),
        });
        shell.openExternal(`${AUTH_URL}?${params}`);
      });
    });

    const tokens = await tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    });
    if (!tokens.refresh_token) throw new Error(t('noRefreshToken'));
    const fresh = { token: tokens.access_token, expiresAt: Date.now() + (tokens.expires_in - 60) * 1000 };

    // The primary calendar's id is the account's email address
    const calendars = await listCalendars(fresh.token);
    const email = calendars.find((c) => c.primary)?.id;
    if (!email) throw new Error(t('noPrimary'));

    setToken(email, tokens.refresh_token);
    access.set(email, fresh);

    const existing = findAccount(email);
    const previous = new Map((existing?.calendars || []).map((c) => [c.id, c.enabled]));
    // New account: only its primary calendar is shown until the user picks more
    const merged = calendars.map((c) => ({ ...c, enabled: previous.get(c.id) ?? c.primary }));
    if (existing) {
      existing.calendars = merged;
      delete existing.expired;
    } else {
      accounts().push({ email, calendars: merged });
    }
    saveConfig();
    return email;
  }

  async function signOut(email) {
    const token = readTokens()[email];
    setToken(email, null);
    access.delete(email);
    g().accounts = accounts().filter((a) => a.email !== email);
    saveConfig();
    if (token) {
      // Best effort: also revoke the grant on Google's side
      await fetch(REVOKE_URL, { method: 'POST', body: new URLSearchParams({ token }) }).catch(() => {});
    }
  }

  // ---------- tokens ----------

  async function tokenRequest(params) {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: client().id, client_secret: client().secret, ...params }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (json.error === 'invalid_grant') throw new AuthExpiredError('accesso scaduto');
      throw new Error(`Google: ${json.error_description || json.error || `HTTP ${res.status}`}`);
    }
    return json;
  }

  async function accessToken(email) {
    const cached = access.get(email);
    if (cached && Date.now() < cached.expiresAt) return cached.token;
    const refresh = readTokens()[email];
    if (!refresh) throw new AuthExpiredError('accesso scaduto');
    try {
      const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh });
      access.set(email, { token: t.access_token, expiresAt: Date.now() + (t.expires_in - 60) * 1000 });
      return t.access_token;
    } catch (err) {
      if (err instanceof AuthExpiredError) {
        // Revoked, expired (7 days in "Testing" mode) or password changed:
        // keep the account and its calendar choices, ask to sign in again
        setToken(email, null);
        const acc = findAccount(email);
        if (acc) acc.expired = true;
        saveConfig();
      }
      throw err;
    }
  }

  async function api(token, pathAndQuery) {
    const res = await fetch(`${API}${pathAndQuery}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(`Google: ${json.error?.message || `HTTP ${res.status}`}`);
    }
    return res.json();
  }

  // ---------- data ----------

  async function listCalendars(token) {
    const out = [];
    let pageToken;
    do {
      const q = new URLSearchParams({ maxResults: '250', ...(pageToken && { pageToken }) });
      const page = await api(token, `/users/me/calendarList?${q}`);
      for (const c of page.items || []) {
        out.push({
          id: c.id,
          name: c.summaryOverride || c.summary || c.id,
          color: c.backgroundColor || '#7aa2f7',
          primary: !!c.primary,
        });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    // Primary first, then alphabetical
    return out.sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name, 'it'));
  }

  /** Re-reads every account's calendar list (new or renamed calendars), keeping the selection. */
  async function syncCalendars() {
    const errors = [];
    for (const acc of accounts()) {
      if (acc.expired) continue;
      try {
        const previous = new Map(acc.calendars.map((c) => [c.id, c.enabled]));
        acc.calendars = (await listCalendars(await accessToken(acc.email)))
          .map((c) => ({ ...c, enabled: previous.get(c.id) ?? false }));
      } catch (err) {
        errors.push(`${acc.email}: ${err.message}`);
      }
    }
    saveConfig();
    if (errors.length) throw new Error(errors.join(' · '));
  }

  async function fetchCalendarEvents(email, cal, from, to) {
    const token = await accessToken(email);
    const events = [];
    let pageToken;
    do {
      const q = new URLSearchParams({
        singleEvents: 'true', // Google expands recurring events for us
        orderBy: 'startTime',
        timeMin: from.toISOString(),
        timeMax: to.toISOString(),
        maxResults: '2500',
        ...(pageToken && { pageToken }),
      });
      const page = await api(token, `/calendars/${encodeURIComponent(cal.id)}/events?${q}`);
      for (const ev of page.items || []) {
        if (ev.status === 'cancelled') continue;
        const me = ev.attendees?.find((a) => a.self);
        if (me?.responseStatus === 'declined') continue;
        const allDay = !!ev.start?.date;
        const start = allDay ? localMidnight(ev.start.date) : new Date(ev.start.dateTime);
        const end = allDay ? localMidnight(ev.end.date) : new Date(ev.end?.dateTime || ev.start.dateTime);
        events.push({
          title: ev.summary || t('untitled'),
          location: ev.location || '',
          allDay,
          start: start.toISOString(),
          end: end.toISOString(),
          startDay: allDay ? ev.start.date : null,
          endDay: allDay ? ev.end.date : null,
          color: cal.color,
          calendar: cal.name,
          meetUrl: findMeetingUrl(
            ev.hangoutLink,
            ev.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri,
            ev.location,
            ev.description,
          ),
          // Details panel only: never written to disk (see writeEventsCache)
          description: (ev.description || '').slice(0, MAX_DESCRIPTION),
          link: /^https:\/\/(www\.google\.com|calendar\.google\.com)\//.test(ev.htmlLink || '') ? ev.htmlLink : null,
          attendees: (ev.attendees || []).filter((a) => !a.resource).slice(0, MAX_ATTENDEES).map((a) => ({
            name: a.displayName || a.email || '',
            email: a.email || '',
            status: a.responseStatus || 'needsAction',
            organizer: !!a.organizer,
            self: !!a.self,
          })),
          attendeeCount: (ev.attendees || []).filter((a) => !a.resource).length,
        });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    return events;
  }

  /** Events of the enabled calendars of all accounts. Returns { events, errors }. */
  /** True when an event of the calendar was added, changed or deleted after `since` (ms). */
  async function changedSince(email, cal, since) {
    const token = await accessToken(email);
    const q = new URLSearchParams({
      updatedMin: new Date(since - CLOCK_MARGIN_MS).toISOString(),
      showDeleted: 'true',
      maxResults: '1',
      fields: 'items(id)',
    });
    const page = await api(token, `/calendars/${encodeURIComponent(cal.id)}/events?${q}`);
    return (page.items || []).length > 0;
  }

  async function calendarEvents(email, cal, from, to, force) {
    const k = `${email}|${cal.id}`;
    const hit = cache.get(k);
    const window = `${from.toISOString()}/${to.toISOString()}`;
    const now = Date.now();
    if (!force && hit && hit.window === window && now - hit.fetchedAt < FULL_REFRESH_MS && !(await changedSince(email, cal, hit.fetchedAt))) {
      return hit.events;
    }
    const events = await fetchCalendarEvents(email, cal, from, to);
    cache.set(k, { events, fetchedAt: now, window });
    return events;
  }

  async function fetchEvents(from, to, { force = false } = {}) {
    if (!hasClient()) return { events: [], errors: [] };

    // A calendar shared between two connected accounts is fetched once
    const jobs = [];
    const seen = new Set();
    const errors = [];
    for (const acc of accounts()) {
      const enabled = acc.calendars.filter((c) => c.enabled);
      if (!enabled.length) continue;
      if (acc.expired) {
        errors.push(`${acc.email}: ${t('expired')}`);
        continue;
      }
      for (const cal of enabled) {
        if (seen.has(cal.id)) continue;
        seen.add(cal.id);
        jobs.push({ acc, cal });
      }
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
    for (const email of expired) errors.push(`${email}: ${t('expired')}`);
    return { events, errors };
  }

  function status() {
    return {
      hasClient: hasClient(),
      builtin: !!BUILTIN,
      custom: !!g().clientId,
      accounts: accounts().map((a) => ({
        email: a.email,
        expired: !!a.expired,
        calendars: a.calendars.map(({ id, name, color, enabled, primary }) => ({ id, name, color, enabled, primary })),
      })),
    };
  }

  /** selection: { [email]: [calendarId, ...] } — calendars to show, per account. */
  function setEnabled(selection) {
    for (const acc of accounts()) {
      if (!selection[acc.email]) continue;
      const set = new Set(selection[acc.email]);
      for (const c of acc.calendars) c.enabled = set.has(c.id);
    }
    saveConfig();
  }

  return { importClientFile, useBuiltinClient, signIn, signOut, syncCalendars, fetchEvents, status, setEnabled };
}

function localMidnight(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function resultPage(title, text) {
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  return `<!doctype html><meta charset="utf-8"><title>CalendaWin</title>
<body style="font:16px 'Segoe UI',sans-serif;background:#18181e;color:#ececf1;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><h1 style="font-weight:600;font-size:22px">${esc(title)}</h1><p style="color:#9a9aa8">${esc(text)}</p></div>`;
}

module.exports = { createGoogle };
