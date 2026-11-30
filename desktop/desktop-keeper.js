// "Show desktop" (Win+D, the corner of the taskbar) hides every window, widgets included.
// A desktop widget should stay: when the desktop itself becomes the foreground window,
// bring CalendaWin back above it without taking the focus.
const CHECK_EVERY_MS = 250;
const DESKTOP_CLASSES = new Set(['WorkerW', 'Progman']);
const HWND_TOPMOST = -1;
const HWND_NOTOPMOST = -2;
const SWP_NOSIZE = 0x1;
const SWP_NOMOVE = 0x2;
const SWP_NOACTIVATE = 0x10;

function createDesktopKeeper({ getWindow, isAlwaysOnTop }) {
  let user32;
  try {
    const koffi = require('koffi');
    const lib = koffi.load('user32.dll');
    user32 = {
      GetForegroundWindow: lib.func('intptr_t __stdcall GetForegroundWindow()'),
      GetClassNameW: lib.func('int __stdcall GetClassNameW(intptr_t hWnd, _Out_ uint8_t *name, int max)'),
      SetWindowPos: lib.func('bool __stdcall SetWindowPos(intptr_t hWnd, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)'),
    };
  } catch (err) {
    console.error('desktop keeper unavailable', err);
    return { stop() {} };
  }

  const nameBuf = Buffer.alloc(512);
  const className = (hwnd) => {
    const n = user32.GetClassNameW(hwnd, nameBuf, 256);
    return n > 0 ? nameBuf.toString('utf16le', 0, n * 2) : '';
  };
  const hwndOf = (win) => {
    const h = win.getNativeWindowHandle();
    return h.length === 8 ? h.readBigInt64LE(0) : BigInt(h.readInt32LE(0));
  };

  let onDesktop = false;
  const timer = setInterval(() => {
    const win = getWindow();
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    const fg = user32.GetForegroundWindow();
    const desktop = !!fg && DESKTOP_CLASSES.has(className(fg));
    if (desktop && !onDesktop) {
      // Briefly topmost puts it above the desktop layer; then back to a normal window
      const hwnd = hwndOf(win);
      const flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
      user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags);
      if (!isAlwaysOnTop()) user32.SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, flags);
    }
    onDesktop = desktop;
  }, CHECK_EVERY_MS);

  return { stop: () => clearInterval(timer) };
}

module.exports = { createDesktopKeeper };
