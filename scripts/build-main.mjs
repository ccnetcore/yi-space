import { build } from 'esbuild';
await build({
  entryPoints: ['src/main/index.ts', 'src/main/preload.ts', 'src/main/document-worker.ts', 'src/main/acp-task-bridge.ts'],
  outdir: 'dist/main',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  external: ['electron', 'electron-updater', '@agentclientprotocol/codex-acp', '@tencent-connect/qqbot-nodejs', 'pdf-parse', 'pdf-parse/*', 'pdfjs-dist/*', 'node-pty', 'imapflow', 'mailparser', 'nodemailer'],
  sourcemap: true,
});
