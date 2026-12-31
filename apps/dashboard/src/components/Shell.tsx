import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { api, ApiError, type Me } from '../lib/api';
import { MeContext } from '../lib/me';
import { applyTheme, savedTheme } from '../lib/theme';
import { Mark } from './Mark';

const NAV = [
  { name: 'Traffic', path: '/app' },
  { name: 'Requests', path: '/app/requests' },
  { name: 'Keys', path: '/app/keys' },
];

export function Shell({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [theme, setTheme] = useState(savedTheme);
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => applyTheme(theme), [theme]);
  useEffect(() => {
    api.me().then(setMe).catch((e: unknown) => {
      // Signed out: go and sign in. Anything else, the page itself reports.
      if (e instanceof ApiError && e.status === 401) navigate('/login', { replace: true });
    });
  }, [navigate]);

  const signOut = async (): Promise<void> => {
    try { await api.logout(); } catch { /* the session is already gone */ }
    navigate(me?.demo === true ? '/' : '/login');
  };

  const quiet = 'h-11 text-[15px] text-ink-soft hover:text-ink underline-offset-4 hover:underline';

  return (
    <div className="min-h-dvh max-w-[1360px] mx-auto px-5 sm:px-8">
      <header className="flex flex-wrap items-center gap-x-8 pt-4 sm:pt-6">
        <Link to="/app" className="flex items-center gap-2.5 h-11" aria-label="Conduit, traffic">
          <Mark /><span className="sign text-[24px] pt-1">Conduit</span>
        </Link>
        {/* One run of pipe; the page you are on is the section that is filled. */}
        <nav aria-label="Main" className="order-last sm:order-none w-full sm:w-auto mt-3 sm:mt-0 flex rounded-full bg-surface p-1">
          {NAV.map((item) => (
            <NavLink
              key={item.path} to={item.path} end
              className={({ isActive }) => `flex-1 sm:flex-none text-center px-5 h-10 leading-[42px] rounded-full font-bold text-[16px] transition-colors ${
                isActive ? 'bg-cache text-on-pipe' : 'text-ink-soft hover:text-ink'}`}
            >
              {item.name}
            </NavLink>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-5">
          {me !== null && <span className="hidden lg:block text-[15px] font-semibold max-w-52 truncate">{me.org.name}</span>}
          <button type="button" className={quiet} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? 'Light' : 'Dark'}<span className="hidden sm:inline"> theme</span>
          </button>
          <button type="button" className={quiet} onClick={() => void signOut()}>{me?.demo === true ? 'Leave demo' : 'Sign out'}</button>
        </div>
      </header>
      {me?.demo === true && (
        <aside aria-label="About this demo" className="mt-5 rounded-xl bg-surface px-5 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
          <p className="max-w-[72ch]">
            <b>This is a demo, and it’s view-only.</b>{' '}
            <span className="text-ink-soft">The shop, its models and their prices are invented. The requests really went through Conduit.</span>
          </p>
          <Link to="/signup" className="font-bold underline underline-offset-4 decoration-2 whitespace-nowrap">Create your own account</Link>
        </aside>
      )}
      <main className="pt-10 sm:pt-14 pb-24"><MeContext value={me}>{children}</MeContext></main>
    </div>
  );
}
