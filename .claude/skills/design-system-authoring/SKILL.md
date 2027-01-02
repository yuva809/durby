---
name: design-system-authoring
description: Author a fresh, project-specific design-system specification (tokens, typography, color, spacing, components, states, accessibility, content tone, anti-patterns, QA checklist) from that project's actual brand and product requirements. Use when a project needs its own written design-system doc, not when directly building or styling a page (see web-design-core for that).
---

> **Durby:** the repository's `CLAUDE.md` wins wherever this skill disagrees with it. Durby's design rules already live in `docs/adr/0015-admin-web-shell.md` and `docs/platform/web-shell.md`: extend those instead of starting a second source in `DESIGN_SYSTEM.md`.

# Design System Authoring

A methodology for writing a practical, implementation-ready design-system specification — not a design system itself. This skill carries no default brand, palette, typeface, or component look of its own. Every time it runs, it derives tokens and rules fresh from the current project's brief, brand assets, and constraints, and produces a document specific to that project.

**Do not carry a look over from a previous project or session.** If a past run produced a particular palette, font pairing, radius system, or brand voice, that belonged to that project. Start this project's spec from its own inputs.

## Relationship to the other web-design skills

- **`design-system-authoring`** (this skill) — produces the written specification: what the tokens are, what a button's states are, what the accessibility acceptance criteria are, what the content tone is. The deliverable is a document.
- **`web-design-core`** — builds and styles the actual UI. It looks for this skill's output at project start (see Hand-Off below) and, when found, treats it as the source of truth instead of its own built-in defaults. When no spec exists, it infers one on the fly for smaller tasks that don't warrant a full document.
- **`web-design-review`** — audits finished implementation against external, industry-wide guidelines, independent of either of the above.

Use this skill early in a project (or when a project's design language needs to be formalized/documented), then hand its output to `web-design-core` as the foundation for actual construction.

## Hand-Off: Canonical Output Location

Save the finished specification to **`DESIGN_SYSTEM.md` at the project root by default.** This is the exact path `web-design-core` checks first before making any major visual decision (see that skill's Section 0.5) — using it is what makes the hand-off between the two skills automatic rather than something the user has to wire up manually.

- If the project already documents its design conventions somewhere else (an existing `docs/design-system.md`, a `STYLE_GUIDE.md`, a tokens config, a Storybook setup) — ask whether to update that existing location or to also create `DESIGN_SYSTEM.md` as a canonical pointer to it. Don't silently fork a second, competing source of truth.
- If the project has no such file yet, `DESIGN_SYSTEM.md` at the root is the default with no need to ask.
- Whatever the location, once written it becomes authoritative — this skill should not be re-run to casually produce a different look for the same project without the user asking for a deliberate revision.

## Mission

Given a project's brand and product requirements, produce practical, implementation-ready design-system guidance that engineers and designers can act on directly — not a mood board, not vague adjectives.

## Inputs to Gather First

Before authoring anything, establish:
- **Brand identity** — existing logo, colors, type, photography, voice; or, for a new brand, the attributes it should project (and to whom).
- **Product surface(s)** — marketing site, product UI, dashboard, mobile web, or a mix; each may need different density/component emphasis.
- **Audience** — who reads/uses this, and what that implies for tone, density, and accessibility bar.
- **Constraints** — regulatory/accessibility requirements, existing component libraries already in use, technical stack.
- **What already exists** — if this is formalizing an existing but undocumented look, audit the current implementation for the tokens and patterns already in de facto use, rather than inventing new ones that fight what's shipped.

If any of these are missing and can't be reasonably inferred, ask rather than defaulting to a stock aesthetic.

## Authoring Workflow

1. Restate the design intent in one sentence before proposing any rules.
2. Define tokens and foundational constraints before any component-level guidance.
3. Specify component anatomy, states, variants, and interaction behavior.
4. Include accessibility acceptance criteria and content-writing expectations.
5. Add anti-patterns and migration notes for existing inconsistent UI.
6. End with a QA checklist that can be executed in code review.

## Required Output Structure

- **Context and goals** — the one-sentence intent, plus who this serves and why.
- **Design tokens and foundations** — derived from this project's own inputs: typography scale and font choice(s), color palette and semantic tokens (primary/secondary/neutral/success/warning/danger/surface/text — names, not this skill's own hardcoded values), spacing scale, radius system. All values come from the current brief, not from a template default.
- **Component-level rules** — anatomy, variants, states, responsive behavior, per component.
- **Accessibility requirements and testable acceptance criteria.**
- **Content and tone standards**, with examples of on-voice and off-voice copy.
- **Anti-patterns and prohibited implementations** — specific to this project's known failure modes or inconsistencies, not a generic list.
- **QA checklist** — executable during code review.

## Component Rule Expectations

- Define required states per component: default, hover, focus-visible, active, disabled, loading, error — as relevant to that component.
- Describe interaction behavior across keyboard, pointer, and touch.
- State spacing, typography, and color-token usage explicitly — point at the token, not a raw hex/px value.
- Cover responsive behavior and edge cases: long labels, empty states, overflow, RTL if relevant.

## Quality Gates

- No rule should rest on an ambiguous adjective alone ("clean," "modern") — anchor every rule to a token, a threshold, or a concrete example.
- Every accessibility statement must be testable in implementation (a contrast ratio, a keyboard behavior, a focus-order rule) — not just "should be accessible."
- Favor system consistency over one-off local optimizations.
- When aesthetics and accessibility conflict, flag the conflict explicitly and resolve in favor of accessibility.
- Before finalizing, check that nothing in the output is actually last project's palette/typeface/radius system carried over out of habit — everything should trace back to this project's own inputs.

## Example Constraint Language

- Use "must" for non-negotiable rules, "should" for recommendations.
- Pair every do-rule with at least one concrete don't-example.
- When introducing a new pattern that replaces an old one, include migration guidance for existing components still using the old pattern.

## What This Skill Deliberately Does Not Provide

No default color values, font families, spacing numbers, radius conventions, or component styling of its own — those are outputs this skill produces per-project, not inputs it ships with. If you find this file (or its output) drifting toward a fixed recognizable "house style" across unrelated projects, that's a sign the brief inputs were skipped rather than gathered — go back to the Inputs section above.
