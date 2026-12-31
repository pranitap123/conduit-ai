import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/overpass/index.css';
import '@fontsource-variable/overpass-mono/index.css';
import App from './App';
import { applyTheme, savedTheme } from './lib/theme';
import './index.css';

applyTheme(savedTheme()); // before the first paint, so the page never flashes

createRoot(document.getElementById('root')!).render(
  <StrictMode><App /></StrictMode>,
);
