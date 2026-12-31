export type Theme = 'dark' | 'light';

export function savedTheme(): Theme {
  return localStorage.getItem('conduit-theme') === 'light' ? 'light' : 'dark';
}

export function applyTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('conduit-theme', theme);
}
