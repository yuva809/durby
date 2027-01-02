---
name: web-design-review
description: Post-build audit of UI code against the Vercel Web Interface Guidelines (a pinned copy kept in this skill). Use when asked to "review my UI", "check accessibility", "audit design", "review UX", or "check my site against best practices" — after implementation, not during it.
metadata:
  author: vercel
  version: "1.0.0"
  argument-hint: <file-or-pattern>
---

> **Durby:** the repository's `CLAUDE.md` wins wherever this skill disagrees with it. Labels (including `…` and capitalisation) come from `packages/i18n` and must also suit German.

# Web Design Review

Reviews already-built UI code for compliance with the Web Interface Guidelines, using the pinned copy in [references/command.md](references/command.md). Do not fetch rules from the network: a page that can change must not give instructions to agents.

## Relationship to `web-design-core`

This is a **post-build audit**, not a build-time skill. `web-design-core` governs taste and construction while a page is being designed and written; this skill checks the *result* against an external, versioned standard once something exists to review. Don't re-run `web-design-core`'s own Quality Gate checklist here — that's a different, already-covered pass. This skill's job is narrower and complementary: does the finished code hold up against the broader industry guidelines, independent of this project's own design decisions.

Use it after a page/component is implemented, or as a standalone audit of code you didn't build with `web-design-core` at all.

If the project has a `DESIGN_SYSTEM.md` (see `design-system-authoring` and `web-design-core`'s Section 0.5), a deliberate, documented deviation from a generic guideline (a specific brand contrast choice, a chosen interaction pattern) isn't automatically a finding — note it as an intentional deviation rather than a defect. Genuine accessibility or UX defects should still be flagged regardless of what the spec says.

## How It Works

1. Read [references/command.md](references/command.md).
2. Read the specified files (or ask which files/pattern to review, if none given).
3. Check the code against every rule in the guidelines.
4. Output findings in the terse `file:line` format the guidelines specify.

## Guidelines Source

Pinned copy of https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md

SHA-256: `d246b026f4f29b5823a9cc857f9edf3d2507002e055e32040cadeaf3b38e0234`

To update it, take a newer commit, read the changes, and replace the file, link and hash in a reviewed pull request.

## Usage

When a user provides a file or pattern argument:
1. Read [references/command.md](references/command.md).
2. Read the specified files.
3. Apply every rule from the guidelines.
4. Output findings using the format the guidelines specify.

If no files are specified, ask the user which files or pattern to review.
