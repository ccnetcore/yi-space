import { build } from 'esbuild';
import { resolve } from 'node:path';

const platform = resolve('src/main/headless-platform.ts');
const result = await build({
  entryPoints: ['src/main/headless.ts', 'src/main/headless-cli.ts', 'src/main/acp-task-bridge.ts'],
  outdir: 'dist/headless',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  metafile: true,
  alias: { electron: platform },
  plugins: [
    {
      name: 'headless-updater',
      setup(builder) {
        builder.onResolve({ filter: /^\.\/updater$/ }, ({ importer }) => {
          if (importer === resolve('src/main/service.ts')) return { path: platform };
        });
      },
    },
  ],
  external: [
    '@agentclientprotocol/codex-acp',
    '@tencent-connect/qqbot-nodejs',
    'node-pty',
    'imapflow',
    'mailparser',
    'nodemailer',
  ],
});
if (Object.keys(result.metafile.inputs).some((path) => /node_modules\/electron(?:-updater)?\//.test(path)))
  throw new Error('Headless bundle includes an Electron dependency');
for (const output of Object.values(result.metafile.outputs)) {
  if (output.imports.some(({ path }) => /^electron(?:-updater)?(\/|$)/.test(path)))
    throw new Error('Headless bundle contains an Electron runtime import');
}
