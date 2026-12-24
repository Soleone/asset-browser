import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';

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

// The form in which WSL knows a path of Windows.
export const linuxPath = path => win32 ? path.replace(/^([a-z]):[\\/]/i, (_, drive) => `/mnt/${drive.toLowerCase()}/`).replaceAll('\\', '/') : path;

// Windows runs no script by its shebang, so a JavaScript worker runs under this Node there.
export const workerCommand = (worker, args) => win32 && /\.m?js$/.test(worker) ? [process.execPath, [worker, ...args]] : [worker, args];

// npm installs a command on Windows as a .cmd file, which Node only starts through a shell, where a question's quotes and
// line breaks don't survive. It just runs a script with Node, so this names that script. The same as in @soleone/agent-host.
export function agentCommand(command, path = process.env.PATH, windows = win32) {
  if (!windows || /[\\/]/.test(command)) return [command];
  for (const folder of path.split(delimiter)) {
    if (existsSync(join(folder, `${command}.exe`))) return [join(folder, `${command}.exe`)];
    const shim = join(folder, `${command}.cmd`);
    const script = existsSync(shim) && readFileSync(shim, 'utf8').match(/"%(?:~dp0|dp0%)\\([^"]+\.[cm]?js)"/)?.[1];
    if (script) return [process.execPath, resolve(dirname(shim), script.replaceAll('\\', '/'))];
  }
  return [command];
}
