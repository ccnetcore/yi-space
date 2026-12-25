const delay = 450;
const edge = 8;
const gap = 6;

type Trigger = { element: HTMLElement; point?: { x: number; y: number } };

function navigationRail(element: HTMLElement) {
  return element.matches('.icon-button, .host-switcher-btn, .yx-usage-trigger')
    ? element.closest('.rail')
    : null;
}

function preserveTitleSemantics(element: HTMLElement, title: string) {
  const label = element.getAttribute('aria-label');
  const labelled = label || element.getAttribute('aria-labelledby');
  const nativeLabels = (element as HTMLInputElement).labels;
  const titleIsName =
    !labelled &&
    !nativeLabels?.length &&
    element.matches('button, input:not([type=hidden]), textarea, select, a[href], summary, img:not([alt])') &&
    !element.textContent?.trim();
  const attribute = titleIsName ? 'aria-label' : 'aria-description';
  if (
    label === title ||
    element.hasAttribute(attribute) ||
    (!titleIsName && element.hasAttribute('aria-describedby'))
  )
    return;
  element.setAttribute(attribute, title);
  return () => {
    if (element.getAttribute(attribute) === title) element.removeAttribute(attribute);
  };
}

export function installDesktopTitleTooltips() {
  const tooltip = document.createElement('div');
  tooltip.className = 'desktop-title-tooltip';
  tooltip.setAttribute('aria-hidden', 'true');
  document.body.append(tooltip);

  let muted: { element: HTMLElement; title: string; restoreSemantics?: () => void } | undefined;
  let hover: Trigger | undefined;
  let focus: Trigger | undefined;
  let blockedHover: HTMLElement | undefined;
  let blockedFocus: HTMLElement | undefined;
  let source: 'hover' | 'focus' = 'hover';
  let active: Trigger | undefined;
  let timer: number | undefined;
  let open = false;

  const titleWrites = new MutationObserver(() => {
    const element = muted?.element;
    releaseTitle(false);
    if (element?.isConnected) muteTitle(element);
    validateTriggers();
    if (open && active?.element === element) render();
  });

  function readTitle(element: HTMLElement) {
    const title = element.getAttribute('title');
    return title === '' && muted?.element === element ? muted.title : title;
  }

  function releaseTitle(restore = true) {
    if (!muted) return;
    const { element, title, restoreSemantics } = muted;
    muted = undefined;
    const changed = titleWrites.takeRecords().length > 0;
    titleWrites.disconnect();
    if (restore && !changed && element.getAttribute('title') === '') element.setAttribute('title', title);
    restoreSemantics?.();
  }

  function muteTitle(element?: HTMLElement) {
    if (muted?.element === element && element?.getAttribute('title') === '') return;
    releaseTitle();
    const title = element?.getAttribute('title');
    if (!element || !title?.trim()) return;
    const restoreSemantics = preserveTitleSemantics(element, title);
    muted = { element, title, restoreSemantics };
    titleWrites.observe(element, { attributes: true, attributeFilter: ['title'] });
    element.setAttribute('title', '');
    titleWrites.takeRecords();
  }

  function position(trigger: Trigger) {
    const anchor = trigger.element.getBoundingClientRect();
    const rail = navigationRail(trigger.element);
    const { clientWidth: width, clientHeight: height } = document.documentElement;
    const { width: boxWidth, height: boxHeight } = tooltip.getBoundingClientRect();
    let left: number;
    let top: number;
    if (rail) {
      left = rail.getBoundingClientRect().right + gap;
      top = anchor.top + (anchor.height - boxHeight) / 2;
    } else {
      const point = trigger.point;
      left = (point?.x ?? anchor.left + anchor.width / 2) - boxWidth / 2;
      const above = point && anchor.height > 72 ? point.y : anchor.top;
      const below = point && anchor.height > 72 ? point.y : anchor.bottom;
      const bottomY = below + gap;
      const topY = above - gap - boxHeight;
      top = bottomY + boxHeight <= height - edge || (topY < edge && height - below >= above) ? bottomY : topY;
    }
    tooltip.style.left = `${Math.max(edge, Math.min(left, width - edge - boxWidth))}px`;
    tooltip.style.top = `${Math.max(edge, Math.min(top, height - edge - boxHeight))}px`;
  }

  function render() {
    if (!active?.element.isConnected || !active.element.getClientRects().length) return;
    const title = readTitle(active.element)?.trim();
    if (!title) return;
    if (tooltip.textContent !== title) tooltip.textContent = title;
    if (!open) tooltip.setAttribute('aria-hidden', 'false');
    open = true;
    position(active);
  }

  function update() {
    const mouse = hover?.element !== blockedHover ? hover : undefined;
    const keyboard = focus?.element !== blockedFocus ? focus : undefined;
    const next = source === 'hover' ? mouse : keyboard;
    if (next === active) return;
    active = next;
    window.clearTimeout(timer);
    if (open) tooltip.setAttribute('aria-hidden', 'true');
    open = false;
    if (next) timer = window.setTimeout(render, delay);
  }

  function inTooltip(x: number, y: number) {
    if (!open || !active) return false;
    const box = tooltip.getBoundingClientRect();
    const left = navigationRail(active.element) ? active.element.getBoundingClientRect().right : box.left;
    return x >= left - gap && x <= box.right + gap && y >= box.top - gap && y <= box.bottom + gap;
  }

  function pointerMoved(event: PointerEvent) {
    if (event.pointerType === 'touch' || event.buttons) return;
    const owner = event.target instanceof Element ? event.target.closest('[title]') : null;
    const element = owner instanceof HTMLElement && readTitle(owner)?.trim() ? owner : undefined;
    if (!element && active === hover && inTooltip(event.clientX, event.clientY)) return;
    muteTitle(element);
    if (element === hover?.element && (!element || source === 'hover')) return;
    hover = element ? { element, point: { x: event.clientX, y: event.clientY } } : undefined;
    source = 'hover';
    if (element !== blockedHover) blockedHover = undefined;
    update();
  }

  function dismiss(restoreNativeTitle = false) {
    blockedHover = hover?.element;
    blockedFocus = focus?.element;
    if (restoreNativeTitle && muted && !navigationRail(muted.element)) releaseTitle();
    update();
  }

  function pointerLeft() {
    releaseTitle();
    hover = undefined;
    blockedHover = undefined;
    update();
  }

  document.addEventListener('pointerover', pointerMoved, true);
  document.addEventListener('pointermove', pointerMoved, true);
  document.addEventListener(
    'pointerout',
    (event) => {
      if (!event.relatedTarget && !inTooltip(event.clientX, event.clientY)) pointerLeft();
    },
    true,
  );
  document.addEventListener('pointercancel', pointerLeft, true);
  document.addEventListener('pointerdown', () => dismiss(true), true);
  document.addEventListener('click', () => dismiss(), true);
  document.addEventListener('contextmenu', () => dismiss(true), true);
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') dismiss();
    },
    true,
  );
  document.addEventListener(
    'focusin',
    (event) => {
      const target = event.target;
      focus =
        target instanceof HTMLElement && target.matches(':focus-visible') && readTitle(target)?.trim()
          ? { element: target }
          : undefined;
      blockedFocus = undefined;
      source = 'focus';
      update();
    },
    true,
  );
  document.addEventListener(
    'focusout',
    () => {
      focus = undefined;
      update();
    },
    true,
  );
  document.addEventListener(
    'scroll',
    (event) => {
      if (
        event.target === document ||
        (active && event.target instanceof Element && event.target.contains(active.element))
      ) {
        dismiss();
      }
    },
    true,
  );
  window.addEventListener('resize', () => dismiss());
  window.addEventListener('blur', () => {
    dismiss(true);
    pointerLeft();
  });

  function validateTriggers() {
    if (hover && (!hover.element.isConnected || !readTitle(hover.element)?.trim())) hover = undefined;
    if (focus && (!focus.element.isConnected || !readTitle(focus.element)?.trim())) focus = undefined;
    update();
  }

  const changes = new MutationObserver((records) => {
    if (muted && !muted.element.isConnected) releaseTitle();
    validateTriggers();
    if (open && active && records.some((record) => record.target === active?.element)) render();
  });
  changes.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['title'],
  });
}
