const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const http = require('http');
const releaseVersion = require('./package.json').version;

const PORT = process.env.HUB_PORT || '3000';
const SERVER_URL = `http://127.0.0.1:${PORT}`;
let serverProcess = null;
let serverExitInfo = null;
let serverLogPath = '';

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

async function createWindow() {
  if (!(await probeServerReady())) {
    startLocalServer();
  }

  const windowIcon = path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0b1120',
    title: 'SysNest — Serveur Domestique Windows',
    ...(fs.existsSync(windowIcon) ? { icon: windowIcon } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.platform === 'win32' && fs.existsSync(windowIcon)) {
    win.setIcon(windowIcon);
  }
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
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

if (process.platform === 'win32') {
  app.setAppUserModelId('com.sysnest.desktop');
}
app.whenReady().then(createWindow);

app.on('before-quit', () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
});

app.on('window-all-closed', () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
