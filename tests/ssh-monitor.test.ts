import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { afterEach, expect, test, vi } from 'vitest';
import {
  buildMonitorScript,
  formatTimezone,
  SshMonitorManager,
  SshMonitorParser,
} from '../src/main/ssh-monitor';
import type { SshMonitorSnapshot } from '../src/shared/ssh-monitor';
import type { Store } from '../src/main/store';

vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: vi.fn(),
}));

vi.mock('../src/main/ssh', async (original) => ({
  ...(await original<typeof import('../src/main/ssh')>()),
  findServer: () => ({ id: 'srv-1', name: '生产机', host: '10.0.0.2', port: 22, username: 'deploy', identity: 'id_ed25519', avatar: 'server' }),
  sshFileConnection: () => ({ file: 'ssh', args: ['-T', 'fixture'] }),
}));

afterEach(() => vi.resetAllMocks());

test('formatTimezone compacts GMT offsets cleanly', () => {
  expect(formatTimezone('GMT+0800 CST')).toBe('GMT+8 CST');
  expect(formatTimezone('GMT-0500 EST')).toBe('GMT-5 EST');
  expect(formatTimezone('GMT+0530 IST')).toBe('GMT+5:30 IST');
  expect(formatTimezone('GMT+0000 UTC')).toBe('GMT+0 UTC');
  expect(formatTimezone('')).toBe('UTC');
});

test('SshMonitorParser computes CPU core deltas, memory breakdown, network rates and disk IO', () => {
  const parser = new SshMonitorParser();
  parser.pushStatic(`
===OS===
NAME="Ubuntu"
VERSION="24.04.1 LTS (Noble Numbat)"
ID=ubuntu
VERSION_ID="24.04"
===UNAME===
Linux 6.8.0-45-generic x86_64
===HOST===
prod-node-1
`);

  const frame1 = `
===TIME===
GMT+0800 CST
1054920.55 2100000.00
0.42 0.35 0.28 1/312 12345
===CPU===
cpu  1000 100 500 8000 200 50 50 100 0 0
cpu0 600 50 250 4000 100 25 25 50 0 0
cpu1 400 50 250 4000 100 25 25 50 0 0
===MEM===
MemTotal:       16384000 kB
MemFree:         2048000 kB
MemAvailable:   10240000 kB
Buffers:          512000 kB
Cached:          5120000 kB
SReclaimable:     512000 kB
SwapTotal:       2097152 kB
SwapFree:        1572864 kB
===NET===
Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9999999 100 0 0 0 0 0 0 9999999 100 0 0 0 0 0 0
docker0: 500000 10 0 0 0 0 0 0 500000 10 0 0 0 0 0 0
  eth0: 1000000 1000 0 0 0 0 0 0 2000000 1000 0 0 0 0 0 0
===DF===
Filesystem     Type     1B-blocks        Used   Available Capacity Mounted on
tmpfs          tmpfs   1073741824     1048576  1072693248       1% /run
/dev/vda1      ext4   107374182400 42949672960 64424509440      40% /
/dev/vdb1      xfs    214748364800 10737418240 204010946560      5% /data
===DISK===
 253       1 vda1 100 0 2000 0 50 0 1000 0 0 0 0
 253      17 vdb1 200 0 4000 0 80 0 2000 0 0 0 0
`;

  const snap1 = parser.parseFrame('term-1', frame1, 10_000);
  expect(snap1.status).toBe('connected');
  expect(snap1.system).toEqual({
    osName: 'Ubuntu',
    osVersion: '24.04.1 LTS',
    osId: 'ubuntu',
    kernel: '6.8.0-45-generic',
    arch: 'x86_64',
    hostname: 'prod-node-1',
    timezone: 'GMT+8 CST',
    uptimeSeconds: 1054920,
  });
  expect(snap1.memory).toEqual({
    total: 16384000 * 1024,
    free: 2048000 * 1024,
    cached: (512000 + 5120000 + 512000) * 1024,
    used: (16384000 - 2048000 - 512000 - 5120000 - 512000) * 1024,
    available: 10240000 * 1024,
    swapTotal: 2097152 * 1024,
    swapUsed: (2097152 - 1572864) * 1024,
  });
  expect(snap1.network).toEqual({
    rxRate: 0,
    txRate: 0,
    rxTotal: 1000000,
    txTotal: 2000000,
    interfaces: ['eth0'],
  });
  expect(snap1.disks?.map((d) => d.mount)).toEqual(['/', '/data']);

  const frame2 = `
===TIME===
GMT+0800 CST
1054922.55 2100000.00
0.50 0.36 0.29 2/312 12346
===CPU===
cpu  1060 110 520 8100 200 55 55 100 0 0
cpu0 640 50 260 4050 100 25 25 50 0 0
cpu1 420 60 260 4050 100 30 30 50 0 0
===MEM===
MemTotal:       16384000 kB
MemFree:         2048000 kB
MemAvailable:   10240000 kB
Buffers:          512000 kB
Cached:          5120000 kB
SReclaimable:     512000 kB
===NET===
    lo: 9999999 100 0 0 0 0 0 0 9999999 100 0 0 0 0 0 0
docker0: 600000 10 0 0 0 0 0 0 600000 10 0 0 0 0 0 0
  eth0: 1020000 1020 0 0 0 0 0 0 2010000 1010 0 0 0 0 0 0
===DF===
Filesystem     Type     1B-blocks        Used   Available Capacity Mounted on
/dev/vda1      ext4   107374182400 42949672960 64424509440      40% /
===DISK===
 253       1 vda1 110 0 2400 0 60 0 1200 0 0 0 0
`;

  const snap2 = parser.parseFrame('term-1', frame2, 12_000);
  // dt = 200 (user +70, sys +30, idle +100) => total 50%, user 35%, sys 15%
  expect(snap2.cpu?.total).toBe(50);
  expect(snap2.cpu?.user).toBe(35);
  expect(snap2.cpu?.system).toBe(15);
  expect(snap2.cpu?.loadAvg).toEqual([0.5, 0.36, 0.29]);
  expect(snap2.cpu?.cores).toHaveLength(2);
  expect(snap2.cpu?.cores[0]).toMatchObject({ id: 0, total: 50, user: 40, system: 10 });
  expect(snap2.cpu?.cores[1]).toMatchObject({ id: 1, total: 50, user: 30, system: 20 });
  // 2s elapsed: rx +20000 => 10000 B/s, tx +10000 => 5000 B/s
  expect(snap2.network?.rxRate).toBe(10000);
  expect(snap2.network?.txRate).toBe(5000);
  // vda1: read +400 sectors * 512 / 2s = 102400 B/s, write +200 sectors * 512 / 2s = 51200 B/s
  expect(snap2.disks?.[0]).toMatchObject({
    device: '/dev/vda1',
    mount: '/',
    fsType: 'ext4',
    usePercent: 40,
    readRate: 102400,
    writeRate: 51200,
  });
});

test('SshMonitorParser falls back to df -Pk 1024-blocks when df -PT -B1 is unavailable', () => {
  const parser = new SshMonitorParser();
  const snap = parser.parseFrame(
    'term-2',
    `
===TIME===
GMT+0000 UTC
120.0 120.0
===DF===
Filesystem 1024-blocks Used Available Capacity Mounted on
/dev/sda1 1000000 250000 750000 25% /
`,
    5000,
  );
  expect(snap.disks?.[0]).toMatchObject({
    device: '/dev/sda1',
    mount: '/',
    fsType: 'disk',
    total: 1000000 * 1024,
    used: 250000 * 1024,
    usePercent: 25,
  });
});

test('SshMonitorManager streams frames over a single SSH process and cleans up on stop/offline', () => {
  const terminalId = randomUUID();
  const store = {
    state: { terminals: [{ id: terminalId, target: { kind: 'ssh', serverId: 'srv-1' } }] },
  } as unknown as Store;

  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    kill: vi.fn(),
  });
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>);

  const manager = new SshMonitorManager(store);
  const snapshots: SshMonitorSnapshot[] = [];
  manager.on('snapshot', (snap: SshMonitorSnapshot) => snapshots.push(snap));

  const initial = manager.start(terminalId, 2);
  expect(initial.status).toBe('connecting');
  // Idempotent start reuses existing stream
  expect(manager.start(terminalId, 2)).toBe(initial);
  expect(spawn).toHaveBeenCalledTimes(1);
  expect(buildMonitorScript(2)).toContain('---YISPACE_FRAME_START---');

  child.stdout.write(
    [
      '---YISPACE_STATIC_START---',
      '===OS===',
      'NAME="Debian GNU/Linux"',
      'VERSION_ID="12"',
      'ID=debian',
      '---YISPACE_STATIC_END---',
      '---YISPACE_FRAME_START---',
      '===TIME===',
      'GMT+0800 CST',
      '3600.0 3600.0',
      '===MEM===',
      'MemTotal: 4096000 kB',
      'MemFree: 1024000 kB',
      '---YISPACE_FRAME_END---',
    ].join('\n'),
  );

  expect(snapshots).toHaveLength(1);
  expect(snapshots[0].status).toBe('connected');
  expect(snapshots[0].system?.osName).toBe('Debian GNU/Linux');
  expect(snapshots[0].system?.osVersion).toBe('12');

  manager.markOffline(terminalId);
  expect(child.kill).toHaveBeenCalledTimes(1);
  expect(snapshots.at(-1)?.status).toBe('offline');
  expect(manager.has(terminalId)).toBe(false);
});