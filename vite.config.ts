import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import type { BuildInfo } from './src/ui/build-info.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8').trim();
const pkg = JSON.parse(read('package.json'));
const info: BuildInfo = {
  appVersion: pkg.version, commit: null, dirty: false, buildDate: new Date().toISOString().slice(0, 10),
};
try {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = git('rev-parse', '--verify', 'HEAD');
  info.dirty = !!git('status', '--porcelain');
  info.commit = commit;
} catch {
  // Source archives can still be built locally. The release gate requires a clean commit.
}

const notices = 'LICENSES.txt';
function licenses(): Plugin {
  // This table lives in source, outside the dependency graph scanned by Vite.
  const font = read('src/lcd/font-a00.ts').split('*/', 1)[0].replace(/^\s*\* ?/gm, '').trim();
  if (!font.includes('Copyright (c) 2020 Uri Shaked') || !font.includes('IN THE SOFTWARE.')) {
    throw new Error('Missing LCD font attribution');
  }
  const extra = `\n\n## wokwi-elements — HD44780 A00 font\n\n${font.slice(font.indexOf('Taken from'))}\n\n## PP Virtual Board\n\n${read('LICENSE')}\n`;
  return {
    name: 'board-notices',
    configureServer(server) {
      server.middlewares.use('/' + notices, (_req, res) => {
        const packages = Object.keys(pkg.dependencies).map((name) => {
          const dir = 'node_modules/' + name;
          return `## ${name} - ${JSON.parse(read(dir + '/package.json')).version}\n\n${read(dir + '/LICENSE')}`;
        });
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(packages.join('\n\n') + extra);
      });
    },
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const asset = bundle[notices];
        if (asset?.type !== 'asset' || typeof asset.source !== 'string') throw new Error('Missing Vite license report');
        for (const name of Object.keys(pkg.dependencies)) {
          if (!asset.source.includes(read('node_modules/' + name + '/LICENSE'))) throw new Error('Missing license for ' + name);
        }
        asset.source += extra;
        this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(info, null, 2) + '\n' });
      },
    },
  };
}

export default defineConfig({
  base: './',
  define: { __BOARD_BUILD__: JSON.stringify(info) },
  plugins: [licenses()],
  build: { chunkSizeWarningLimit: 800, license: { fileName: notices } },
});
