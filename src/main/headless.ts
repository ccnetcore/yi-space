import { randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { CLIENT_VERSION } from '../shared/client-identity';
import { YSRP_PATH } from '../shared/remote-host';
import { createHeadlessWeb, startHeadlessAdmin, writePrivateJson } from './headless-admin';
import { codexVendorPath, loadHeadlessConfig } from './headless-config';
import { loadCredentialKey } from './headless-platform';
import { createServiceHostAdapter } from './remote/service-host-adapter';
import type { DeviceRecord, RemoteHostServer } from './remote/host-server';

const authorization = z.strictObject({
  hostId: z.uuid(),
  devices: z.array(
    z.looseObject({
      id: z.string().min(1).max(100),
      name: z.string().min(1).max(100),
      platform: z.enum(['yispace-desktop', 'web', 'android', 'ios', 'cli']),
      appVersion: z.string().max(50),
      tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
      createdAt: z.number(),
      lastSeenAt: z.number().optional(),
      online: z.boolean(),
    }),
  ),
});

async function main() {
  if (process.argv.length === 3 && ['-v', '--version'].includes(process.argv[2])) {
    console.log(CLIENT_VERSION);
    return;
  }
  const { config, path, check, pair } = loadHeadlessConfig(process.argv.slice(2));
  const { dataDir, hostName, listen } = config;
  if (check) {
    console.log(JSON.stringify({ valid: true, path, dataDir, hostName, listen }));
    return;
  }
  process.umask(0o077);
  const executable =
    config.codexExecutable ?? codexVendorPath(resolve(__dirname, '../..'), process.platform, process.arch);
  accessSync(executable, constants.X_OK);
  if (!statSync(executable).isFile()) throw new Error(`Expected a Codex executable: ${executable}`);
  loadCredentialKey(config.credentialKeyFile);
  const { Service } = await import('./service');
  const { RemoteHostServer } = await import('./remote/host-server');
  const configDir = join(dataDir, 'config');
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const service = new Service(dataDir, executable);
  let web: ReturnType<typeof createHeadlessWeb> | undefined;
  let stopAdmin: (() => void) | undefined;
  const pairingFile = join(configDir, 'headless-pairing.json');
  const removePairing = () => {
    try {
      rmSync(pairingFile, { force: true });
    } catch {
      service.logs.write('error', 'host.pairingFileNotRemoved');
    }
  };
  let server: RemoteHostServer | undefined;
  let expiry: NodeJS.Timeout | undefined;
  const cancelPairing = () => {
    server?.cancelPairing();
    clearTimeout(expiry);
    expiry = undefined;
    removePairing();
  };
  const issuePairing = () => {
    if (!server)
      throw new Error('WS 未开启，请执行 sudo yispace ws enable 或手动配置 listen.enabled 并重启服务');
    cancelPairing();
    const pairing = server.generatePairingCode();
    try {
      writePrivateJson(pairingFile, pairing);
    } catch (error) {
      server.cancelPairing();
      throw error;
    }
    expiry = setTimeout(cancelPairing, Math.max(0, pairing.expiresAt - Date.now()));
    return pairing;
  };
  const onPairingRequest = () => {
    try {
      issuePairing();
    } catch {
      removePairing();
      service.logs.write('error', 'host.pairingFileNotCreated');
    }
  };
  const keepAlive = listen.enabled ? undefined : setInterval(() => {}, 86400000);
  try {
    if (listen.enabled) {
      const deviceFile = join(configDir, 'headless-devices.json');
      const stored = existsSync(deviceFile)
        ? authorization.parse(JSON.parse(readFileSync(deviceFile, 'utf8')))
        : { hostId: randomUUID(), devices: [] };
      let devices: DeviceRecord[] = stored.devices;
      server = new RemoteHostServer({
        application: createServiceHostAdapter(service),
        controlSessions: false,
        hostId: stored.hostId,
        hostName: () => hostName,
        appVersion: CLIENT_VERSION,
        devices: () => devices,
        saveDevices(next) {
          try {
            writePrivateJson(deviceFile, { hostId: stored.hostId, devices: next });
          } catch (error) {
            if (next !== devices) throw error;
            service.logs.write('error', 'host.lastSeenNotSaved');
          }
          if (expiry && !server?.pairingExpiresAt) cancelPairing();
          devices = next;
        },
      });
      await server.start(listen.port, listen.host, listen.allowedIps);
      writePrivateJson(deviceFile, stored);
      removePairing();
      if (pair) issuePairing();
    }
    if (process.platform === 'linux') process.on('SIGUSR2', onPairingRequest);
    web = createHeadlessWeb(service, hostName, configDir);
    web.start();
    const socketPath = process.env.YISPACE_ADMIN_SOCKET;
    if (socketPath)
      stopAdmin = await startHeadlessAdmin(socketPath, { service, server, web, issuePairing, cancelPairing });
    const stopped = new Promise<void>((done) => {
      process.once('SIGTERM', done);
      process.once('SIGINT', done);
      if (process.connected) process.once('disconnect', done);
    });
    console.log(
      JSON.stringify({
        event: 'headless.ready',
        appVersion: CLIENT_VERSION,
        dataDir,
        hostName,
        listen: server ? { host: listen.host, port: server.listeningPort, path: YSRP_PATH } : false,
        pairingFile: pair ? pairingFile : undefined,
      }),
    );
    await stopped;
  } finally {
    process.off('SIGUSR2', onPairingRequest);
    if (process.connected) process.disconnect();
    clearInterval(keepAlive);
    stopAdmin?.();
    web?.stop();
    if (expiry) cancelPairing();
    await server?.stop();
    service.connections.stop();
    service.plugins.cancel();
    await service.plugins.dispose();
    await service.scheduler.stopAll();
    service.scheduler.dispose();
    await service.terminals.dispose();
    service.codexImport.dispose();
    service.performance.dispose();
    service.authorization.cancel();
    await service.yxUsageReporter.close();
    service.logs.write('info', 'app.stopped');
    service.store.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
