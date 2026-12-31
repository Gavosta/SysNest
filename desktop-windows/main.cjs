const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, powerMonitor, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const http = require('http');
const releaseVersion = require('./package.json').version;

const PORT = process.env.HUB_PORT || '3470';
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const HIDDEN_LAUNCH_ARG = '--hidden';
const LOGIN_ITEM_NAME = 'SysNest';

let mainWindow = null;
let tray = null;
let isQuitting = false;
let hasShownTrayHint = false;
let serverProcess = null;
let serverExitInfo = null;
let serverLogPath = '';
let desktopSettings = {
  openAtLogin: true,
  minimizeToTray: true,
  startMinimized: true,
};

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'desktop-settings.json');
}

function getWindowIconPath() {
  return path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png');
}

function readOsOpenAtLogin(startMinimized) {
  if (!app.isPackaged || (process.platform !== 'win32' && process.platform !== 'darwin')) {
    return null;
  }
  try {
    if (process.platform === 'win32') {
      const candidates = [
        { path: process.execPath, args: startMinimized ? [HIDDEN_LAUNCH_ARG] : [], name: LOGIN_ITEM_NAME },
        { path: process.execPath, args: [HIDDEN_LAUNCH_ARG], name: LOGIN_ITEM_NAME },
        { path: process.execPath, name: LOGIN_ITEM_NAME },
      ];
      return candidates.some((opts) => {
        const info = app.getLoginItemSettings(opts);
        return Boolean(info.openAtLogin || info.executableWillLaunchAtLogin);
      });
    }
    const info = app.getLoginItemSettings();
    return typeof info.openAtLogin === 'boolean' ? info.openAtLogin : null;
  } catch {
    return null;
  }
}

function loadDesktopSettings() {
  const settingsPath = getSettingsPath();
  let stored = {};
  let hasStoredFile = false;
  try {
    if (fs.existsSync(settingsPath)) {
      hasStoredFile = true;
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        stored = parsed;
      }
    }
  } catch {
    stored = {};
  }

  const startMinimized = typeof stored.startMinimized === 'boolean' ? stored.startMinimized : true;
  const minimizeToTray = typeof stored.minimizeToTray === 'boolean' ? stored.minimizeToTray : true;
  let openAtLogin;
  if (typeof stored.openAtLogin === 'boolean') {
    openAtLogin = stored.openAtLogin;
  } else {
    const osOpenAtLogin = readOsOpenAtLogin(startMinimized);
    openAtLogin = osOpenAtLogin !== null ? osOpenAtLogin : true;
  }

  desktopSettings = {
    openAtLogin,
    minimizeToTray,
    startMinimized,
  };
  if (!hasStoredFile || typeof stored.openAtLogin !== 'boolean') {
    saveDesktopSettings();
  }
  return desktopSettings;
}

function saveDesktopSettings() {
  try {
    const settingsPath = getSettingsPath();
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(desktopSettings, null, 2), 'utf8');
  } catch {
    // Ignore settings write failure
  }
}

function applyLoginItemSettings() {
  if (!app.isPackaged || (process.platform !== 'win32' && process.platform !== 'darwin')) {
    return;
  }
  try {
    const args = desktopSettings.startMinimized ? [HIDDEN_LAUNCH_ARG] : [];
    if (process.platform === 'win32') {
      if (desktopSettings.openAtLogin) {
        app.setLoginItemSettings({
          openAtLogin: true,
          path: process.execPath,
          args,
          name: LOGIN_ITEM_NAME,
        });
      } else {
        app.setLoginItemSettings({
          openAtLogin: false,
          path: process.execPath,
          args: [],
          name: LOGIN_ITEM_NAME,
        });
        app.setLoginItemSettings({
          openAtLogin: false,
          path: process.execPath,
          args: [HIDDEN_LAUNCH_ARG],
          name: LOGIN_ITEM_NAME,
        });
      }
    } else {
      app.setLoginItemSettings({
        openAtLogin: desktopSettings.openAtLogin,
        openAsHidden: desktopSettings.startMinimized,
      });
    }
  } catch {
    // Ignore OS startup registration errors in unsupported environments
  }
}

function broadcastSettingsChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desktop:settings-changed', { ...desktopSettings });
  }
}

function updateDesktopSettings(patch) {
  if (!patch || typeof patch !== 'object') {
    return { ...desktopSettings };
  }
  const next = { ...desktopSettings };
  if (typeof patch.openAtLogin === 'boolean') next.openAtLogin = patch.openAtLogin;
  if (typeof patch.minimizeToTray === 'boolean') next.minimizeToTray = patch.minimizeToTray;
  if (typeof patch.startMinimized === 'boolean') next.startMinimized = patch.startMinimized;

  const loginChanged =
    next.openAtLogin !== desktopSettings.openAtLogin ||
    next.startMinimized !== desktopSettings.startMinimized;

  desktopSettings = next;
  saveDesktopSettings();
  if (loginChanged) {
    applyLoginItemSettings();
  }
  updateTrayMenu();
  broadcastSettingsChanged();
  return { ...desktopSettings };
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    void createWindow({ showImmediately: true });
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.setSkipTaskbar(false);
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();
}

function hideMainWindowToTray(showHint = false) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.hide();
  if (showHint && !hasShownTrayHint && tray && process.platform === 'win32') {
    hasShownTrayHint = true;
    try {
      tray.displayBalloon({
        iconType: 'info',
        title: 'SysNest reste actif en arrière-plan',
        content: 'L’application a été réduite dans la zone de notification près de l’horloge. Faites un clic droit sur l’icône pour quitter.',
        respectQuietTime: true,
      });
    } catch {
      // Ignore unsupported balloon errors
    }
  }
}

function updateTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    {
      label: 'Ouvrir SysNest',
      click: () => showMainWindow(),
    },
    { type: 'separator' },
    {
      label: 'Lancer au démarrage de Windows',
      type: 'checkbox',
      checked: desktopSettings.openAtLogin,
      click: (menuItem) => {
        updateDesktopSettings({ openAtLogin: menuItem.checked });
      },
    },
    {
      label: 'Minimiser dans la zone de notification à la fermeture',
      type: 'checkbox',
      checked: desktopSettings.minimizeToTray,
      click: (menuItem) => {
        updateDesktopSettings({ minimizeToTray: menuItem.checked });
      },
    },
    {
      label: 'Démarrer réduit en arrière-plan',
      type: 'checkbox',
      checked: desktopSettings.startMinimized,
      enabled: desktopSettings.openAtLogin,
      click: (menuItem) => {
        updateDesktopSettings({ startMinimized: menuItem.checked });
      },
    },
    { type: 'separator' },
    {
      label: 'Quitter SysNest',
      click: () => {
        isQuitting = true;
        stopLocalServer();
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  if (tray) return;
  const iconPath = getWindowIconPath();
  const icon = fs.existsSync(iconPath)
    ? nativeImage.createFromPath(iconPath)
    : nativeImage.createEmpty();
  tray = new Tray(icon);
  tray.setToolTip('SysNest — Serveur Domestique');
  tray.on('click', () => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) {
      mainWindow.focus();
    } else {
      showMainWindow();
    }
  });
  tray.on('double-click', () => showMainWindow());
  tray.on('balloon-click', () => showMainWindow());
  updateTrayMenu();
}

function stopLocalServer() {
  if (serverProcess) {
    try {
      serverProcess.kill();
    } catch {
      // Ignore already-stopped process errors
    }
    serverProcess = null;
  }
}

function isTrustedIpcSender(event) {
  const senderUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || '';
  return senderUrl.startsWith(SERVER_URL);
}

function registerIpcHandlers() {
  ipcMain.handle('desktop:get-settings', (event) => {
    if (!isTrustedIpcSender(event)) {
      throw new Error('Origine IPC non autorisée.');
    }
    return { ...desktopSettings };
  });

  ipcMain.handle('desktop:update-settings', (event, patch) => {
    if (!isTrustedIpcSender(event)) {
      throw new Error('Origine IPC non autorisée.');
    }
    return updateDesktopSettings(patch);
  });

  ipcMain.handle('desktop:hide-to-tray', (event) => {
    if (!isTrustedIpcSender(event)) {
      throw new Error('Origine IPC non autorisée.');
    }
    hideMainWindowToTray();
  });

  ipcMain.handle('desktop:quit', (event) => {
    if (!isTrustedIpcSender(event)) {
      throw new Error('Origine IPC non autorisée.');
    }
    isQuitting = true;
    stopLocalServer();
    app.quit();
  });
}

function probeServerReady() {
  return new Promise((resolve) => {
    const req = http.get(`${SERVER_URL}/api/auth/status`, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 400);
    });
    req.setTimeout(1500, () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

function waitForServer(retries = 45) {
  return new Promise((resolve, reject) => {
    const attempt = async (left) => {
      if (await probeServerReady()) {
        resolve();
        return;
      }
      if (serverExitInfo && serverProcess === null) {
        reject(new Error(`Le serveur local SysNest s'est arrêté (${serverExitInfo}).`));
        return;
      }
      if (left <= 0) {
        reject(new Error('Délai de démarrage du serveur local SysNest dépassé.'));
        return;
      }
      setTimeout(() => void attempt(left - 1), 400);
    };
    void attempt(retries);
  });
}

function readServerLogTail(maxChars = 2500) {
  if (!serverLogPath) return '';
  try {
    if (!fs.existsSync(serverLogPath)) return '';
    const raw = fs.readFileSync(serverLogPath, 'utf8');
    return raw.length > maxChars ? raw.slice(-maxChars) : raw;
  } catch {
    return '';
  }
}

function startLocalServer() {
  const bundledDir = path.join(__dirname, 'app-server');
  const bundledServer = path.join(bundledDir, 'server.cjs');
  const persistentDataDir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(persistentDataDir, { recursive: true });
  serverLogPath = path.join(persistentDataDir, 'server.log');
  serverExitInfo = null;

  let logFd = 'ignore';
  try {
    fs.writeFileSync(serverLogPath, `[${new Date().toISOString()}] Démarrage SysNest v${releaseVersion}\n`, 'utf8');
    logFd = fs.openSync(serverLogPath, 'a');
  } catch {
    logFd = 'ignore';
  }

  const stdioConfig = typeof logFd === 'number' ? ['ignore', logFd, logFd] : 'ignore';

  if (fs.existsSync(bundledServer)) {
    serverProcess = spawn(process.execPath, [bundledServer], {
      cwd: bundledDir,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        NODE_ENV: 'production',
        HUB_PORT: PORT,
        SYSNEST_DATA_DIR: persistentDataDir,
        SYSNEST_RELEASE_VERSION: releaseVersion,
      },
      stdio: stdioConfig,
      windowsHide: true,
    });
  } else {
    // Fallback for running desktop-windows directly in dev repo
    const repoRoot = path.resolve(__dirname, '..');
    const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    serverProcess = spawn(npxCmd, ['tsx', 'server.ts'], {
      cwd: repoRoot,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        HUB_PORT: PORT,
        SYSNEST_DATA_DIR: persistentDataDir,
        SYSNEST_RELEASE_VERSION: releaseVersion,
      },
      stdio: stdioConfig,
      windowsHide: true,
    });
  }

  if (typeof logFd === 'number') {
    try {
      fs.closeSync(logFd);
    } catch {
      // Child process inherited descriptor
    }
  }

  serverProcess.on('exit', (code, signal) => {
    serverExitInfo = `code ${code ?? 'null'}${signal ? `, signal ${signal}` : ''}`;
    serverProcess = null;
  });
}

function buildErrorHtml(message, details) {
  const esc = (s) => String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>SysNest — Erreur de démarrage</title>
<style>
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, sans-serif; background: #0b1120; color: #e2e8f0; display: grid; place-items: center; min-height: 100vh; padding: 24px; box-sizing: border-box; }
  .card { max-width: 720px; width: 100%; background: #111827; border: 1px solid #1e293b; border-radius: 16px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.45); }
  h1 { margin: 0 0 8px; font-size: 20px; color: #f8fafc; }
  p { margin: 0 0 16px; color: #94a3b8; line-height: 1.5; font-size: 14px; }
  pre { background: #020617; border: 1px solid #1e293b; border-radius: 10px; padding: 14px; font-size: 12px; color: #fda4af; overflow: auto; max-height: 260px; white-space: pre-wrap; word-break: break-word; }
  button { margin-top: 16px; background: linear-gradient(90deg, #0ea5e9, #8b5cf6); color: #fff; border: 0; border-radius: 10px; padding: 10px 18px; font-weight: 600; cursor: pointer; font-size: 14px; }
</style>
</head>
<body>
  <div class="card">
    <h1>Impossible de charger SysNest</h1>
    <p>${esc(message)}</p>
    ${details ? `<pre>${esc(details)}</pre>` : ''}
    <button onclick="window.location.href='${SERVER_URL}'">Réessayer</button>
  </div>
</body>
</html>`;
}

function shouldStartHidden() {
  const launchedWithHiddenArg = process.argv.includes(HIDDEN_LAUNCH_ARG);
  let openedAtLogin = false;
  if (app.isPackaged && (process.platform === 'win32' || process.platform === 'darwin')) {
    try {
      const loginInfo =
        process.platform === 'win32'
          ? app.getLoginItemSettings({
              path: process.execPath,
              args: desktopSettings.startMinimized ? [HIDDEN_LAUNCH_ARG] : [],
              name: LOGIN_ITEM_NAME,
            })
          : app.getLoginItemSettings();
      openedAtLogin = Boolean(loginInfo.wasOpenedAtLogin);
    } catch {
      openedAtLogin = false;
    }
  }
  return launchedWithHiddenArg || (openedAtLogin && desktopSettings.startMinimized);
}

async function createWindow(options = {}) {
  if (!(await probeServerReady())) {
    startLocalServer();
  }

  const startHidden = options.showImmediately ? false : shouldStartHidden();
  const windowIcon = getWindowIconPath();
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    show: !startHidden,
    backgroundColor: '#0b1120',
    title: 'SysNest — Serveur Domestique Windows',
    ...(fs.existsSync(windowIcon) ? { icon: windowIcon } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow = win;

  if (process.platform === 'win32' && fs.existsSync(windowIcon)) {
    win.setIcon(windowIcon);
  }
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('close', (event) => {
    if (!isQuitting && desktopSettings.minimizeToTray && tray) {
      event.preventDefault();
      hideMainWindowToTray(true);
    }
  });

  win.on('session-end', () => {
    isQuitting = true;
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  let showingDiagnostic = false;
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    if (showingDiagnostic || !validatedURL.startsWith(SERVER_URL)) return;
    showingDiagnostic = true;
    const logTail = readServerLogTail();
    const html = buildErrorHtml(
      `Le serveur local (${SERVER_URL}) n'a pas répondu (${errorDescription || errorCode}).`,
      logTail || `Journal : ${serverLogPath}`
    );
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });

  try {
    await waitForServer();
    showingDiagnostic = false;
    await win.loadURL(SERVER_URL);
  } catch (err) {
    showingDiagnostic = true;
    const logTail = readServerLogTail();
    const msg = err instanceof Error ? err.message : 'Erreur de démarrage du serveur local.';
    const html = buildErrorHtml(msg, logTail || `Journal : ${serverLogPath}`);
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.sysnest.desktop');
  }

  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(() => {
    loadDesktopSettings();
    applyLoginItemSettings();
    registerIpcHandlers();
    createTray();
    void createWindow();

    powerMonitor.on('shutdown', () => {
      isQuitting = true;
      stopLocalServer();
    });
  });

  app.on('activate', () => {
    showMainWindow();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (tray) {
      tray.destroy();
      tray = null;
    }
    stopLocalServer();
  });

  app.on('window-all-closed', () => {
    if (!isQuitting && desktopSettings.minimizeToTray && tray) {
      return;
    }
    stopLocalServer();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
