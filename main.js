const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    backgroundColor: '#0a0a14',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// Window controls
ipcMain.on('window-minimize', () => mainWindow?.minimize());
ipcMain.on('window-maximize', () => {
  if (mainWindow?.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow?.maximize();
  }
});
ipcMain.on('window-close', () => mainWindow?.close());

// Open file dialog
ipcMain.handle('open-file-dialog', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Audio Files', extensions: ['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a'] }
    ]
  });
  if (result.canceled) return null;

  const files = [];
  for (const filePath of result.filePaths) {
    const buffer = fs.readFileSync(filePath);
    const name = path.basename(filePath);
    const ext = path.extname(filePath).toLowerCase().replace('.', '');
    files.push({
      name,
      ext,
      path: filePath,
      buffer: buffer.toString('base64')
    });
  }
  return files;
});

// Save file dialog
ipcMain.handle('save-file-dialog', async (event, { defaultName, format }) => {
  const filters = format === 'wav'
    ? [{ name: 'WAV Audio', extensions: ['wav'] }]
    : [{ name: 'MP3 Audio', extensions: ['mp3'] }];

  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: defaultName,
    filters
  });
  if (result.canceled) return null;
  return result.filePath;
});

// Write file
ipcMain.handle('write-file', async (event, { filePath, buffer }) => {
  try {
    const data = Buffer.from(buffer);
    fs.writeFileSync(filePath, data);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Read file
ipcMain.handle('read-file', async (event, filePath) => {
  try {
    const buffer = fs.readFileSync(filePath);
    return buffer.toString('base64');
  } catch (err) {
    return null;
  }
});

// Save batch files dialog (folder selection)
ipcMain.handle('save-batch-dialog', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});
