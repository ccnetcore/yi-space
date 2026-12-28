import Markdown, { defaultUrlTransform, type Options } from 'react-markdown';
import type { Root, RootContent } from 'hast';
import type { InlineCapability } from '../shared/capabilities';
import type { InlineMention } from '../shared/mentions';
import { messageLinkUrl } from '../shared/message-link';
import { MessageLink } from './message-link';
import { withMessageMath } from './message-math';

type InlineMark =
  | { type: 'mention'; ref: InlineMention }
  | { type: 'capability'; ref: InlineCapability };

function markInlineRefs(mentions: InlineMention[], capabilities: InlineCapability[], source: string) {
  const refs: InlineMark[] = [
    ...mentions.map((ref) => ({ type: 'mention' as const, ref })),
    ...capabilities.map((ref) => ({ type: 'capability' as const, ref })),
  ].sort((left, right) => left.ref.start - right.ref.start);
  function walk(children: RootContent[]) {
    for (let index = children.length - 1; index >= 0; index--) {
      const node = children[index];
      if (node.type === 'element') walk(node.children);
      const start = node.position?.start.offset;
      if (node.type !== 'text' || start === undefined) continue;
      const parts: RootContent[] = [];
      let cursor = 0;
      for (const item of refs) {
        const { ref } = item;
        let offset = ref.start - start;
        if (offset < cursor || ref.start >= (node.position?.end.offset ?? source.length)) continue;
        if (!node.value.startsWith(ref.label, offset)) {
          const prefix = source.slice(start, ref.start).replaceAll('\\$', '$');
          if (prefix.length < cursor || !node.value.startsWith(prefix + ref.label)) continue;
          offset = prefix.length;
        }
        if (offset > cursor) parts.push({ type: 'text', value: node.value.slice(cursor, offset) });
        parts.push({
          type: 'element',
          tagName: 'mark',
          properties:
            item.type === 'mention'
              ? { className: ['chat-inline-mention'], 'data-member-id': ref.id }
              : {
                  className: ['chat-inline-capability', ...(item.ref.kind ? [`is-${item.ref.kind}`] : [])],
                  'data-capability-id': ref.id,
                },
          children: [{ type: 'text', value: ref.label }],
        });
        cursor = offset + ref.label.length;
      }
      if (!cursor) continue;
      if (cursor < node.value.length) parts.push({ type: 'text', value: node.value.slice(cursor) });
      children.splice(index, 1, ...parts);
    }
  }
  return () => (tree: Root) => walk(tree.children);
}

export function MessageMarkdown({
  inlineMentions,
  inlineCapabilities,
  ...options
}: Options & { inlineMentions?: InlineMention[]; inlineCapabilities?: InlineCapability[] }) {
  const literalDollars = inlineCapabilities?.length
    ? new Set(inlineCapabilities.map((ref) => ref.start))
    : undefined;
  const { components, ...props } = withMessageMath(options, literalDollars);
  const hasInline = !!(inlineMentions?.length || inlineCapabilities?.length);
  return (
    <Markdown
      {...props}
      rehypePlugins={
        hasInline
          ? [
              ...(props.rehypePlugins ?? []),
              markInlineRefs(inlineMentions ?? [], inlineCapabilities ?? [], props.children ?? ''),
            ]
          : props.rehypePlugins
      }
      urlTransform={(url, key) => (key === 'href' ? messageLinkUrl(url) : defaultUrlTransform(url))}
      components={{ ...components, a: MessageLink }}
    />
  );
}