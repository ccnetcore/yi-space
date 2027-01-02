import { render } from 'mermaid';
import { useEffect, useState, type ReactNode } from 'react';
import { ConversationImage } from './ui';

export default function MermaidDiagram({ text, children }: { text: string; children: ReactNode }) {
  const [image, setImage] = useState<{ text: string; src: string }>();
  useEffect(() => {
    let revision = 0;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      const current = ++revision;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'default';
        try {
          const { svg, width, height } = await render('diagram', text, {
            config: { theme, securityLevel: 'stricter', limits: { maxNodes: 500, maxEdges: 1000 } },
          });
          if (current !== revision) return;
          const sized = svg.replace(/^(<svg [^>]*?)width="100%"/, `$1width="${width}" height="${height}"`);
          setImage({ text, src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized)}` });
        } catch {
          if (current === revision) setImage(undefined);
        }
      }, 150);
    }
    const observer = new MutationObserver(schedule);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    schedule();
    return () => {
      revision++;
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [text]);

  if (image?.text !== text) return children;
  return (
    <div className="mermaid-diagram">
      <ConversationImage src={image.src} name="Mermaid" onError={() => setImage(undefined)} />
    </div>
  );
}
