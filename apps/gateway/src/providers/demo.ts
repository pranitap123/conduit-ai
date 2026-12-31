import {
  type CompletionRequest, type CompletionResult, type LLMProvider, ProviderError, type StreamChunk,
} from './types.js';

/**
 * The invented provider behind the public demo account. ADR-015.
 *
 * Separate from MockProvider because they want opposite things. Tests need a
 * provider that does exactly what it is told; a demo needs one that behaves
 * like a real one: slower for bigger models, and failing now and then without
 * being asked to. Its names all start with "demo", so nobody can mistake its
 * numbers for a real provider's.
 */
interface DemoModel { baseMs: number; sentences: number }

const MODELS: Record<string, DemoModel> = {
  'demo-chat-mini': { baseMs: 260, sentences: 2 },
  'demo-chat-pro': { baseMs: 720, sentences: 6 },
  'demo-chat-preview': { baseMs: 1_100, sentences: 9 },
};

const SENTENCES = [
  'This reply comes from the demo provider, which is not a real model.',
  'Its length and its speed vary the way a real reply would.',
  'The tokens in it are counted and priced by the same code as any other request.',
];

export class DemoProvider implements LLMProvider {
  constructor(
    readonly name: string,
    /** Share of requests that find it overloaded, 0 to 1. */
    private readonly overloaded: number,
    private readonly random: () => number = Math.random,
  ) {}

  supports(model: string): boolean {
    return Object.hasOwn(MODELS, model);
  }

  private reply(req: CompletionRequest): { content: string; usage: { promptTokens: number; completionTokens: number } } {
    const length = Math.max(1, Math.round(MODELS[req.model]!.sentences * (0.6 + this.random() * 0.8)));
    const content = Array.from({ length }, (_, i) => SENTENCES[i % SENTENCES.length]).join(' ');
    const prompt = req.messages.map((m) => m.content).join(' ');
    // About four characters to a token, as in the mock.
    return { content, usage: { promptTokens: Math.ceil(prompt.length / 4), completionTokens: Math.ceil(content.length / 4) } };
  }

  /** The time to an answer, or to the failure that came instead of one. */
  private async think(req: CompletionRequest, signal: AbortSignal): Promise<void> {
    await pause(MODELS[req.model]!.baseMs * (0.6 + this.random() * 1.2), signal, this.name);
    const roll = this.random();
    if (roll < this.overloaded) throw new ProviderError(`${this.name} is overloaded`, this.name, true, 503);
    if (roll > 0.99) throw new ProviderError(`${this.name} refused the prompt`, this.name, false, 400);
  }

  async complete(req: CompletionRequest, signal: AbortSignal): Promise<CompletionResult> {
    await this.think(req, signal);
    return { ...this.reply(req), model: req.model, finishReason: 'stop' };
  }

  async *stream(req: CompletionRequest, signal: AbortSignal): AsyncIterable<StreamChunk> {
    await this.think(req, signal);
    const { content, usage } = this.reply(req);
    for (const delta of content.match(/\S+\s*/g) ?? []) {
      await pause(6, signal, this.name);
      yield { delta, done: false };
    }
    yield { delta: '', done: true, finishReason: 'stop', usage };
  }
}

function pause(ms: number, signal: AbortSignal, provider: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = (): void => { clearTimeout(timer); reject(new ProviderError('request aborted', provider, false)); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}
