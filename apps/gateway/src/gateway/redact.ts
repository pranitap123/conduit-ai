import type { CompletionRequest } from '../providers/types.js';

/**
 * Removes personal details from prompts before they leave the gateway. ADR-014.
 *
 * Finds things with a recognisable SHAPE: email addresses, card numbers, IBANs,
 * US social security numbers and phone numbers. It cannot find names, addresses
 * or anything else that needs understanding, and must not be described as if it
 * could.
 *
 * Every pattern is bounded and anchored to the start of a run, so a hostile
 * prompt cannot make matching quadratic.
 */
interface Detector { label: string; pattern: RegExp; accept?: (match: string) => boolean }

const digitsOf = (s: string): string => s.replace(/\D/g, '');

/** The checksum every payment card carries. Rejects most order numbers. */
function luhn(match: string): boolean {
  const digits = digitsOf(match);
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/** ISO 7064 mod 97, the IBAN checksum. */
function ibanChecksum(match: string): boolean {
  const s = match.replace(/ /g, '');
  let rest = 0;
  for (const ch of s.slice(4) + s.slice(0, 4)) {
    const n = parseInt(ch, 36);
    rest = (rest * (n > 9 ? 100 : 10) + n) % 97;
  }
  return rest === 1;
}

// Order matters: a card number contains things that look like phone numbers.
const DETECTORS: Detector[] = [
  { label: 'EMAIL', pattern: /(?<![\w.%+-])[\w.%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,4}\.[a-z]{2,24}(?![\w-])/gi },
  { label: 'IBAN', pattern: /(?<!\w)[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?!\w)/g, accept: ibanChecksum },
  { label: 'CARD', pattern: /(?<!\d|\d[ -])\d(?:[ -]?\d){12,18}(?!\d)/g, accept: luhn },
  { label: 'SSN', pattern: /(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/g },
  {
    label: 'PHONE',
    // Needs a leading + or a separator. A bare run of ten digits is far more
    // often an order number than a phone number.
    pattern: /(?<![\w.+-])(?:\+\d{10,15}|(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\) ?|\d{2,5}[ .-])\d{3,5}[ .-]?\d{2,5})(?![\w-])/g,
    accept: (m) => { const n = digitsOf(m).length; return n >= 10 && n <= 15; },
  },
];

export interface Redaction { messages: CompletionRequest['messages']; count: number }

/**
 * The same value gets the same placeholder throughout one request, so "reply to
 * [EMAIL_1]" still refers to somebody. Numbering restarts with every request,
 * and the mapping is never stored.
 */
export function redactMessages(messages: CompletionRequest['messages']): Redaction {
  const names = new Map<string, string>();
  const used = new Map<string, number>();
  let count = 0;

  const replace = (text: string): string => DETECTORS.reduce((out, { label, pattern, accept }) =>
    out.replace(pattern, (match) => {
      if (accept !== undefined && !accept(match)) return match;
      count += 1;
      const value = `${label}:${label === 'EMAIL' ? match.toLowerCase() : match.replace(/[^\dA-Z+]/g, '')}`;
      let name = names.get(value);
      if (name === undefined) {
        const n = (used.get(label) ?? 0) + 1;
        used.set(label, n);
        name = `[${label}_${n}]`;
        names.set(value, name);
      }
      return name;
    }), text);

  return { messages: messages.map((m) => ({ ...m, content: replace(m.content) })), count };
}
