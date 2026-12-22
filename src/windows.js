import { resolve } from 'node:path';

const win32 = process.platform === 'win32';

// The catalog on a Windows drive serves both a WSL and a Windows run, so a path one side stored reads on the other:
// /mnt/d/x on WSL is D:\x on Windows.
export function nativePath(path) {
  if (win32) {
    const wsl = /^\/mnt\/([a-z])(\/.*)?$/i.exec(path);
    return wsl ? resolve(`${wsl[1].toUpperCase()}:${wsl[2] ?? '/'}`) : path;
  }
  const drive = /^([a-z]):[\\/]?(.*)$/i.exec(path);
  return drive ? resolve('/mnt', drive[1].toLowerCase(), drive[2].replaceAll('\\', '/')) : path;
}

// The mesh models only run in WSL, so on Windows every path the pipeline sees is its /mnt form.
export const linuxPath = path => win32 ? path.replace(/^([a-z]):[\\/]/i, (_, drive) => `/mnt/${drive.toLowerCase()}/`).replaceAll('\\', '/') : path;

// Windows runs no script by its shebang, so a JavaScript worker runs under this Node there.
export const workerCommand = (worker, args) => win32 && /\.m?js$/.test(worker) ? [process.execPath, [worker, ...args]] : [worker, args];
