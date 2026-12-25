const { existsSync } = require('node:fs');
const { execFileSync } = require('node:child_process');

// The desktop build bundles the adapter from devDependencies. Production-only installs omit it.
if (existsSync('node_modules/@agentclientprotocol/codex-acp')) {
  execFileSync(process.execPath, [require.resolve('patch-package'), '--error-on-fail'], { stdio: 'inherit' });
}
