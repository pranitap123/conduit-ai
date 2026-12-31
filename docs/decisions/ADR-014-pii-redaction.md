# ADR-014: Redacting personal details from prompts

**Status:** Accepted — 2026-12-31

With `PII_REDACTION=true`, prompts have email addresses, payment card numbers,
IBANs, US social security numbers and phone numbers replaced before they reach
the cache or a provider.

## Off by default
It changes what the model sees, so an application that needs the address in
"draft a reply to ana@example.com" would break. Turning it on is a decision for
whoever runs the gateway, not a surprise in an upgrade.

## Only things with a recognisable shape
Patterns, with a checksum for cards and IBANs so that order numbers are left
alone. **Names, postal addresses and anything needing understanding are not
detected.** This reduces what leaves; it is not a compliance guarantee.

A bare ten-digit number is not treated as a phone number, because it is more
often an identifier. Phone numbers need a leading `+` or a separator.

*Rejected: a named-entity model.* Finds names, but adds a model to a proxy whose
value is low latency, and is wrong often enough to need its own review process.

## Placeholders are numbered and one-way
The same value becomes the same `[EMAIL_1]` throughout one request, so the model
can still tell two people apart. The original is not kept, so it is not put back
into the answer.

*Rejected: restoring the originals in the response.* A placeholder can be split
across two stream chunks, and the gateway would have to hold the personal data
it was asked to remove for the length of the request.

## Visible, not silent
The response carries `x-conduit-redacted: <count>` and the ledger stores the
count, never the values. The dashboard shows it on the request.

## Hostile input
Every pattern is bounded and anchored to the start of a run, so matching stays
linear. A test runs it over 400,000-character worst cases.
