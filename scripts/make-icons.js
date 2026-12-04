'use strict';

/**
 * Renders the SVG logo to build/icon.png with a real Electron window, so the
 * installer icon matches the in-app mark without adding an image dependency.
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const buildDir = path.join(root, 'build');
const source = path.join(root, 'src', 'renderer', 'assets', 'logo.svg');
const target = path.join(buildDir, 'icon.png');

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  try {
    fs.mkdirSync(buildDir, { recursive: true });
    const svg = fs.readFileSync(source, 'utf8');
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;padding:0;background:transparent;overflow:hidden}
      svg{display:block;width:512px;height:512px}
    </style></head><body>${svg}</body></html>`;
    const page = path.join(buildDir, 'icon-source.html');
    fs.writeFileSync(page, html, 'utf8');

    const win = new BrowserWindow({
      width: 512,
      height: 512,
      show: false,
      frame: false,
      transparent: true,
      webPreferences: { offscreen: true, contextIsolation: true, sandbox: true },
    });
    await win.loadFile(page);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const image = await win.webContents.capturePage();
    const size = image.getSize();
    if (!size.width || !size.height) throw new Error('empty capture');
    fs.writeFileSync(target, image.toPNG());
    fs.unlinkSync(page);
    process.stdout.write(`ICON_OK ${target} ${size.width}x${size.height}\n`);
    app.exit(0);
  } catch (error) {
    process.stdout.write(`ICON_FAIL ${error.stack}\n`);
    app.exit(1);
  }
});
