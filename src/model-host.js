import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { linuxPath } from './windows.js';

const windows = process.platform === 'win32';

// Where the models of a folder run. On Windows that is Windows itself, unless the folder is one of WSL's own (/home/...),
// where every path has to be its /mnt form. Commands are [program, arguments, environment], for spawn.
export function modelHost(folder) {
  const inWsl = windows && folder?.startsWith('/');
  const wsl = (...command) => ['wsl.exe', ['-e', ...command]];
  const path = inWsl ? linuxPath : file => file;
  return {
    path,
    python(script, args, env) {
      if (windows && !inWsl) return [join(folder, 'python', 'python.exe'), [script, ...args], { ...process.env, ...env, PYTHONUTF8: '1' }];
      const command = ['env', ...Object.entries(env).map(([name, value]) => `${name}=${path(value)}`), 'python3', path(script), ...args];
      return inWsl ? wsl(...command) : [command[0], command.slice(1)];
    },
    blender(args) {
      if (windows && !inWsl) return [join(folder, 'blender', 'blender.exe'), args];
      return inWsl ? wsl(`${folder}/blender`, ...args) : [`${folder}/blender`, args];
    },
    read: file => inWsl ? execFileSync('wsl.exe', ['-e', 'cat', `${folder}/${file}`], { maxBuffer: 16 * 1024 * 1024, windowsHide: true }) : readFileSync(join(folder, file)),
    /** The models that are there and not half installed. */
    installed() {
      if (!inWsl) return readdirSync(folder).filter(name => !existsSync(join(folder, name, '.installing')));
      const names = execFileSync('wsl.exe', ['-e', 'sh', '-c', 'cd "$1" && ls -d * */.installing 2>/dev/null; true', 'sh', folder], { encoding: 'utf8', windowsHide: true }).split('\n');
      return names.filter(name => !names.includes(`${name}/.installing`));
    },
  };
}
