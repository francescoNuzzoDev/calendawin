const { app, BrowserWindow, ipcMain, Menu, Tray, Notification, nativeImage, nativeTheme, screen, powerMonitor, dialog, shell } = require('electron');
const path = require('path');
const { execFile } = require('child_process');
const fs = require('fs');
const { fetchEvents } = require('./calendar');
const { createGoogle } = require('./google');
const { createMicrosoft } = require('./microsoft');
const { isMeetingUrl } = require('./meeting');
const { createWallpaperWatcher } = require('./wallpaper');
const i18n = require('./i18n');
const { createReminders } = require('./reminders');
const { createUpdater } = require('./updater');
const { createDesktopKeeper } = require('./desktop-keeper');

const { t } = i18n;

const COLORS = ['#7aa2f7', '#f7768e', '#9ece6a', '#e0af68', '#bb9af7', '#2ac3de', '#ff9e64'];
const WIDTH = 330;
const HEIGHTS = { full: 580, next: 200 };
const VIEWS = Object.keys(HEIGHTS);
// The widget can be resized from its corner grip (also when the window is transparent)
const SIZE_LIMITS = { minW: 300, maxW: 720, minH: 420, maxH: 1600 };
const clamp = (v, lo, hi) => Math.round(Math.min(Math.max(v, lo), hi));
const widgetWidth = () => clamp(config.size?.width || WIDTH, SIZE_LIMITS.minW, SIZE_LIMITS.maxW);
const fullHeight = () => clamp(config.size?.height || HEIGHTS.full, SIZE_LIMITS.minH, SIZE_LIMITS.maxH);
const viewHeight = (view) => (view === 'full' ? fullHeight() : HEIGHTS.next);

let win;
const configPath = () => path.join(app.getPath('userData'), 'config.json');

// Folders used before the rename to CalendaWin (packaged and dev builds)
const LEGACY_DIRS = ['Calendar Widget', 'calendar-widget'];

function loadConfig() {
  const candidates = [configPath(), ...LEGACY_DIRS.map((d) => path.join(app.getPath('appData'), d, 'config.json'))];
  for (const file of candidates) {
    try {
      const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (file !== configPath()) saveConfig(cfg);
      return cfg;
    } catch {
      // try the next location
    }
  }
  return { calendars: [], alwaysOnTop: false };
}

function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2));
}

let config;
let google;
let microsoft;
let settingsOpen = false;

// Shared with the Widgets-board widget, which has no Google login of its own.
// Holds events only: no links, no tokens.
function writeEventsCache(res) {
  const file = path.join(app.getPath('userData'), 'events.json');
  const payload = {
    version: 1,
    lang: i18n.getLang(),
    updatedAt: res.updatedAt,
    errors: res.errors,
    events: res.events.map(({ title, location, allDay, start, end, startDay, endDay, calendar, meetUrl }) =>
      ({ title, location, allDay, start, end, startDay, endDay, calendar, meetUrl })),
  };
  fs.writeFileSync(file + '.tmp', JSON.stringify(payload));
  fs.renameSync(file + '.tmp', file);
}

async function fetchAll(force = false) {
  const res = await fetchEvents(config.calendars, [google.fetchEvents, microsoft.fetchEvents], { force });
  try {
    writeEventsCache(res);
  } catch (err) {
    console.error('events cache', err);
  }
  lastEvents = res.events;
  lastResult = res;
  if (bigWin && !bigWin.isDestroyed()) bigWin.webContents.send('events', res);
  reminders?.update(lastEvents);
  updateTrayTooltip();
  return res;
}

// ---------- reminders, tray icon, updates ----------

const REMINDER_CHOICES = [0, 1, 5, 10, 15, 30];
const reminderMinutes = () => (REMINDER_CHOICES.includes(config.reminderMinutes) ? config.reminderMinutes : 5);
const timeLocale = () => (i18n.getLang() === 'en' ? 'en-GB' : 'it-IT');
let lastEvents = [];
let reminders;
let tray;
let updater;

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function updateTrayTooltip() {
  if (!tray) return;
  const now = Date.now();
  const next = lastEvents.find((e) => !e.allDay && new Date(e.start).getTime() > now);
  if (!next) {
    tray.setToolTip('CalendaWin');
    return;
  }
  const time = new Intl.DateTimeFormat(timeLocale(), { hour: '2-digit', minute: '2-digit' }).format(new Date(next.start));
  const title = next.title.length > 60 ? `${next.title.slice(0, 59)}…` : next.title;
  tray.setToolTip(`CalendaWin\n${t('trayNext').replace('{title}', title).replace('{time}', time)}`);
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png')));
  tray.setToolTip('CalendaWin');
  tray.on('click', showWindow);
  tray.on('right-click', () => tray.popUpContextMenu(Menu.buildFromTemplate(menuTemplate(true))));
}

function onUpdateReady(version) {
  if (!Notification.isSupported()) return;
  const n = new Notification({
    title: t('updateReadyTitle'),
    body: t('updateReadyBody').replace('{v}', version),
    icon: path.join(__dirname, 'assets', 'icon.png'),
  });
  n.on('click', () => updater.install());
  n.show();
}

const currentView = () => (VIEWS.includes(config.view) ? config.view : 'full');

function setView(view) {
  if (!VIEWS.includes(view)) return;
  config.view = view;
  saveConfig(config);
  if (!win) return;
  setHeight(viewHeight(view));
  win.webContents.send('view', view);
}

// clear: really transparent window · frosted: blurred wallpaper behind · dark: opaque
const THEMES = ['clear', 'frosted', 'dark'];
const currentTheme = () => {
  if (config.theme === 'glass') return 'clear'; // 1.6.x "Liquid Glass"
  return THEMES.includes(config.theme) ? config.theme : 'clear';
};

// Colors: light or dark, or follow Windows ('auto')
const COLOR_SCHEMES = ['auto', 'light', 'dark'];
const colorScheme = () => (COLOR_SCHEMES.includes(config.colorScheme) ? config.colorScheme : 'auto');
const colorsInfo = () => ({ scheme: colorScheme(), systemDark: nativeTheme.shouldUseDarkColors });
const isLight = () => colorScheme() === 'light' || (colorScheme() === 'auto' && !nativeTheme.shouldUseDarkColors);

// Where the window is on its display: the renderer aligns the wallpaper behind it
function sendGeometry() {
  if (!win || win.isDestroyed()) return;
  const bounds = win.getBounds();
  const displays = screen.getAllDisplays().map((d) => d.bounds);
  const display = screen.getDisplayMatching(bounds);
  win.webContents.send('geometry', { window: bounds, display: display.bounds, scaleFactor: display.scaleFactor, displays });
}

function setHeight(height) {
  const [x, y] = win.getPosition();
  // Size changes are refused while the window is not resizable
  win.setResizable(true);
  win.setBounds({ x, y, width: win.getSize()[0], height });
  win.setResizable(false);
}

function defaultPosition() {
  const { workArea } = screen.getPrimaryDisplay();
  return { x: workArea.x + workArea.width - widgetWidth() - 24, y: workArea.y + 24 };
}

function positionIsVisible(pos) {
  return screen.getAllDisplays().some(({ workArea: w }) =>
    pos.x >= w.x - WIDTH + 40 && pos.x <= w.x + w.width - 40 && pos.y >= w.y && pos.y <= w.y + w.height - 40);
}

function createWindow() {
  const pos = config.position && positionIsVisible(config.position) ? config.position : defaultPosition();
  const clear = currentTheme() === 'clear';
  win = new BrowserWindow({
    width: widgetWidth(),
    height: viewHeight(currentView()),
    x: pos.x,
    y: pos.y,
    frame: false,
    // A transparent window shows the windows behind it (no blur: Windows only blurs focused windows)
    transparent: clear,
    backgroundColor: clear ? '#00000000' : isLight() ? '#f6f6f9' : '#18181e',
    roundedCorners: !clear,
    hasShadow: !clear,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: !!config.alwaysOnTop,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.showInactive());

  let saveTimer;
  win.on('move', sendGeometry);
  win.on('resize', sendGeometry);
  win.on('moved', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const [x, y] = win.getPosition();
      config.position = { x, y };
      saveConfig(config);
    }, 300);
  });
}

// Big calendar: a normal window (maximize, snap, F11 for full screen) with the whole month
let bigWin = null;
let lastResult = null;

function openBigCalendar() {
  if (bigWin && !bigWin.isDestroyed()) {
    if (bigWin.isMinimized()) bigWin.restore();
    bigWin.show();
    bigWin.focus();
    return;
  }
  const b = config.bigBounds || {};
  bigWin = new BrowserWindow({
    width: b.width || 1180,
    height: b.height || 780,
    ...(Number.isFinite(b.x) && Number.isFinite(b.y) && positionIsVisible(b) ? { x: b.x, y: b.y } : {}),
    minWidth: 720,
    minHeight: 480,
    title: 'CalendaWin',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    backgroundColor: isLight() ? '#f6f6f9' : '#18181e',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  bigWin.setMenu(null);
  bigWin.loadFile(path.join(__dirname, 'renderer', 'big.html'));
  bigWin.once('ready-to-show', () => {
    if (b.maximized) bigWin.maximize();
    bigWin.show();
  });
  // F11: full screen; Esc leaves it
  bigWin.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      bigWin.setFullScreen(!bigWin.isFullScreen());
      e.preventDefault();
    } else if (input.key === 'Escape' && bigWin.isFullScreen()) {
      bigWin.setFullScreen(false);
    }
  });
  bigWin.on('close', () => {
    config.bigBounds = { ...bigWin.getNormalBounds(), maximized: bigWin.isMaximized() };
    saveConfig(config);
  });
  bigWin.on('closed', () => {
    bigWin = null;
  });
}

function recreateWindow() {
  const old = win;
  const [x, y] = old.getPosition();
  config.position = { x, y };
  saveConfig(config);
  settingsOpen = false;
  createWindow(); // the new one first, so the app never has zero windows
  old.destroy();
}

// In dev the exe is electron.exe, so the app folder must be passed as an argument.
// The portable build runs from a temp folder: register the original .exe instead.
const loginItem = () => {
  if (!app.isPackaged) return { path: process.execPath, args: [app.getAppPath()] };
  if (process.env.PORTABLE_EXECUTABLE_FILE) return { path: process.env.PORTABLE_EXECUTABLE_FILE };
  return {};
};

// Microsoft Store (MSIX) package: "Start with Windows" is a StartupTask in the package manifest.
// Electron cannot reach it, so the widget provider (same package) reads and changes it.
const isStore = !!process.windowsStore;
let storeStartup = false;
function storeStartupTask(action) {
  const exe = path.join(path.dirname(process.execPath), '..', 'widget', 'CalendaWin.Widget.exe');
  return new Promise((resolve) => {
    execFile(exe, ['-StartupTask', action], { windowsHide: true }, (err) => {
      const code = err ? err.code : 0; // exit code: 0 off, 1 on, 2 blocked, 3 unavailable
      storeStartup = code === 1;
      resolve(code);
    });
  });
}

function setStartup(on) {
  if (!isStore) {
    app.setLoginItemSettings({ openAtLogin: on, ...loginItem() });
    return;
  }
  storeStartupTask(on ? 'enable' : 'disable').then((code) => {
    if (on && code === 2) dialog.showMessageBox(win, { type: 'info', message: t('startupBlocked') });
  });
}

const DEVELOPER = { name: 'Francesco Nuzzo', email: 'francesco.nuzzo.dev@gmail.com' };
const WEBSITE = 'https://calendawin.theblackmesa.xyz';
const DONATE_URL = 'https://paypal.me/Tcheat';
const openDonate = () => shell.openExternal(DONATE_URL);

async function showAbout() {
  const { response } = await dialog.showMessageBox(win, {
    type: 'info',
    title: t('aboutTitle'),
    message: `CalendaWin ${app.getVersion()}`,
    detail: `${t('developedBy')} ${DEVELOPER.name}\n${DEVELOPER.email}\n\n${WEBSITE.replace('https://', '')}`,
    buttons: [t('ok'), t('website'), t('writeEmail'), t('donate')],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (response === 1) shell.openExternal(WEBSITE);
  if (response === 3) openDonate();
  if (response === 2) shell.openExternal(`mailto:${DEVELOPER.email}?subject=CalendaWin%20${app.getVersion()}`);
}

function showContextMenu() {
  Menu.buildFromTemplate(menuTemplate(false)).popup({ window: win });
}

/** The right-click menu of the widget and of the tray icon (fromTray adds Show/Hide). */
function menuTemplate(fromTray) {
  const login = isStore ? storeStartup : app.getLoginItemSettings(loginItem()).openAtLogin;
  const ready = updater?.readyVersion();
  return [
    ...(ready ? [{ label: t('updateRestart').replace('{v}', ready), click: () => updater.install() }, { type: 'separator' }] : []),
    ...(fromTray
      ? [win?.isVisible() ? { label: t('hide'), click: () => win.hide() } : { label: t('show'), click: showWindow }, { type: 'separator' }]
      : []),
    { label: t('openBig'), click: openBigCalendar },
    { label: t('refresh'), click: () => win.webContents.send('refresh') },
    { label: t('settings'), click: () => win.webContents.send('open-settings') },
    { type: 'separator' },
    {
      label: t('nextOnly'),
      type: 'checkbox',
      checked: currentView() === 'next',
      click: (item) => setView(item.checked ? 'next' : 'full'),
    },
    {
      label: t('onTop'),
      type: 'checkbox',
      checked: !!config.alwaysOnTop,
      click: (item) => {
        config.alwaysOnTop = item.checked;
        win.setAlwaysOnTop(item.checked);
        saveConfig(config);
      },
    },
    {
      label: t('startup'),
      type: 'checkbox',
      checked: login,
      click: (item) => setStartup(item.checked),
    },
    {
      label: t('resetPos'),
      click: () => {
        const p = defaultPosition();
        win.setPosition(p.x, p.y);
      },
    },
    { type: 'separator' },
    ...(updater?.enabled && !ready ? [{ label: t('checkUpdates'), click: () => updater.check(true) }] : []),
    { label: t('support'), click: openDonate },
    { label: t('about'), click: showAbout },
    { label: t('quit'), click: () => app.quit() },
  ];
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // calendawin://settings (from the Widgets board widget) opens the settings
  const wantsSettings = (argv) => argv.some((a) => /^calendawin:\/\/settings/i.test(a));
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (wantsSettings(argv)) win.webContents.send('open-settings');
  });

  app.whenReady().then(() => {
    config = loadConfig();
    i18n.setLang(config.lang || i18n.detect(app.getLocale()));
    // First run: a short setup (language, theme, calendars). Not for people who already set it up.
    if (config.setupDone === undefined) {
      config.setupDone = !!(config.calendars?.length || config.google?.accounts?.length);
      saveConfig(config);
    }
    ipcMain.on('get-lang', (e) => {
      e.returnValue = i18n.getLang();
    });
    ipcMain.handle('set-lang', (_e, lang) => {
      if (!i18n.LANGS.includes(lang)) return;
      config.lang = lang;
      i18n.setLang(lang);
      saveConfig(config);
      bigWin?.webContents.send('lang', lang);
    });
    ipcMain.handle('needs-setup', () => !config.setupDone);
    ipcMain.handle('setup-done', () => {
      config.setupDone = true;
      saveConfig(config);
    });
    ipcMain.handle('get-calendars', () => config.calendars.map((c) => c.url));
    ipcMain.handle('set-calendars', (_e, urls) => {
      config.calendars = urls
        .map((u) => u.trim())
        .filter(Boolean)
        .map((url, i) => ({ url, color: COLORS[i % COLORS.length] }));
      saveConfig(config);
      return true;
    });
    ipcMain.handle('get-view', () => currentView());

    const wallpaper = createWallpaperWatcher(app.getPath('appData'), () => win?.webContents.send('wallpaper-changed'));
    ipcMain.handle('get-wallpaper', () => {
      try {
        return wallpaper.read();
      } catch (err) {
        console.error('wallpaper', err);
        return null;
      }
    });
    ipcMain.on('get-geometry', sendGeometry);
    ipcMain.handle('get-theme', () => currentTheme());
    ipcMain.handle('get-colors', () => colorsInfo());
    ipcMain.handle('set-color-scheme', (_e, scheme) => {
      if (!COLOR_SCHEMES.includes(scheme)) return;
      config.colorScheme = scheme;
      saveConfig(config);
      bigWin?.webContents.send('colors', colorsInfo());
    });
    nativeTheme.on('updated', () => {
      win?.webContents.send('colors', colorsInfo());
      bigWin?.webContents.send('colors', colorsInfo());
    });
    ipcMain.handle('get-clarity', () => (Number.isFinite(config.glassClarity) ? config.glassClarity : 85));
    ipcMain.handle('set-clarity', (_e, value) => {
      config.glassClarity = Math.min(100, Math.max(0, Math.round(Number(value) || 0)));
      saveConfig(config);
    });
    ipcMain.handle('set-theme', (_e, theme) => {
      if (!THEMES.includes(theme)) return;
      const wasClear = currentTheme() === 'clear';
      config.theme = theme;
      // Transparency can only be chosen when a window is created
      if (wasClear !== (theme === 'clear')) setImmediate(recreateWindow);
      saveConfig(config);
    });
    screen.on('display-metrics-changed', sendGeometry);
    ipcMain.handle('set-view', (_e, view) => setView(view));
    ipcMain.handle('fetch-events', (_e, force) => fetchAll(!!force));
    ipcMain.handle('last-events', () => lastResult || fetchAll());
    ipcMain.on('open-big', openBigCalendar);
    ipcMain.on('toggle-fullscreen', () => bigWin?.setFullScreen(!bigWin.isFullScreen()));

    google = createGoogle({
      userDataDir: app.getPath('userData'),
      getConfig: () => config,
      saveConfig: () => saveConfig(config),
    });
    microsoft = createMicrosoft({
      userDataDir: app.getPath('userData'),
      getConfig: () => config,
      saveConfig: () => saveConfig(config),
    });
    ipcMain.handle('ms-status', () => microsoft.status());
    ipcMain.handle('ms-sign-in', async (_e, loginHint) => {
      await microsoft.signIn(loginHint);
      return microsoft.status();
    });
    ipcMain.handle('ms-sign-out', async (_e, email) => {
      await microsoft.signOut(email);
      return microsoft.status();
    });
    ipcMain.handle('ms-sync', async () => {
      await microsoft.syncCalendars();
      return microsoft.status();
    });
    ipcMain.handle('ms-set-enabled', (_e, selection) => microsoft.setEnabled(selection));
    ipcMain.handle('google-status', () => google.status());
    ipcMain.handle('google-import', async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, {
        title: t('importTitle'),
        filters: [{ name: 'JSON', extensions: ['json'] }],
        properties: ['openFile'],
      });
      if (!canceled && filePaths[0]) google.importClientFile(filePaths[0]);
      return google.status();
    });
    ipcMain.handle('google-use-builtin', () => {
      google.useBuiltinClient();
      return google.status();
    });
    ipcMain.handle('google-sign-in', async (_e, loginHint) => {
      await google.signIn(loginHint);
      return google.status();
    });
    ipcMain.handle('google-sign-out', async (_e, email) => {
      await google.signOut(email);
      return google.status();
    });
    ipcMain.handle('google-sync', async () => {
      await google.syncCalendars();
      return google.status();
    });
    ipcMain.handle('google-set-enabled', (_e, selection) => google.setEnabled(selection));
    ipcMain.on('open-google-console', () => shell.openExternal('https://console.cloud.google.com/apis/credentials'));
    ipcMain.on('context-menu', showContextMenu);
    ipcMain.on('show-about', showAbout);
    ipcMain.on('open-donate', openDonate);
    ipcMain.handle('get-reminder', () => reminderMinutes());
    ipcMain.handle('set-reminder', (_e, minutes) => {
      if (!REMINDER_CHOICES.includes(minutes)) return;
      config.reminderMinutes = minutes;
      saveConfig(config);
      reminders.check();
    });
    // Re-checked here: the renderer never opens arbitrary links
    ipcMain.on('open-link', (_e, url) => {
      try {
        if (['https:', 'http:'].includes(new URL(url).protocol)) shell.openExternal(url);
      } catch {
        // not a URL: ignore
      }
    });
    ipcMain.on('open-meeting', (_e, url) => {
      if (isMeetingUrl(url)) shell.openExternal(url);
    });
    // Compact view: the window follows the height of its content
    let sizeSaveTimer;
    ipcMain.on('resize-widget', (_e, size) => {
      if (!win || settingsOpen) return;
      const [x, y] = win.getPosition();
      const width = clamp(Number(size?.width) || WIDTH, SIZE_LIMITS.minW, SIZE_LIMITS.maxW);
      // The compact view keeps the height that fits its content
      const height = currentView() === 'full' ? clamp(Number(size?.height) || HEIGHTS.full, SIZE_LIMITS.minH, SIZE_LIMITS.maxH) : win.getSize()[1];
      win.setResizable(true);
      win.setBounds({ x, y, width, height });
      win.setResizable(false);
      config.size = { width, height: currentView() === 'full' ? height : config.size?.height || HEIGHTS.full };
      clearTimeout(sizeSaveTimer);
      sizeSaveTimer = setTimeout(() => saveConfig(config), 400);
    });
    ipcMain.on('reset-widget-size', () => {
      if (!win || settingsOpen) return;
      delete config.size;
      saveConfig(config);
      const [x, y] = win.getPosition();
      win.setResizable(true);
      win.setBounds({ x, y, width: WIDTH, height: currentView() === 'full' ? HEIGHTS.full : win.getSize()[1] });
      win.setResizable(false);
    });
    ipcMain.on('fit-height', (_e, height) => {
      if (currentView() === 'next' && !settingsOpen) setHeight(Math.round(Math.min(Math.max(height, 150), 420)));
    });
    // The settings panel needs the full height, also in the compact view
    ipcMain.on('settings-open', (_e, open) => {
      settingsOpen = open;
      setHeight(open ? Math.max(fullHeight(), HEIGHTS.full) : viewHeight(currentView()));
    });

    // Notifications of the installed app are attributed to its Start menu shortcut
    if (!isStore) app.setAppUserModelId('local.calendawin');
    reminders = createReminders({
      getMinutes: reminderMinutes,
      t,
      locale: timeLocale,
      iconPath: path.join(__dirname, 'assets', 'icon.png'),
      onClick: (ev) => (ev.meetUrl && isMeetingUrl(ev.meetUrl) ? shell.openExternal(ev.meetUrl) : showWindow()),
    });
    updater = createUpdater({ t, onReady: onUpdateReady });
    createTray();
    createDesktopKeeper({ getWindow: () => win, isAlwaysOnTop: () => !!config.alwaysOnTop });
    setInterval(updateTrayTooltip, 60 * 1000);

    createWindow();
    if (wantsSettings(process.argv)) win.webContents.once('did-finish-load', () => win.webContents.send('open-settings'));
    if (isStore) storeStartupTask('get');
    powerMonitor.on('resume', () => win?.webContents.send('refresh'));
  });

  app.on('window-all-closed', () => app.quit());
}
