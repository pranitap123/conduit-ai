import { useId, type ReactNode } from 'react';
import { STATUS_LABEL, STATUS_TONE } from '../lib/format';

const BUTTON = 'inline-flex items-center justify-center gap-2 h-11 px-5 rounded-md text-[15px] font-bold leading-none pt-0.5 whitespace-nowrap transition-[background-color,transform] duration-150 active:translate-y-px disabled:opacity-50';
const VARIANT = {
  primary: 'bg-cache text-on-pipe hover:bg-[color-mix(in_oklab,var(--color-cache),white_22%)]',
  quiet: 'bg-surface-2 text-ink hover:bg-rule',
  danger: 'bg-failed text-on-pipe hover:bg-[color-mix(in_oklab,var(--color-failed),white_18%)]',
};

/** Shared with links that look like buttons. */
// eslint-disable-next-line react/only-export-components
export const buttonClass = (variant: keyof typeof VARIANT = 'quiet'): string => `${BUTTON} ${VARIANT[variant]}`;

export function Button({ children, onClick, variant = 'quiet', type = 'button', disabled = false }: {
  children: ReactNode; onClick?: () => void;
  variant?: keyof typeof VARIANT; type?: 'button' | 'submit'; disabled?: boolean;
}) {
  return <button type={type} onClick={onClick} disabled={disabled} className={buttonClass(variant)}>{children}</button>;
}

export const inputClass = 'h-11 px-3.5 pt-0.5 rounded-md bg-surface-2 text-[16px] text-ink placeholder:text-ink-faint border-2 border-transparent hover:border-rule focus:border-ink focus:outline-none transition-colors w-full';

export function Field({ label, value, onChange, type = 'text', placeholder, autoComplete, required, hint, autoFocus }: {
  label: string; value: string; onChange: (v: string) => void;
  type?: string; placeholder?: string; autoComplete?: string; required?: boolean; hint?: string; autoFocus?: boolean;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block mb-1.5 font-semibold">{label}</label>
      <input
        id={id} type={type} value={value} placeholder={placeholder} autoFocus={autoFocus}
        autoComplete={autoComplete} required={required} aria-describedby={hint === undefined ? undefined : `${id}-hint`}
        onChange={(e) => onChange(e.target.value)} className={inputClass}
      />
      {hint !== undefined && <p id={`${id}-hint`} className="mt-1.5 text-[14px] text-ink-faint">{hint}</p>}
    </div>
  );
}

/**
 * An outcome in words, with a mark whose SHAPE differs per outcome as well as
 * its colour: open pipe, narrowed pipe, blocked pipe.
 */
export function Outcome({ status, code }: { status: string; code?: number }) {
  const tone = STATUS_TONE[status] ?? 'bad';
  return (
    <span className="inline-flex items-center gap-2 font-semibold whitespace-nowrap">
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 -mt-0.5">
        {tone === 'ok' && <circle cx="8" cy="8" r="5" fill="none" stroke="var(--color-pipe-4)" strokeWidth="4" />}
        {tone === 'warn' && <path d="M2 13 8 3l6 10z" fill="var(--color-cache)" />}
        {tone === 'bad' && <path d="m3 3 10 10M13 3 3 13" stroke="var(--color-failed)" strokeWidth="4" />}
      </svg>
      <span>{STATUS_LABEL[status] ?? status}{code !== undefined && <span className="num font-normal text-ink-soft"> with HTTP {code}</span>}</span>
    </span>
  );
}

export function Loading({ rows = 3 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-3 py-2" aria-busy="true">
      <span className="sr-only" role="status">Loading</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-11 rounded-md bg-surface idle" style={{ animationDelay: `${i * 120}ms` }} />
      ))}
    </div>
  );
}

export function Empty({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="py-14 max-w-md">
      <p className="sign text-[28px]">{title}</p>
      <p className="mt-3 text-ink-soft">{body}</p>
      {action !== undefined && <div className="mt-6">{action}</div>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="py-14 max-w-md" role="alert">
      <p className="sign text-[28px]">That didn’t load</p>
      <p className="mt-3 text-failed-ink">{message}</p>
      {onRetry !== undefined && <div className="mt-6"><Button onClick={onRetry}>Try again</Button></div>}
    </div>
  );
}
