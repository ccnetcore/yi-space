import type { DynamicToolCallOutputContentItem } from '../runtime/protocol/v2/DynamicToolCallOutputContentItem';
import type { DynamicToolFunctionSpec } from '../runtime/protocol/v2/DynamicToolFunctionSpec';

export type PluginToolContentItem = DynamicToolCallOutputContentItem;

export interface PluginToolResult<Item extends PluginToolContentItem = PluginToolContentItem> {
  success: boolean;
  contentItems: Item[];
}

export interface PluginTools<Item extends PluginToolContentItem = PluginToolContentItem> {
  namespace?: string;
  open(): Promise<(DynamicToolFunctionSpec & { type: 'function' })[]>;
  call(name: string, args: Record<string, unknown>): Promise<PluginToolResult<Item>>;
  close(): Promise<void>;
}

export function toolResult(value: unknown, success = true) {
  return { success, contentItems: [{ type: 'inputText' as const, text: JSON.stringify(value) }] };
}

export function isPluginToolResult(value: unknown): value is PluginToolResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'success' in value &&
    typeof (value as { success: unknown }).success === 'boolean' &&
    'contentItems' in value &&
    Array.isArray((value as { contentItems: unknown }).contentItems)
  );
}

export function mcpToolResult(content: unknown, success = true): PluginToolResult {
  if (!Array.isArray(content) || !content.length) return toolResult(content ?? {}, success);
  const items: PluginToolContentItem[] = [];
  for (const part of content) {
    if (part && typeof part === 'object') {
      const record = part as Record<string, unknown>;
      if (record.type === 'text' && typeof record.text === 'string') {
        items.push({ type: 'inputText', text: record.text });
        continue;
      }
      if (
        record.type === 'image' &&
        typeof record.data === 'string' &&
        typeof record.mimeType === 'string' &&
        /^image\/[a-z0-9.+-]+$/i.test(record.mimeType)
      ) {
        items.push({ type: 'inputImage', imageUrl: `data:${record.mimeType};base64,${record.data}` });
        continue;
      }
    }
    items.push({ type: 'inputText', text: JSON.stringify(part) });
  }
  return { success, contentItems: items.length ? items : [{ type: 'inputText', text: '{}' }] };
}

const dataImagePattern = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i;

export function toMcpContent(
  item: PluginToolContentItem,
): { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string } {
  if (item.type === 'inputText') return { type: 'text', text: item.text };
  if (item.type === 'inputImage') {
    const match = dataImagePattern.exec(item.imageUrl);
    if (match) return { type: 'image', mimeType: match[1], data: match[2] };
    return { type: 'text', text: item.imageUrl };
  }
  return { type: 'text', text: JSON.stringify(item) };
}