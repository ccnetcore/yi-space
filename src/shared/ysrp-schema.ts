import { z } from 'zod';
import { YSRP_VERSION } from './remote-host';

const id = z.string().min(1).max(100);
const method = z.string().min(1).max(80);
const methods = z.array(method).min(1).max(100).refine((items) => new Set(items).size === items.length);
const capabilities = z.array(z.string().max(80)).max(100);
const subscriptions = z.array(z.string().max(80)).max(20);
const controlRequest = z.object({
  v: z.literal(YSRP_VERSION),
  type: z.literal('control.request'),
  id,
  target: z.enum(['peer', 'self']),
  methods,
  ttlMs: z.number().int().positive().max(5 * 60_000),
}).strict();
const controlDecisionAccepted = z.object({
  v: z.literal(YSRP_VERSION),
  type: z.literal('control.decision'),
  id,
  accepted: z.literal(true),
  sessionId: z.string().min(1).max(100),
  methods,
  ttlMs: z.number().int().positive().max(8 * 60 * 60_000),
}).strict();
const controlDecisionDenied = z.object({
  v: z.literal(YSRP_VERSION),
  type: z.literal('control.decision'),
  id,
  accepted: z.literal(false),
  error: z.object({ code: z.string().min(1).max(80), message: z.string().max(500) }).strict(),
}).strict();
const controlRevoke = z.object({
  v: z.literal(YSRP_VERSION),
  type: z.literal('control.revoke'),
  sessionId: z.string().min(1).max(100),
  reason: z.string().max(200).optional(),
}).strict();

export const ysrpClientFrameSchema = z.union([
  z.object({
    v: z.literal(YSRP_VERSION),
    type: z.literal('hello'),
    auth: z.discriminatedUnion('mode', [
      z.object({ mode: z.literal('pair'), pairingCode: z.string().min(1).max(32) }).strict(),
      z.object({ mode: z.literal('token'), deviceToken: z.string().min(20).max(200) }).strict(),
    ]),
    client: z.object({
      deviceId: z.string().min(1).max(100),
      deviceName: z.string().trim().min(1).max(100),
      platform: z.enum(['yispace-desktop', 'web', 'android', 'ios', 'cli']),
      appVersion: z.string().max(50),
    }).strict(),
    capabilities,
    subscriptions,
  }).strict(),
  z.object({
    v: z.literal(YSRP_VERSION),
    type: z.literal('req'),
    id,
    method,
    params: z.unknown().optional(),
    sessionId: z.string().min(1).max(100).optional(),
  }).strict(),
  z.object({ v: z.literal(YSRP_VERSION), type: z.literal('res'), id, ok: z.literal(true), result: z.unknown().optional() }).strict(),
  z.object({
    v: z.literal(YSRP_VERSION),
    type: z.literal('res'),
    id,
    ok: z.literal(false),
    error: z.object({ code: z.string().min(1).max(80), message: z.string().max(500), retryable: z.boolean() }).strict(),
  }).strict(),
  z.object({ v: z.literal(YSRP_VERSION), type: z.literal('ping'), ts: z.number().finite() }).strict(),
  controlRequest,
  controlDecisionAccepted,
  controlDecisionDenied,
  controlRevoke,
]);

export const ysrpServerFrameSchema = z.union([
  z.object({
    v: z.literal(YSRP_VERSION),
    type: z.literal('welcome'),
    ok: z.literal(true),
    host: z.object({
      hostId: z.string().min(1).max(100),
      hostName: z.string().min(1).max(100),
      hostAvatar: z.string().max(250_000).optional(),
      appVersion: z.string().max(50),
      platform: z.string().max(50),
    }).strict(),
    deviceToken: z.string().min(20).max(200).optional(),
    capabilities,
  }).strict(),
  z.object({
    v: z.literal(YSRP_VERSION),
    type: z.literal('req'),
    id,
    method,
    params: z.unknown().optional(),
    sessionId: z.string().min(1).max(100).optional(),
  }).strict(),
  z.object({
    v: z.literal(YSRP_VERSION),
    type: z.literal('welcome'),
    ok: z.literal(false),
    error: z.object({ code: z.string().min(1).max(80), message: z.string().max(500) }).strict(),
  }).strict(),
  z.object({ v: z.literal(YSRP_VERSION), type: z.literal('res'), id, ok: z.literal(true), result: z.unknown().optional() }).strict(),
  z.object({
    v: z.literal(YSRP_VERSION),
    type: z.literal('res'),
    id,
    ok: z.literal(false),
    error: z.object({ code: z.string().min(1).max(80), message: z.string().max(500), retryable: z.boolean() }).strict(),
  }).strict(),
  z.object({ v: z.literal(YSRP_VERSION), type: z.literal('event'), seq: z.number().int().positive(), event: z.string().min(1).max(100), data: z.unknown() }).strict(),
  z.object({ v: z.literal(YSRP_VERSION), type: z.literal('pong'), ts: z.number().finite() }).strict(),
  z.object({ v: z.literal(YSRP_VERSION), type: z.literal('error'), code: z.string().min(1).max(80), message: z.string().max(500) }).strict(),
  controlRequest,
  controlDecisionAccepted,
  controlDecisionDenied,
  controlRevoke,
]);
