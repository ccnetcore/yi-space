import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import remarkGfm from 'remark-gfm';
import { expect, it } from 'vitest';
import { CopyableCode } from '../src/renderer/copy-button';
import { MessageMarkdown } from '../src/renderer/message-markdown';
import type { InlineCapability } from '../src/shared/capabilities';
import type { InlineMention } from '../src/shared/mentions';

function render(children: string, inlineMentions?: InlineMention[], inlineCapabilities?: InlineCapability[]) {
  return renderToStaticMarkup(
    createElement(MessageMarkdown, {
      children,
      inlineMentions,
      inlineCapabilities,
      remarkPlugins: [remarkGfm],
      components: { pre: CopyableCode },
    }),
  );
}

it('renders inline TeX without losing Markdown-sensitive characters or surrounding prose', () => {
  const html = render(String.raw`已知 $a_i*b_j*c_k$，求 **$\sqrt{x^2+y^2}$**。`);
  expect(html.match(/class="katex"/g)).toHaveLength(2);
  expect(html).toContain('a_i*b_j*c_k</annotation>');
  expect(html).toContain('<msqrt>');
  expect(html).toContain('<strong>');
  expect(html).not.toContain('katex-display');
});

it.each([
  '$$x^2$$',
  '前文 $$x^2$$ 后文',
  '$$\nx^2\n$$',
  '$$\nx^2$$',
  '> $$\n> x^2\n> $$',
  '前文\r\n$$\r\nx^2\r\n$$\r\n后文',
])('uses display math for paired double dollars in %s', (source) => {
  const html = render(source);
  expect(html).toContain('class="katex-display"');
  expect(html).toContain('x^2</annotation>');
  expect(html).not.toContain('copyable-code');
});

it('leaves code, including math-labelled fences, to the original code renderer', () => {
  const html = render('`$x$`\n\n```math\n$$y$$\n```\n\n$z$');
  expect(html).toContain('<code>$x$</code>');
  expect(html).toContain('copyable-code');
  expect(html).toContain('$$y$$');
  expect(html.match(/class="katex"/g)).toHaveLength(1);
});

it.each(['$5 and $10', '价格 $1,234.50～$2,000', '单价 $10', '价格 $5，另有 $10.99', '$5-$20'])(
  'does not pair currency with other prices or the next formula: %s',
  (price) => {
    const html = render(`${price}，计算 $2+2=4$`);
    expect(html).toContain(price);
    expect(html.match(/class="katex"/g)).toHaveLength(1);
    expect(html).toContain('2+2=4</annotation>');
  },
);

it('preserves dollar escapes, GFM, mention offsets and link routing', () => {
  const text = String.raw`\$5 和 \$10，\$literal\$ ~~旧~~ $x$ @小明 [文件](C:/results/$day$.md) [网站](https://example.com)`;
  const html = render(text, [{ id: 'agent', label: '@小明', start: text.indexOf('@小明') }]);
  expect(html).toContain('$5 和 $10，$literal$ <del>旧</del>');
  expect(html).toContain('data-member-id="agent">@小明</mark>');
  expect(html).toContain('C:/results/$day$.md');
  expect(html.match(/class="markdown-link"/g)).toHaveLength(2);
  expect(html.match(/class="katex"/g)).toHaveLength(1);
});

it('does not let prices consume adjacent Chinese prose, links or the next inline expression', () => {
  const html = render('付$10或$20，计算$x$。$5 [文档](C:/dir/$name$.md) 和 $ y $');
  expect(html).toContain('付$10或$20，计算');
  expect(html).toContain('C:/dir/$name$.md');
  expect(html).toContain('x</annotation>');
  expect(html).toContain('y</annotation>');
});

it('retains a mention directly after a Markdown-escaped dollar', () => {
  const text = String.raw`支付 \$10 @小明 计算 $x$`;
  const html = render(text, [{ id: 'agent', label: '@小明', start: text.indexOf('@小明') }]);
  expect(html).toContain('支付 $10 <mark');
  expect(html).toContain('data-member-id="agent">@小明</mark>');
});

it('waits for both closing dollars during streaming and recovers on the next render', () => {
  for (const partial of ['$', '$x^2', '$$', '$$x^2', '$$\nx^2', '$$\nx^2\n$']) {
    const html = render(partial);
    expect(html).not.toContain('katex');
    expect(html).toContain(partial);
  }
  expect(render('$$\nx^2\n$$')).toContain('katex-display');
});

it('keeps malformed math readable as escaped text and continues with valid math', () => {
  const html = render(String.raw`$\frac{<img src=x>}$，$y^2$`);
  expect(html).toContain('$\\frac{&lt;img src=x&gt;}$');
  expect(html).not.toContain('<img');
  expect(html).toContain('y^2</annotation>');
});

it('does not allow TeX to load resources, inject markup or make links', () => {
  const html = render(
    String.raw`$\includegraphics{https://example.com/i}$ $\href{https://example.com}{x}$ $\htmlId{injected}{x}$`,
  );
  expect(html).not.toMatch(/<img\b|<a\b|id="injected"/);
});

it('bounds recursive expansion and isolates macros between formulas', () => {
  const html = render(String.raw`$\def\loop{\loop}\loop$ $\gdef\custom{z}\custom$ $\custom$ $2xy$`);
  expect(html).toContain(String.raw`$\def\loop{\loop}\loop$`);
  expect(html).toContain(String.raw`$\custom$`);
  expect(html).toContain('2xy</annotation>');
  expect(html.match(/class="katex"/g)).toHaveLength(2);
});

it('renders multiple inline $capabilities without triggering inline math while preserving real formulas and @mentions', () => {
  const text = '用 $skill-a 和 $GitLab MCP 请 @小明 计算 $x^2$';
  const html = render(
    text,
    [{ id: 'agent', label: '@小明', start: text.indexOf('@小明') }],
    [
      { id: 'c1', label: '$skill-a', start: text.indexOf('$skill-a'), kind: 'skill' },
      { id: 'c2', label: '$GitLab MCP', start: text.indexOf('$GitLab MCP'), kind: 'mcp' },
    ],
  );
  expect(html).toContain('class="chat-inline-capability is-skill" data-capability-id="c1">$skill-a</mark>');
  expect(html).toContain('class="chat-inline-capability is-mcp" data-capability-id="c2">$GitLab MCP</mark>');
  expect(html).toContain('class="chat-inline-mention" data-member-id="agent">@小明</mark>');
  expect(html.match(/class="katex"/g)).toHaveLength(1);
  expect(html).toContain('x^2</annotation>');
});
