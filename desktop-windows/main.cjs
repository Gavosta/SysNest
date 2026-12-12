const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const http = require('http');

const PORT = process.env.HUB_PORT || '3000';
const SERVER_URL = `http://127.0.0.1:${PORT}`;
let serverProcess = null;

function waitForServer(retries = 30) {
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
  const rootDir = app.isPackaged
    ? path.join(process.resourcesPath, 'app-server')
    : path.resolve(__dirname, '..');

  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  serverProcess = spawn(npxCmd, ['tsx', 'server.ts'], {
    cwd: rootDir,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HUB_PORT: PORT,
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

  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'SysNest — Serveur Domestique Windows',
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
