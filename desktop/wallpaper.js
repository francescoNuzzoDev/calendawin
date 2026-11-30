// The current desktop wallpaper, used to draw the "glass" behind the widget.
// Windows keeps a copy of the image it is showing in TranscodedWallpaper (also for
// slideshows and Spotlight); the registry has the original path and the fit style.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// WallpaperStyle registry values -> how the image is laid out on each display
const STYLES = { 10: 'fill', 6: 'fit', 2: 'stretch', 22: 'span', 0: 'center' };

function regValue(name) {
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Control Panel\\Desktop', '/v', name], { encoding: 'utf8', windowsHide: true });
    const m = out.match(new RegExp(`${name}\\s+REG_\\w+\\s+(.*)`));
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

function wallpaperFile(appDataDir) {
  const transcoded = path.join(appDataDir, 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper');
  if (fs.existsSync(transcoded)) return transcoded;
  const original = regValue('WallPaper');
  return original && fs.existsSync(original) ? original : null;
}

function mimeOf(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  if (buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  return 'image/jpeg';
}

function createWallpaperWatcher(appDataDir, onChange) {
  let stamp = '';

  function read() {
    const file = wallpaperFile(appDataDir);
    if (!file) return null;
    const buf = fs.readFileSync(file);
    const tile = regValue('TileWallpaper') === '1';
    const style = tile ? 'tile' : STYLES[Number(regValue('WallpaperStyle'))] || 'fill';
    stamp = `${file}|${fs.statSync(file).mtimeMs}|${style}`;
    return { dataUrl: `data:${mimeOf(buf)};base64,${buf.toString('base64')}`, style };
  }

  function currentStamp() {
    const file = wallpaperFile(appDataDir);
    if (!file) return '';
    const tile = regValue('TileWallpaper') === '1';
    const style = tile ? 'tile' : STYLES[Number(regValue('WallpaperStyle'))] || 'fill';
    return `${file}|${fs.statSync(file).mtimeMs}|${style}`;
  }

  // Cheap check (file date + style) once a minute; the image is re-read only when it changed
  const timer = setInterval(() => {
    try {
      if (stamp && currentStamp() !== stamp) onChange();
    } catch {
      // wallpaper being replaced: try again next time
    }
  }, 60 * 1000);

  return { read, stop: () => clearInterval(timer) };
}

module.exports = { createWallpaperWatcher };
