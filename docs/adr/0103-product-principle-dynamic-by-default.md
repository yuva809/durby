# ADR 0103: Product principle: dynamic by default

- Status: accepted (2026-12-11)
- Builds on: [ADR 0010](0010-settings.md), [ADR 0011](0011-labels.md)

## Context

Durby serves restaurants of every size and layout. Anything only a developer can change (a hard-coded time, a fixed
table preset, a separate settings page far from the work) makes each new restaurant a code change. CLAUDE.md already
forbids tenant-specific code; this makes the positive rule explicit.

## Decision

Durby is dynamic by default. Every feature must let each restaurant configure it themselves in the product, with no
developer change:

1. **No hard-coded business values** (times, thresholds, sizes, labels, colours, rules). Use settings at organization,
   brand or location scope ([ADR 0010](0010-settings.md)) with sensible defaults, and labels for text
   ([ADR 0011](0011-labels.md)).
2. **Edit in place.** Prefer editing where the user already works (for example, tables set up in the floor plan) over
   separate settings pages.
3. **Presets and templates** that users can adjust, duplicate and bulk-edit.
4. **Every plan has a "What can the user configure?" section** listing the settings, their defaults and where they are
   edited.
5. **Works for any restaurant** size and layout; nothing specific to one customer.

## Consequences

- Plans that leave the configure section out are not ready for approval.
- Code defaults (presets, thresholds) are fine as defaults; a reviewer asks where a restaurant changes them, and the
  plan says so, or says why not yet.
- Technical limits that protect the system (request sizes, maximum counts, timeouts) are not business values and may
  stay constants.
