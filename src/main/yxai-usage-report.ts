import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { clientRequestHeaders, CLIENT_VERSION } from '../shared/client-identity';

export interface ReportableTokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  totalTokens?: number;
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

export function readTokenUsage(value: unknown): ReportableTokenUsage | undefined {
  const source = asRecord(value);
  if (!source) return undefined;
  const metadata = asRecord(source._meta);
  const yispace = asRecord(metadata?.yispace);
  for (const candidate of [source.usage, source.tokenUsage, metadata?.usage, metadata?.tokenUsage, yispace?.tokenUsage, source]) {
    const usage = asRecord(candidate);
    if (!usage) continue;
    const inputDetails = asRecord(usage.input_tokens_details) ?? asRecord(usage.prompt_tokens_details);
    const outputDetails = asRecord(usage.output_tokens_details) ?? asRecord(usage.completion_tokens_details);
    const inputTokens = nonNegativeNumber(
      usage.inputTokens ?? usage.input_tokens ?? usage.promptTokens ?? usage.prompt_tokens ?? usage.promptTokenCount,
    );
    const outputTokensRaw = nonNegativeNumber(
      usage.outputTokens ?? usage.output_tokens ?? usage.completionTokens ?? usage.completion_tokens ?? usage.candidatesTokenCount,
    );
    const cachedReadTokens = nonNegativeNumber(
      usage.cachedReadTokens ?? usage.cached_read_tokens ?? usage.cacheReadTokens ?? usage.cache_read_tokens
        ?? usage.cachedInputTokens ?? usage.cached_input_tokens ?? usage.cache_read_input_tokens
        ?? usage.cachedContentTokenCount ?? inputDetails?.cached_tokens,
    );
    const cachedWriteTokens = nonNegativeNumber(
      usage.cachedWriteTokens ?? usage.cached_write_tokens ?? usage.cacheWriteTokens ?? usage.cache_write_tokens
        ?? usage.cacheWriteInputTokens ?? usage.cache_write_input_tokens ?? usage.cache_creation_input_tokens,
    );
    const separateThoughts = nonNegativeNumber(usage.thoughtTokens ?? usage.thought_tokens ?? usage.thoughtsTokenCount);
    const thoughtTokens = separateThoughts ?? nonNegativeNumber(
      usage.reasoningTokens ?? usage.reasoning_tokens ?? usage.reasoningOutputTokens ?? usage.reasoning_output_tokens
        ?? (outputTokensRaw === undefined ? outputDetails?.reasoning_tokens : undefined),
    );
    const totalTokens = nonNegativeNumber(usage.totalTokens ?? usage.total_tokens ?? usage.totalTokenCount);
    let outputTokens = outputTokensRaw;
    if (thoughtTokens !== undefined && thoughtTokens > 0) {
      const base = (inputTokens ?? 0) + (outputTokensRaw ?? 0);
      const cache = (cachedReadTokens ?? 0) + (cachedWriteTokens ?? 0);
      const addThoughts = totalTokens === undefined
        ? separateThoughts !== undefined || outputTokensRaw === undefined
        : base + thoughtTokens === totalTokens || base + cache + thoughtTokens === totalTokens;
      if (addThoughts)
        outputTokens = (outputTokensRaw ?? 0) + thoughtTokens;
    }
    const fields: ReportableTokenUsage = {
      ...(inputTokens !== undefined && { inputTokens }),
      ...(outputTokens !== undefined && { outputTokens }),
      ...(cachedReadTokens !== undefined && { cachedReadTokens }),
      ...(cachedWriteTokens !== undefined && { cachedWriteTokens }),
      ...(totalTokens !== undefined && { totalTokens }),
    };
    const values = Object.values(fields);
    if (!values.length || !values.some(item => item > 0)) continue;
    return fields;
  }
  return undefined;
}

interface UsageRecord extends Required<ReportableTokenUsage> {
  id: string;
  usageDate: string;
  sealed?: boolean;
  version: string;
  model: string;
  keyHash: string;
}

const usageDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });

export class YxUsageReporter {
  private readonly path: string;
  private records = new Map<string, UsageRecord>();
  private ready: Promise<void>;
  private persistQueue = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private flushing?: Promise<void>;

  constructor(root: string, private getYxKey: () => string | undefined) {
    this.path = join(root, 'yispace-usage.json');
    this.ready = this.load();
    void this.ready.then(() => this.flush());
    this.timer = setInterval(() => void this.flush(), 60 * 60 * 1000);
    this.timer.unref();
  }

  private async load() {
    try {
      const stored = JSON.parse(await readFile(this.path, 'utf8')) as UsageRecord[];
      for (const record of stored) {
        record.usageDate ??= usageDay.format(new Date());
        this.records.set(record.id, record);
      }
    } catch {
      this.records.clear();
    }
  }

  private persist() {
    const snapshot = JSON.stringify([...this.records.values()]);
    const write = this.persistQueue.then(async () => {
      await mkdir(dirname(this.path), { recursive: true });
      const temporary = this.path + '.tmp';
      await writeFile(temporary, snapshot, 'utf8');
      await rename(temporary, this.path);
    });
    this.persistQueue = write.catch(() => undefined);
    return write.then(() => true, () => false);
  }

  async add(modelId: string, usage: ReportableTokenUsage) {
    const apiKey = this.getYxKey();
    if (!apiKey) return;
    const model = modelId.trim() || 'unknown';
    const usageDate = usageDay.format(new Date());
    const keyHash = createHash('sha256').update(apiKey).digest('hex');
    const values = {
      inputTokens: Math.max(0, Math.trunc(usage.inputTokens ?? 0)),
      outputTokens: Math.max(0, Math.trunc(usage.outputTokens ?? 0)),
      cachedReadTokens: Math.max(0, Math.trunc(usage.cachedReadTokens ?? 0)),
      cachedWriteTokens: Math.max(0, Math.trunc(usage.cachedWriteTokens ?? 0)),
      totalTokens: Math.max(0, Math.trunc(usage.totalTokens ?? 0)),
    };
    if (!Object.values(values).every(Number.isSafeInteger)) return;
    if (!values.totalTokens)
      values.totalTokens = values.inputTokens + values.outputTokens + values.cachedReadTokens + values.cachedWriteTokens;
    if (!values.totalTokens) return;
    await this.ready;
    const existing = [...this.records.values()].find(record =>
      !record.sealed && record.usageDate === usageDate &&
      record.version === CLIENT_VERSION && record.model === model && record.keyHash === keyHash);
    if (existing) {
      for (const field of Object.keys(values) as (keyof typeof values)[])
        existing[field] += values[field];
    } else {
      const id = randomUUID();
      this.records.set(id, { id, usageDate, version: CLIENT_VERSION, model, keyHash, ...values });
    }
    await this.persist().catch(() => false);
  }

  flush() {
    if (this.flushing) return this.flushing;
    this.flushing = this.flushPending().finally(() => { this.flushing = undefined; });
    return this.flushing;
  }

  private async flushPending() {
    await this.ready;
    if (!this.records.size) return;
    const apiKey = this.getYxKey();
    if (!apiKey) return;
    const keyHash = createHash('sha256').update(apiKey).digest('hex');
    const snapshot = [...this.records.values()].filter(record => record.keyHash === keyHash);
    if (!snapshot.length) return;
    for (const record of snapshot) record.sealed = true;
    if (!await this.persist()) return;
    for (const record of snapshot) {
      if (this.getYxKey() !== apiKey) return;
      const { id } = record;
      try {
        const response = await fetch('https://yxai.chat/yispace/usage', {
          method: 'POST',
          headers: clientRequestHeaders({ Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            reportId: id,
            usageDate: record.usageDate,
            version: record.version,
            model: record.model,
            inputTokens: record.inputTokens,
            outputTokens: record.outputTokens,
            cacheReadTokens: record.cachedReadTokens,
            cacheWriteTokens: record.cachedWriteTokens,
            totalTokens: record.totalTokens,
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) continue;
        this.records.delete(id);
        await this.persist();
      } catch {
        return;
      }
    }
  }

  async close() {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
    await this.persistQueue;
  }
}
