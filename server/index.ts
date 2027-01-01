// Starts the service and opens the app.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { Accounts } from './accounts.ts';
import { Bridge } from './bridge.ts';
import { Mailbox } from './mailbox.ts';

const HOST = '127.0.0.1';
const port = Number(process.env.PULSE_PORT ?? 8424);
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'client');
const url = `http://${HOST}:${port}`;
const open = () => {
  if (!process.argv.includes('--open') || process.env.PULSE_NO_OPEN) return;
  const [cmd, args]: [string, string[]] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
};
const bridge = new Bridge(), accounts = new Accounts();
const server = createApp({ root, bridge, accounts });
server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error(`Port ${port} is already in use. If Pulse Charts is already running, open ${url}`);
  process.exit(1);
});
server.listen(port, HOST, () => {
  console.log(`Pulse Charts is running at ${url}`);
  // Two services would take each other's requests from MT5, so a test copy on another port leaves them alone.
  if (!process.env.PULSE_NO_MT5) new Mailbox((body, closed) => (body.startsWith('ACCOUNT\t') ? accounts.report(body, closed) : bridge.poll(body, closed)));
  // The Mac app holds the other end of stdin. When the app is gone, so is its service.
  if (process.env.PULSE_APP) return void process.stdin.on('close', () => process.exit()).resume();
  console.log('Leave this window open. Press Ctrl+C to stop.');
  open();
});
