import { RANGES } from '../lib/ranges';

export function RangePicker({ hours, onChange }: { hours: number; onChange: (h: number) => void }) {
  return (
    <div className="flex gap-5" role="group" aria-label="Time range">
      {RANGES.map((r) => (
        <button
          key={r.value} type="button" aria-pressed={hours === r.value} onClick={() => onChange(r.value)}
          className={`h-10 text-[16px] border-b-4 transition-colors ${
            hours === r.value ? 'border-cache font-bold text-ink' : 'border-transparent text-ink-soft hover:text-ink'}`}
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}
