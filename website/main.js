(() => {
  'use strict';
  const root = document.documentElement;
  const themeButton = document.getElementById('theme-toggle');
  const features = {
    delegation: {
      image: 'delegation.png',
      lightImage: 'delegation-light.png',
      alt: '微光笔记 ACP 桌面端展示 @ 多 Agent 任务委派、Worktree 隔离会话、任务回报卡片与右侧任务总控台',
      description: '在 ACP 桌面端输入 @ 委派已有会话、随手新建执行者或直接派给联系人与群聊，多路并行开发并自动回传结构化任务回报。',
    },
    worktree: {
      image: 'worktree.png',
      lightImage: 'worktree-light.png',
      alt: '引导式四模式会话创建弹窗，支持一键开启 Git Worktree 并自动规划 yispace/* 分支与独立目录',
      description: '引导式创建终端、ACP、远程 ACP api 与恢复会话；一键勾选 Worktree 自动规划隔离目录与 yispace/* 分支。',
    },
    hosts: {
      image: 'hosts.png',
      lightImage: 'hosts-light.png',
      alt: '设置中的 YiSpace 主机页面，展示本机信息、五种连接方式分组与 YiSpace Web 专属地址及二维码',
      description: '开启 YiSpace Web 在手机、平板或电脑浏览器访问聊天、任务与终端/ACP；也可配对同局域网 YiSpace 主机，顶部随时切换空间。',
    },
    plugins: {
      image: 'plugins.png',
      lightImage: 'plugins-light.png',
      alt: '插件中心 MCP 页面展示内置 GitHub MCP 与多引擎原生 MCP、Skills 管理入口',
      description: '统一管理 GitHub MCP、QQ 邮箱/腾讯会议/腾讯文档扩展，以及三引擎全局与项目级 Skills / MCP，输入框敲 $ 随选即用。',
    },
    code: {
      image: 'terminal.png',
      lightImage: 'terminal-light.png',
      alt: '微光笔记项目下的开发会话，当前 ACP 桌面端展示快速记录改动与 GitHub Issue 同步结果',
      description: '同一项目下自由切换终端与 ACP 桌面端，支持三档权限与沙盒、排队立即发送、会话归档恢复、清屏与导出 Markdown。',
    },
    multiscreen: {
      image: 'multiscreen.png',
      lightImage: 'multiscreen-light.png',
      alt: '微光笔记三分屏：左上是 Codex 终端的草稿保存改动，左下是 Claude Code 终端的回归测试，右侧是 ACP 桌面端的交付小结',
      description: '拖动标签自由横竖分屏：左上改代码，左下跑测试，右侧在 ACP 桌面端审查并整理交付小结。',
    },
    chat: {
      image: 'chat-dark.png',
      lightImage: 'chat-light.png',
      alt: '微光笔记群聊中，产品经理、设计师和工程师讨论 v1.2 功能并展示 $ 能力挂载',
      description: '在群里 @ 产品经理和设计师定方案、敲 $ 按需挂载 GitHub 或办公扩展、勾选「发布任务」跟进分工并支持导入 Codex 会话。',
    },
    claw: {
      image: 'git.png',
      lightImage: 'git-light.png',
      alt: 'QuickNote.tsx 的左右差异对比，右侧显示分支、文件更改和提交历史',
      description: '左右并排核对高可读性代码差异，按项目分组管理分支与 Worktree，在同一工作区完成暂存、提交、合并与同步。',
    },
    work: {
      image: 'schedules.png',
      lightImage: 'schedules-light.png',
      alt: '微光笔记每周发布小结的执行联系人、执行频率、项目目录与历史执行记录',
      description: '指定执行伙伴按定点或间隔自动运行，支持编辑任务、绑定项目目录与独立/共享会话历史回溯。',
    },
    bot: {
      image: 'connections.png',
      lightImage: 'connections-light.png',
      alt: '消息连接页面展示已授权的 QQ 机器人、飞书私聊与微信，以及双向收发记录',
      description: '绑定微信、飞书或 QQ 机器人（/bind 授权），与聊天或已开启的 ACP 桌面端双向同步文字指令与执行结果。',
    },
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
    carouselButton.textContent = carouselPaused ? '播放轮播' : '暂停轮播';
    carouselButton.setAttribute('aria-label', carouselPaused ? '开始自动轮播' : '暂停自动轮播');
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
    featureImage.alt = item.alt;
    document.getElementById('feature-description').textContent = item.description;
    document.getElementById('feature-panel').setAttribute('aria-labelledby', `tab-${activeFeature}`);
    tabs.forEach((tab) => {
      const selected = tab.dataset.feature === activeFeature;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
  };
  const setTheme = (theme) => {
    root.dataset.theme = theme === 'light' ? 'light' : 'dark';
    themeButton.setAttribute('aria-label', `切换到${root.dataset.theme === 'dark' ? '浅' : '深'}色主题`);
    document.querySelector('meta[name="theme-color"]').content =
      root.dataset.theme === 'dark' ? '#0a0a0a' : '#fafafa';
    renderFeature();
    renderThemeAssets();
  };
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

  const menuButton = document.getElementById('menu-toggle');
  const menu = document.getElementById('nav-links');
  const closeMenu = () => {
    menu.classList.remove('is-open');
    menuButton.setAttribute('aria-expanded', 'false');
    menuButton.setAttribute('aria-label', '打开导航菜单');
  };
  menuButton.addEventListener('click', () => {
    const open = menu.classList.toggle('is-open');
    menuButton.setAttribute('aria-expanded', String(open));
    menuButton.setAttribute('aria-label', open ? '关闭导航菜单' : '打开导航菜单');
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