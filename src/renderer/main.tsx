import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installDesktopTitleTooltips } from './desktop-title-tooltip';
import './style.css';
import './task-detail.css';
import './experience.css';
import './desktop-title-tooltip.css';

if (window.yispace) installDesktopTitleTooltips();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
