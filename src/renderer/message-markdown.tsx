import Markdown, { defaultUrlTransform, type Options } from 'react-markdown';
import type { Root, RootContent } from 'hast';
import type { InlineMention } from '../shared/mentions';
import { messageLinkUrl } from '../shared/message-link';
import { MessageLink } from './message-link';
import { withMessageMath } from './message-math';

function markMentions(refs: InlineMention[], source: string) {
  function walk(children: RootContent[]) {
    for (let index = children.length - 1; index >= 0; index--) {
      const node = children[index];
      if (node.type === 'element') walk(node.children);
      const start = node.position?.start.offset;
      if (node.type !== 'text' || start === undefined) continue;
      const parts: RootContent[] = [];
      let cursor = 0;
      for (const ref of refs) {
        let offset = ref.start - start;
        if (offset < cursor || ref.start >= (node.position?.end.offset ?? source.length)) continue;
        if (!node.value.startsWith(ref.label, offset)) {
          const prefix = source.slice(start, ref.start).replaceAll('\\$', '$');
          if (prefix.length < cursor || !node.value.startsWith(prefix + ref.label)) continue;
          offset = prefix.length;
        }
        if (offset > cursor) parts.push({ type: 'text', value: node.value.slice(cursor, offset) });
        parts.push({
          type: 'element', tagName: 'mark', properties: { className: ['chat-inline-mention'], 'data-member-id': ref.id },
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

export function MessageMarkdown({ inlineMentions, ...options }: Options & { inlineMentions?: InlineMention[] }) {
  const { components, ...props } = withMessageMath(options);
  return (
    <Markdown
      {...props}
      rehypePlugins={
        inlineMentions?.length
          ? [...(props.rehypePlugins ?? []), markMentions(inlineMentions, props.children ?? '')]
          : props.rehypePlugins
      }
      urlTransform={(url, key) => (key === 'href' ? messageLinkUrl(url) : defaultUrlTransform(url))}
      components={{ ...components, a: MessageLink }}
    />
  );
}
