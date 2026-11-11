// Processus principal : le seul à toucher au système (fichiers, chiffrement).
const { app, BrowserWindow, ipcMain, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '.env') });

// --- Stockage chiffré du jeton de session (coffre du système : DPAPI / Keychain) ---
const storeFile = () => path.join(app.getPath('userData'), 'session.bin');

function readStore() {
  try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(storeFile()))); }
  catch { return {}; }
}
function writeStore(obj) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Chiffrement indisponible : le jeton ne sera jamais écrit en clair.');
  }
  fs.writeFileSync(storeFile(), safeStorage.encryptString(JSON.stringify(obj)));
}

ipcMain.handle('secure:get', (_e, k) => readStore()[k] ?? null);
ipcMain.handle('secure:set', (_e, k, v) => { const s = readStore(); s[k] = v; writeStore(s); });
ipcMain.handle('secure:remove', (_e, k) => { const s = readStore(); delete s[k]; writeStore(s); });
ipcMain.handle('config', () => ({
  url: process.env.SUPABASE_URL,
  anonKey: process.env.SUPABASE_ANON_KEY,
}));

function createWindow() {
  const win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 960, minHeight: 600,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,   // la page ne partage pas ses objets avec le preload
      nodeIntegration: false,   // la page n'a pas accès à Node
      sandbox: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
