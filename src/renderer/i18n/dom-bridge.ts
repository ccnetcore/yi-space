import { DEFAULT_LOCALE, translateText, type LocaleCode } from '../../shared/i18n';

const UI_ATTRS = ['title', 'placeholder', 'aria-label', 'alt'] as const;

const IGNORED_SELECTOR = [
  '[data-i18n-ignore]',
  'script',
  'style',
  'noscript',
  'code',
  'pre',
  '.xterm',
  '.bubble',
  '.acp-user',
  '.acp-answer > :not(.acp-answer-actions)',
  '.diff-pair',
  '.workspace-preview-code',
  '.workspace-editor',
  '.tool-output pre',
  '.log-viewer pre',
  '.settings-row-path',
  '.file-path',
  '.monaco-editor',
].join(',');

/**
 * React-safe DOM localization bridge for secondary UI modules.
 * - Dormant in the default locale (zh-CN): zero MutationObserver overhead.
 * - Tracks original source strings in WeakMaps so switching locales or back to zh-CN is lossless.
 * - Strictly skips user-generated content, code blocks, terminals, and diffs.
 */
export class UiLocaleBridge {
  private locale: LocaleCode = DEFAULT_LOCALE;
  private observer: MutationObserver | undefined;
  private applying = false;
  private readonly originalTexts = new WeakMap<Text, string>();
  private readonly appliedTexts = new WeakMap<Text, string>();
  private readonly originalAttrs = new WeakMap<Element, Map<string, string>>();
  private readonly appliedAttrs = new WeakMap<Element, Map<string, string>>();

  constructor(private readonly root: HTMLElement) {}

  setLocale(next: LocaleCode): void {
    const prev = this.locale;
    this.locale = next;

    if (next === DEFAULT_LOCALE) {
      this.disconnect();
      if (prev !== DEFAULT_LOCALE) this.restoreSubtree(this.root);
      return;
    }

    this.applySubtree(this.root);
    this.connect();
  }

  dispose(): void {
    this.disconnect();
    if (this.locale !== DEFAULT_LOCALE) {
      this.restoreSubtree(this.root);
      this.locale = DEFAULT_LOCALE;
    }
  }

  private connect(): void {
    if (this.observer) return;
    this.observer = new MutationObserver((records) => {
      if (this.applying || this.locale === DEFAULT_LOCALE) return;
      this.applying = true;
      try {
        for (const record of records) {
          if (record.type === 'characterData' && record.target instanceof Text) {
            this.translateTextNode(record.target);
          } else if (record.type === 'attributes' && record.target instanceof Element && record.attributeName) {
            this.translateAttribute(record.target, record.attributeName);
          } else if (record.type === 'childList') {
            for (const node of record.addedNodes) {
              if (node instanceof Text) this.translateTextNode(node);
              else if (node instanceof Element) this.applySubtree(node);
            }
          }
        }
      } finally {
        this.applying = false;
      }
    });
    this.observer.observe(this.root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...UI_ATTRS],
    });
  }

  private disconnect(): void {
    this.observer?.disconnect();
    this.observer = undefined;
  }

  private isIgnored(node: Node | null): boolean {
    const el = node instanceof Element ? node : node?.parentElement ?? null;
    if (!el) return true;
    return Boolean(el.closest(IGNORED_SELECTOR));
  }

  private translateTextNode(node: Text): void {
    if (this.isIgnored(node)) return;
    const current = node.nodeValue ?? '';
    if (!current.trim()) return;

    const lastApplied = this.appliedTexts.get(node);
    const source = lastApplied === current ? (this.originalTexts.get(node) ?? current) : current;
    if (lastApplied !== current) this.originalTexts.set(node, source);

    const translated = translateText(source, this.locale);
    if (translated !== current) {
      node.nodeValue = translated;
      this.appliedTexts.set(node, translated);
    } else if (translated !== source) {
      this.appliedTexts.set(node, translated);
    }
  }

  private translateAttribute(el: Element, attr: string): void {
    if (this.isIgnored(el)) return;
    const current = el.getAttribute(attr);
    // Ignore empty attributes (e.g. desktop-title-tooltip temporarily mutes title="")
    if (!current || !current.trim()) return;

    let origMap = this.originalAttrs.get(el);
    let appliedMap = this.appliedAttrs.get(el);
    if (!origMap) {
      origMap = new Map();
      this.originalAttrs.set(el, origMap);
    }
    if (!appliedMap) {
      appliedMap = new Map();
      this.appliedAttrs.set(el, appliedMap);
    }

    const lastApplied = appliedMap.get(attr);
    const source = lastApplied === current ? (origMap.get(attr) ?? current) : current;
    if (lastApplied !== current) origMap.set(attr, source);

    const translated = translateText(source, this.locale);
    if (translated !== current) {
      el.setAttribute(attr, translated);
      appliedMap.set(attr, translated);
    } else if (translated !== source) {
      appliedMap.set(attr, translated);
    }
  }

  private applySubtree(root: Element): void {
    if (this.isIgnored(root)) return;
    const wasApplying = this.applying;
    this.applying = true;
    try {
      for (const attr of UI_ATTRS) this.translateAttribute(root, attr);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        if (node instanceof Text) {
          this.translateTextNode(node);
        } else if (node instanceof Element) {
          for (const attr of UI_ATTRS) this.translateAttribute(node, attr);
        }
        node = walker.nextNode();
      }
    } finally {
      this.applying = wasApplying;
    }
  }

  private restoreSubtree(root: Element): void {
    const wasApplying = this.applying;
    this.applying = true;
    try {
      this.restoreElementAttrs(root);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        if (node instanceof Text) {
          const orig = this.originalTexts.get(node);
          const applied = this.appliedTexts.get(node);
          if (orig !== undefined && applied !== undefined && node.nodeValue === applied) {
            node.nodeValue = orig;
          }
          this.appliedTexts.delete(node);
        } else if (node instanceof Element) {
          this.restoreElementAttrs(node);
        }
        node = walker.nextNode();
      }
    } finally {
      this.applying = wasApplying;
    }
  }

  private restoreElementAttrs(el: Element): void {
    const origMap = this.originalAttrs.get(el);
    const appliedMap = this.appliedAttrs.get(el);
    if (!origMap || !appliedMap) return;
    for (const [attr, applied] of appliedMap.entries()) {
      const orig = origMap.get(attr);
      if (orig !== undefined && el.getAttribute(attr) === applied) {
        el.setAttribute(attr, orig);
      }
    }
    appliedMap.clear();
  }
}