// Automatic updates for the version downloaded from GitHub (NSIS installer).
// Not used by the Microsoft Store version (the Store updates it), the portable .exe or dev runs.
const { app, dialog } = require('electron');

const FIRST_CHECK_MS = 30 * 1000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

function createUpdater({ t, onReady }) {
  const enabled = app.isPackaged && !process.windowsStore && !process.env.PORTABLE_EXECUTABLE_FILE;
  if (!enabled) return { enabled: false, check() {}, readyVersion: () => null, install() {} };

  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = true; // in the background, installed when the app quits
  autoUpdater.autoInstallOnAppQuit = true;

  let ready = null;
  let manual = false; // the user asked: answer even when there is nothing new
  const tell = (type, message) => dialog.showMessageBox({ type, title: 'CalendaWin', message });

  autoUpdater.on('update-available', (info) => {
    if (manual) tell('info', t('updateDownloading').replace('{v}', info.version));
    manual = false;
  });
  autoUpdater.on('update-not-available', () => {
    if (manual) tell('info', t('upToDate').replace('{v}', app.getVersion()));
    manual = false;
  });
  autoUpdater.on('update-downloaded', (info) => {
    ready = info.version;
    onReady(info.version);
  });
  autoUpdater.on('error', (err) => {
    console.error('updater', err);
    if (manual) tell('warning', t('updateError').replace('{e}', err.message.split('\n')[0]));
    manual = false;
  });

  function check(isManual = false) {
    manual = isManual;
    autoUpdater.checkForUpdates().catch(() => {}); // errors arrive through the 'error' event
  }

  setTimeout(check, FIRST_CHECK_MS);
  setInterval(check, CHECK_EVERY_MS);

  return {
    enabled: true,
    check,
    readyVersion: () => ready,
    install: () => autoUpdater.quitAndInstall(true, true), // silent, then start the new version
  };
}

module.exports = { createUpdater };
