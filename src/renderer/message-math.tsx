import type { Element } from 'hast';
import katex from 'katex';
import type { InlineMath, Math as BlockMath } from 'mdast-util-math';
import { useMemo, type ReactNode } from 'react';
import type { Options } from 'react-markdown';
import remarkMath from 'remark-math';
import type {} from 'remark-parse';
import type { Processor } from 'unified';
import 'katex/dist/katex.min.css';
import './message-math.css';

function startsInlineMath(source: string) {
  const value = /^\$([^$`\r\n]+)\$(?![\d$])/.exec(source)?.[1];
  if (!value?.trim() || /^\s/.test(value) !== /\s$/.test(value)) return false;
  if (value.endsWith('\\') || /^\d.*(?:\]\(|\shttps?:\/\/)/i.test(value)) return false;
  return !/^\d[\d,.]*(?:\s*[，。；、\p{Script=Han}]|\s+(?:and|or|to|usd)\b)/iu.test(value);
}

function literalDollars(this: Processor, source: string, skipOffsets?: ReadonlySet<number>) {
  const extensions = (this.data().micromarkExtensions ??= []);
  extensions.push({
    text: {
      ['$'.charCodeAt(0)]: {
        tokenize(effects, ok, nok) {
          const start = this.now().offset;
          return (code) => {
            if (!skipOffsets?.has(start) && (source[start + 1] === '$' || startsInlineMath(source.slice(start)))) {
              return nok(code);
            }
            effects.enter('data');
            effects.consume(code);
            effects.exit('data');
            return ok;
          };
        },
      },
    },
  });
}

function renderFormula(formula: string, display: boolean) {
  if (!formula) return;
  try {
    return katex.renderToString(formula, {
      displayMode: display,
      trust: false,
      throwOnError: true,
      strict: 'ignore',
      maxSize: 20,
      maxExpand: 500,
    });
  } catch {
    return undefined;
  }
}

function MessageMath({
  children,
  'data-source': source = '',
}: {
  children?: ReactNode;
  'data-source'?: string;
}) {
  const formula = String(children ?? '').trim();
  const display = source.startsWith('$$');
  const html = useMemo(() => renderFormula(formula, display), [formula, display]);
  return html ? (
    <span className="message-math" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <span className="message-math-source">{source}</span>
  );
}

export function withMessageMath(options: Options, literalDollarOffsets?: ReadonlySet<number>): Options {
  const source = options.children ?? '';
  if (!source.includes('$')) return options;

  function mathElement(_state: unknown, node: InlineMath | BlockMath): Element {
    const raw = source.slice(node.position?.start.offset, node.position?.end.offset).trimEnd();
    const closed = node.type === 'inlineMath' || (raw.length > 4 && raw.endsWith('$$'));
    const mixedFence = node.type === 'math' && (node.meta || node.value.endsWith('$$'));
    const formula = mixedFence ? raw.slice(2, -2) : node.value;
    return {
      type: 'element',
      tagName: 'var',
      properties: { 'data-source': raw },
      children: closed ? [{ type: 'text', value: formula }] : [],
    };
  }

  return {
    ...options,
    remarkPlugins: [...(options.remarkPlugins ?? []), remarkMath, [literalDollars, source, literalDollarOffsets]],
    remarkRehypeOptions: {
      ...options.remarkRehypeOptions,
      handlers: { ...options.remarkRehypeOptions?.handlers, math: mathElement, inlineMath: mathElement },
    },
    components: { ...options.components, var: MessageMath },
  };
}