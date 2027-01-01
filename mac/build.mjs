// Makes "build/Pulse Charts.app" from the built service: npm run app
import { execFileSync } from 'node:child_process';
import { chmodSync, constants, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const check = process.argv.includes('--check');
const stop = (why) => { console.error(why); process.exit(1); };
if (process.platform !== 'darwin') stop('The app can only be made on a Mac. Use "npm start" here.');
try { execFileSync('xcode-select', ['-p'], { stdio: 'ignore' }); } catch { stop('This needs Apple’s command line tools. Run "xcode-select --install" and try again.'); }

const { version } = JSON.parse(readFileSync(here('package.json'), 'utf8'));
const app = here(check ? 'build/Pulse Charts Check.app' : 'build/Pulse Charts.app'), contents = join(app, 'Contents'), resources = join(contents, 'Resources');
const id = check ? 'local.pulse-charts.check' : 'local.pulse-charts';
rmSync(app, { recursive: true, force: true });
mkdirSync(join(contents, 'MacOS'), { recursive: true });
mkdirSync(join(resources, 'service'), { recursive: true });

const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
execFileSync('xcrun', ['swiftc', '-O', '-swift-version', '5', '-target', `${arch}-apple-macos13.0`, ...(check ? ['-D', 'CHECK'] : []),
  here('mac/main.swift'), here('mac/Check.swift'), '-o', join(contents, 'MacOS', 'Pulse Charts')], { stdio: 'inherit' });

for (const part of ['dist', 'mt5', 'licenses']) cpSync(here(part), join(resources, 'service', part), { recursive: true });
copyFileSync(here('mac/icon.icns'), join(resources, 'icon.icns'));
// The app brings the Node it was made with, because an app opened from the Dock does not see the one from the Terminal.
const node = join(resources, 'node');
copyFileSync(process.execPath, node, constants.COPYFILE_FICLONE);
chmodSync(node, 0o755);
try { execFileSync(node, ['-e', '0'], { stdio: 'ignore' }); } catch {
  // Some builds of Node need the files around them. Then the app starts that one where it is.
  rmSync(node);
  writeFileSync(node, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`, { mode: 0o755 });
}

const plist = {
  CFBundleName: 'Pulse Charts', CFBundleDisplayName: 'Pulse Charts', CFBundleIdentifier: id, CFBundleExecutable: 'Pulse Charts', CFBundlePackageType: 'APPL',
  CFBundleShortVersionString: version, CFBundleVersion: version, CFBundleIconFile: 'icon', CFBundleInfoDictionaryVersion: '6.0', CFBundleDevelopmentRegion: 'en',
  LSMinimumSystemVersion: '13.0', LSApplicationCategoryType: 'public.app-category.finance', NSPrincipalClass: 'NSApplication', NSHighResolutionCapable: true,
  NSMicrophoneUsageDescription: 'To speak to Quant instead of typing.', NSSpeechRecognitionUsageDescription: 'To turn what you say to Quant into text.',
};
const value = (v) => (v === true ? '<true/>' : `<string>${v}</string>`);
writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${Object.entries(plist).map(([k, v]) => `<key>${k}</key>${value(v)}`).join('\n')}
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
`);
execFileSync('codesign', ['--force', '--sign', '-', app], { stdio: 'inherit' });
if (!existsSync(join(resources, 'service/dist/server/index.js'))) stop('The service is missing. Run "npm run build" first.');
console.log(`\nDone: ${app}\nDrag it into your Applications folder, then open it from there.`);
