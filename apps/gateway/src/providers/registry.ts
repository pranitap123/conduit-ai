import { env } from '../config/env.js';
import { DemoProvider } from './demo.js';
import { MockProvider } from './mock.js';
import { OpenAIProvider } from './openai.js';
import type { LLMProvider } from './types.js';

/**
 * Provider registry.
 *
 * WHY a registry rather than a switch: routing asks "who can serve this model",
 * not "which provider did the caller name". That keeps the gateway free to
 * change which provider serves a model without the client knowing or caring.
 *
 * Order matters: ENABLED_PROVIDERS is the failover order. The first provider
 * that claims a model serves it; the rest are its standbys. ADR-010.
 */
type Factory = () => LLMProvider | null;

const FACTORIES: Record<string, Factory> = {
  mock: () => new MockProvider(),
  // A second mock, so failover is demonstrable with no credentials.
  'mock-standby': () => new MockProvider('mock-standby'),
  // The public demo account's provider, and the standby that covers for it.
  'demo-cloud': () => new DemoProvider('demo-cloud', 0.07),
  'demo-cloud-standby': () => new DemoProvider('demo-cloud-standby', 0.2),
  openai: () =>
    env.openaiApiKey === null
      ? null // configured but no credential: skip rather than fail at request time
      : new OpenAIProvider({ apiKey: env.openaiApiKey, ...(env.openaiBaseUrl === null ? {} : { baseUrl: env.openaiBaseUrl }) }),
  // Any second OpenAI-compatible endpoint. A distinct name keeps its ledger
  // rows and its prices separate from the primary's.
  'openai-standby': () =>
    env.standbyApiKey === null || env.standbyBaseUrl === null
      ? null
      : new OpenAIProvider({
        name: 'openai-standby',
        apiKey: env.standbyApiKey,
        baseUrl: env.standbyBaseUrl,
        models: env.standbyModels,
      }),
};

export class ProviderRegistry {
  private readonly providers: LLMProvider[];

  /** Accepts names, or instances so tests can script a provider's failures. */
  constructor(enabled: Array<string | LLMProvider> = [
    ...env.enabledProviders, ...(env.demoAccount ? ['demo-cloud', 'demo-cloud-standby'] : []),
  ]) {
    this.providers = enabled
      .map((p) => (typeof p === 'string' ? FACTORIES[p]?.() ?? null : p))
      .filter((p): p is LLMProvider => p !== null);
  }

  /** Every provider that can serve the model, in failover order. */
  candidates(model: string): LLMProvider[] {
    return this.providers.filter((p) => p.supports(model));
  }

  get names(): string[] {
    return this.providers.map((p) => p.name);
  }
}
