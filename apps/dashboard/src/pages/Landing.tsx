import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Mark } from '../components/Mark';
import { PipeDemo } from '../components/PipeDemo';
import { buttonClass } from '../components/primitives';
import { TracePath } from '../components/TracePath';

export function Landing() {
  return (
    <>
      <div className="on-pine min-h-dvh flex flex-col">
        <header className="flex items-center justify-between px-5 sm:px-10 pt-5">
          <Link to="/" aria-label="Conduit" className="flex items-center gap-2.5 h-11"><Mark /><span className="sign text-[24px] pt-1 max-[380px]:hidden">Conduit</span></Link>
          <nav className="flex items-center gap-4 sm:gap-6">
            <Link to="/login" className="font-bold whitespace-nowrap underline-offset-4 hover:underline">Sign in</Link>
            <Link to="/signup" className={`${buttonClass('primary')} max-sm:px-3.5!`}>Create a gateway</Link>
          </nav>
        </header>
        <div className="px-5 sm:px-10 pt-10 sm:pt-12 pb-8 grid lg:grid-cols-[1fr_24rem] gap-x-16 gap-y-6 items-end">
          <h1 className="sign text-[clamp(3rem,7.6vw,7.25rem)]">Unplug a provider. Nothing breaks.</h1>
          <p className="text-[18px] sm:text-[19px] text-ink-soft lg:pb-2">
            Conduit sits between your app and the model APIs. It switches providers when one fails,
            answers repeats from cache, and writes down what every request cost.
          </p>
        </div>
        <PipeDemo />
      </div>

      <main className="on-pale">
        <section className="max-w-[1360px] mx-auto px-5 sm:px-10 py-20 sm:py-32 grid lg:grid-cols-2 gap-12 lg:gap-24 items-center">
          <div>
            <h2 className="sign text-[clamp(2.25rem,4.4vw,4rem)]">You can see exactly what happened.</h2>
            <p className="mt-6 text-[18px] text-ink-soft max-w-[52ch]">
              Take this one, answered in 385 ms. The first provider was overloaded, so a second one
              picked it up. It is still one line on the bill, and both attempts are on the record.
            </p>
            <p className="mt-4 text-[18px] text-ink-soft max-w-[52ch]">
              Refusals, timeouts and failures are written down too, because a ledger that only
              remembers the good days won’t match your invoice.
            </p>
          </div>
          <figure className="bg-surface rounded-xl p-6 sm:p-9">
            <TracePath overheadMs={3} attempts={[
              { provider: 'Primary', status: 'UPSTREAM_ERROR', duration_ms: 209 },
              { provider: 'Standby', status: 'SUCCESS', duration_ms: 173 },
            ]} />
            <figcaption className="mt-7 pt-6 border-t-4 border-bg flex justify-between items-baseline gap-4">
              <span className="font-semibold">Billed once</span>
              <span className="sign num text-[clamp(1.75rem,3vw,2.75rem)]">$0.0000057</span>
            </figcaption>
          </figure>
        </section>

        <section className="max-w-[1360px] mx-auto px-5 sm:px-10 pb-20 sm:pb-32">
          <Fact title="Ask twice, pay once." visual={<AskTwice />}>
            Identical requests are answered from cache and recorded at a true zero. Cached answers
            belong to one project in one organization and can’t reach another.
          </Fact>
          <Fact title="Retries are free." visual={<Retry />}>
            Send an <span className="code text-[0.92em]">Idempotency-Key</span> and a retry returns the original answer, byte
            for byte, without calling the provider again.
          </Fact>
          <Fact title="Cents add up properly." visual={<Cents />}>
            Costs are exact decimals from the token count to the total. Computers get this sum wrong
            by default, and at a million requests a month it shows.
          </Fact>
          <Fact title="One key can’t hog it all." visual={<Limit />}>
            Every key has its own limit, counted in one step, so two hundred requests landing
            together can’t slip past it.
          </Fact>
        </section>

        <section className="on-pine">
          <div className="max-w-[1360px] mx-auto px-5 sm:px-10 py-20 sm:py-32 grid lg:grid-cols-[1fr_1.2fr] gap-12 lg:gap-20 items-center">
            <div>
              <h2 className="sign text-[clamp(2.25rem,4.4vw,4rem)]">Send your first request.</h2>
              <p className="mt-6 text-[18px] text-ink-soft max-w-[46ch]">
                Requests use the OpenAI chat format, so there’s nothing new to learn. Create a gateway, copy
                a key, and paste this.
              </p>
              <div className="mt-8"><Link to="/signup" className={buttonClass('primary')}>Create a gateway</Link></div>
            </div>
            <pre className="code text-[14px] sm:text-[15px] leading-[1.8] bg-surface rounded-xl p-6 sm:p-9 overflow-x-auto">
{`curl ${window.location.origin}/v1/chat/completions \\
  -H "Authorization: Bearer `}<mark className="bg-cache text-on-pipe rounded-sm px-1">your key</mark>{`" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "mock-small",
    "messages": [{"role": "user", "content": "hi"}]
  }'`}
            </pre>
          </div>
        </section>
      </main>

      <footer className="on-pine px-5 sm:px-10 py-8 flex flex-wrap items-center justify-between gap-4 text-ink-soft">
        <span className="flex items-center gap-2.5"><Mark size={22} /> Conduit</span>
        <Link to="/login" className="underline-offset-4 hover:underline">Sign in</Link>
      </footer>
    </>
  );
}

function Fact({ title, children, visual }: { title: string; children: ReactNode; visual: ReactNode }) {
  return (
    <article className="grid md:grid-cols-[1.1fr_1fr] lg:grid-cols-[1.2fr_1fr_1fr] gap-x-14 gap-y-5 items-center py-10 sm:py-12 border-t-4 border-surface-2">
      <h3 className="sign text-[clamp(2rem,3.4vw,3.1rem)]">{title}</h3>
      <p className="text-[17px] text-ink-soft max-w-[46ch]">{children}</p>
      <div className="md:col-span-2 lg:col-span-1" aria-hidden="true">{visual}</div>
    </article>
  );
}

function Bar({ colour, width, children }: { colour: string; width: string; children: ReactNode }) {
  return (
    <div className="h-11 rounded-full px-5 pt-0.5 flex items-center font-bold text-on-pipe whitespace-nowrap num" style={{ background: colour, width }}>{children}</div>
  );
}

const AskTwice = () => (
  <div className="flex flex-col gap-2">
    <Bar colour="var(--color-primary)" width="100%">First time, 161 ms</Bar>
    <div className="flex items-center gap-3 font-bold num"><span className="w-3 h-11 rounded-full bg-cache" />Second time, 2 ms</div>
  </div>
);

const Retry = () => (
  <div className="flex items-center gap-2 font-bold text-on-pipe num">
    <Bar colour="var(--color-primary)" width="46%">$0.0021</Bar>
    <Bar colour="var(--color-cache)" width="27%">$0</Bar>
    <Bar colour="var(--color-cache)" width="27%">$0</Bar>
  </div>
);

const Cents = () => (
  <div className="code text-[17px] leading-relaxed">
    <p>0.1 + 0.2</p>
    <p className="line-through decoration-failed decoration-[3px] text-ink-faint">0.30000000000000004</p>
    <p className="font-bold">0.3000000000</p>
  </div>
);

const Limit = () => (
  <div className="flex gap-1.5">
    {Array.from({ length: 12 }, (_, i) => (
      <span key={i} className="h-11 flex-1 rounded-full" style={{ background: i < 9 ? 'var(--color-primary)' : 'var(--color-failed)' }} />
    ))}
  </div>
);
