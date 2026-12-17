const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const http = require('http');
const releaseVersion = require('./package.json').version;

const PORT = process.env.HUB_PORT || '3000';
const SERVER_URL = `http://127.0.0.1:${PORT}`;
let serverProcess = null;

function waitForServer(retries = 35) {
  return new Promise((resolve, reject) => {
    const attempt = (left) => {
      const req = http.get(`${SERVER_URL}/api/auth/status`, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (left <= 0) reject(new Error('SysNest local server failed to start'));
        else setTimeout(() => attempt(left - 1), 400);
      });
    };
    attempt(retries);
  });
}

function startLocalServer() {
  const bundledDir = path.join(__dirname, 'app-server');
  const bundledServer = path.join(bundledDir, 'server.cjs');
  const persistentDataDir = path.join(app.getPath('userData'), 'data');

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
      stdio: 'ignore',
      windowsHide: true,
    });
    return;
  }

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
    stdio: 'ignore',
    windowsHide: true,
  });
}

async function createWindow() {
  startLocalServer();
  try {
    await waitForServer();
  } catch {
    // Allow window to open even if server is already running externally
  }

  const windowIcon = path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'SysNest — Serveur Domestique Windows',
    ...(fs.existsSync(windowIcon) ? { icon: windowIcon } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  await win.loadURL(SERVER_URL);
}

if (process.platform === 'win32') {
  app.setAppUserModelId('com.sysnest.desktop');
}
app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
