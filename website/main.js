(() => {
  'use strict';
  const root = document.documentElement;
  const i18n = window.YiSpaceI18n;
  const t = (key) => (i18n ? i18n.t(key) : key);

  const themeButton = document.getElementById('theme-toggle');
  const features = {
    delegation: { image: 'delegation.png', lightImage: 'delegation-light.png' },
    worktree: { image: 'worktree.png', lightImage: 'worktree-light.png' },
    hosts: { image: 'hosts.png', lightImage: 'hosts-light.png' },
    plugins: { image: 'plugins.png', lightImage: 'plugins-light.png' },
    code: { image: 'terminal.png', lightImage: 'terminal-light.png' },
    multiscreen: { image: 'multiscreen.png', lightImage: 'multiscreen-light.png' },
    chat: { image: 'chat-dark.png', lightImage: 'chat-light.png' },
    claw: { image: 'git.png', lightImage: 'git-light.png' },
    work: { image: 'schedules.png', lightImage: 'schedules-light.png' },
    bot: { image: 'connections.png', lightImage: 'connections-light.png' },
  };
  let activeFeature = 'delegation';
  const featureImage = document.getElementById('feature-image');
  const tabs = Array.from(document.querySelectorAll('[data-feature]'));
  const showcase = document.querySelector('.preview-window');
  const carouselButton = document.getElementById('carousel-toggle');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let carouselPaused = reducedMotion.matches;
  let carouselHovered = window.matchMedia('(hover: hover)').matches && showcase.matches(':hover');
  const carouselInterval = 4500;
  let carouselFrame;
  let carouselElapsed = 0;
  let carouselLastTick = 0;

  const paintProgress = () => {
    showcase.style.setProperty(
      '--carousel-progress',
      String(Math.min(1, carouselElapsed / carouselInterval)),
    );
  };
  const advanceRotation = (now) => {
    carouselElapsed += now - carouselLastTick;
    carouselLastTick = now;
    if (carouselElapsed >= carouselInterval) {
      const currentIndex = tabs.findIndex((tab) => tab.dataset.feature === activeFeature);
      activeFeature = tabs[(currentIndex + 1) % tabs.length].dataset.feature;
      carouselElapsed = 0;
      renderFeature();
    }
    paintProgress();
    carouselFrame = window.requestAnimationFrame(advanceRotation);
  };
  const scheduleRotation = () => {
    window.cancelAnimationFrame(carouselFrame);
    carouselButton.textContent = carouselPaused ? t('showcase.play') : t('showcase.pause');
    carouselButton.setAttribute(
      'aria-label',
      carouselPaused ? t('a11y.playCarousel') : t('a11y.pauseCarousel'),
    );
    const reading = showcase.querySelector(':focus-visible');
    const rotating = !carouselPaused && !carouselHovered && !reading && !document.hidden;
    document.getElementById('feature-description').setAttribute('aria-live', rotating ? 'off' : 'polite');
    paintProgress();
    if (!rotating) return;
    carouselLastTick = performance.now();
    carouselFrame = window.requestAnimationFrame(advanceRotation);
  };
  const renderThemeAssets = () => {
    const isLight = root.dataset.theme === 'light';
    document.querySelectorAll('[data-theme-img]').forEach((img) => {
      const src = isLight ? img.dataset.lightSrc : img.dataset.darkSrc;
      if (src) img.src = src;
    });
    document.querySelectorAll('[data-theme-link]').forEach((link) => {
      const href = isLight ? link.dataset.lightSrc : link.dataset.darkSrc;
      if (href) link.href = href;
    });
  };
  const renderFeature = () => {
    const item = features[activeFeature];
    featureImage.src = `./assets/${root.dataset.theme === 'light' && item.lightImage ? item.lightImage : item.image}`;
    document.getElementById('feature-original').href = featureImage.src;
    featureImage.alt = t(`feature.${activeFeature}.alt`);
    document.getElementById('feature-description').textContent = t(`feature.${activeFeature}.desc`);
    document.getElementById('feature-panel').setAttribute('aria-labelledby', `tab-${activeFeature}`);
    tabs.forEach((tab) => {
      const selected = tab.dataset.feature === activeFeature;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
  };
  const syncThemeLabel = () => {
    themeButton.setAttribute(
      'aria-label',
      root.dataset.theme === 'dark' ? t('a11y.themeToLight') : t('a11y.themeToDark'),
    );
  };
  const setTheme = (theme) => {
    root.dataset.theme = theme === 'light' ? 'light' : 'dark';
    syncThemeLabel();
    document.querySelector('meta[name="theme-color"]').content =
      root.dataset.theme === 'dark' ? '#0a0a0a' : '#fafafa';
    renderFeature();
    renderThemeAssets();
  };

  // Language switcher menu
  const langSwitcher = document.getElementById('lang-switcher');
  const langButton = document.getElementById('lang-toggle');
  const langMenu = document.getElementById('lang-menu');
  const langCurrent = document.getElementById('lang-current');

  const closeLangMenu = () => {
    if (!langSwitcher || !langMenu || !langButton) return;
    langSwitcher.classList.remove('is-open');
    langMenu.hidden = true;
    langButton.setAttribute('aria-expanded', 'false');
  };

  const renderLangMenu = () => {
    if (!i18n || !langMenu || !langCurrent) return;
    const active = i18n.getLocale();
    const activeMeta = i18n.SUPPORTED_LOCALES.find((item) => item.code === active) || i18n.SUPPORTED_LOCALES[0];
    langCurrent.textContent = activeMeta.nativeName;
    langMenu.innerHTML = '';
    i18n.SUPPORTED_LOCALES.forEach((item) => {
      const selected = item.code === active;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `lang-option${selected ? ' is-selected' : ''}`;
      btn.setAttribute('role', 'menuitemradio');
      btn.setAttribute('aria-checked', String(selected));
      btn.dataset.locale = item.code;
      const labelSpan = document.createElement('span');
      labelSpan.textContent = item.nativeName;
      btn.appendChild(labelSpan);
      if (selected) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'icon lang-check');
        svg.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', '#i-check');
        svg.appendChild(use);
        btn.appendChild(svg);
      }
      btn.addEventListener('click', () => {
        i18n.setLocale(item.code, true);
        closeLangMenu();
      });
      langMenu.appendChild(btn);
    });
  };

  if (langButton && langMenu && langSwitcher) {
    langButton.addEventListener('click', (event) => {
      event.stopPropagation();
      const willOpen = langMenu.hidden;
      if (willOpen) {
        langSwitcher.classList.add('is-open');
        langMenu.hidden = false;
        langButton.setAttribute('aria-expanded', 'true');
      } else {
        closeLangMenu();
      }
    });
    document.addEventListener('click', (event) => {
      if (!langSwitcher.contains(event.target)) closeLangMenu();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !langMenu.hidden) {
        closeLangMenu();
        langButton.focus();
      }
    });
  }

  const menuButton = document.getElementById('menu-toggle');
  const menu = document.getElementById('nav-links');
  const syncMenuLabel = () => {
    const open = menu.classList.contains('is-open');
    menuButton.setAttribute('aria-label', open ? t('a11y.menuClose') : t('a11y.menuOpen'));
  };
  const closeMenu = () => {
    menu.classList.remove('is-open');
    menuButton.setAttribute('aria-expanded', 'false');
    syncMenuLabel();
  };

  if (i18n) {
    i18n.apply();
    renderLangMenu();
    i18n.subscribe(() => {
      renderLangMenu();
      syncThemeLabel();
      syncMenuLabel();
      renderFeature();
      scheduleRotation();
    });
  }

  setTheme(root.dataset.theme);
  themeButton.addEventListener('click', () => {
    const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    setTheme(theme);
    try {
      localStorage.setItem('yispace-website-theme', theme);
    } catch {
      /* Keep this visit's selection. */
    }
  });
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => {
      activeFeature = tab.dataset.feature;
      carouselElapsed = 0;
      renderFeature();
      scheduleRotation();
    });
    tab.addEventListener('keydown', (event) => {
      const next =
        event.key === 'ArrowRight'
          ? (index + 1) % tabs.length
          : event.key === 'ArrowLeft'
            ? (index + tabs.length - 1) % tabs.length
            : event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? tabs.length - 1
                : -1;
      if (next < 0) return;
      event.preventDefault();
      tabs[next].click();
      tabs[next].focus();
    });
  });
  carouselButton.addEventListener('click', () => {
    carouselPaused = !carouselPaused;
    scheduleRotation();
  });
  showcase.addEventListener('pointerenter', (event) => {
    if (event.pointerType !== 'mouse') return;
    carouselHovered = true;
    scheduleRotation();
  });
  showcase.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'mouse') return;
    carouselHovered = false;
    scheduleRotation();
  });
  showcase.addEventListener('focusin', scheduleRotation);
  showcase.addEventListener('focusout', () => window.setTimeout(scheduleRotation, 0));
  document.addEventListener('visibilitychange', scheduleRotation);
  reducedMotion.addEventListener('change', (event) => {
    carouselPaused = event.matches;
    scheduleRotation();
  });
  scheduleRotation();

  menuButton.addEventListener('click', () => {
    const open = menu.classList.toggle('is-open');
    menuButton.setAttribute('aria-expanded', String(open));
    syncMenuLabel();
  });
  menu.addEventListener('click', (event) => {
    if (event.target.closest('a')) closeMenu();
  });
  document.addEventListener('click', (event) => {
    if (!menu.contains(event.target) && !menuButton.contains(event.target)) closeMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menu.classList.contains('is-open')) {
      closeMenu();
      menuButton.focus();
    }
  });
  window.matchMedia('(min-width: 721px)').addEventListener('change', (event) => {
    if (event.matches) closeMenu();
  });
  document.getElementById('year').textContent = String(new Date().getFullYear());

  const sources = {
    default: 'https://cnb.cool/yxai_chat/yi-space/-/releases',
    github: 'https://github.com/ccnetcore/yi-space/releases',
  };
  const selectSource = (source) => {
    const page = sources[source] ?? sources.default;
    document.querySelectorAll('[data-source]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.source === source));
    });
    document.querySelectorAll('[data-download-link]').forEach((link) => {
      link.href = page + '/latest';
    });
    document.getElementById('all-releases-link').href = page;
  };
  document.querySelectorAll('[data-source]').forEach((button) => {
    button.addEventListener('click', () => selectSource(button.dataset.source));
  });
  selectSource('default');
})();