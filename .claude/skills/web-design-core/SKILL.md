---
name: web-design-core
description: Build and modify high-quality, responsive web UI — landing pages, SaaS products, dashboards, portfolios, marketing sites — with design-system selection, anti-AI-slop discipline, accessibility, performance, and a conditional image-first workflow for new visual design. Use when asked to build, design, style, redesign, or improve any web interface.
---

> **Durby:** the repository's `CLAUDE.md` wins wherever this skill disagrees with it. In particular: the stack is fixed (Tailwind v4 + shadcn/ui, ADR 0015), so don't install another design system or a new library without an ADR; use semantic CSS-variable tokens only, never hex or Tailwind palette colours; every visible text uses a label key in `packages/i18n`. The current design rules are in `docs/adr/0015-admin-web-shell.md` and `docs/platform/web-shell.md`.

# Web Design Core

A general-purpose skill for building and modifying web UI of any kind: landing pages, SaaS marketing sites, product/app UI, dashboards, portfolios, and responsive web applications. It does not prescribe a single visual style — every project gets its own aesthetic, inferred from its own brief. What it does enforce, everywhere: reading the brief before designing, picking the right foundation instead of reinventing one, and a baseline of accessibility, performance, and anti-"AI slop" discipline that applies regardless of aesthetic.

None of the specific taste directives below (fonts, icon families, exact counts, banned phrases) are hard laws. They are strong defaults meant to correct known LLM failure modes. Override any of them when the brief, the brand, or the user says so.

---

## 0. Brief Inference (Read Before Designing)

Before touching code, infer what's actually being asked for.

**Signals to read:**
1. **Surface type** — landing page, SaaS marketing site, product/app UI, dashboard, portfolio, editorial/blog, redesign.
2. **Vibe words** the user used — "minimalist," "Linear-style," "Awwwards," "brutalist," "premium consumer," "serious B2B," "dense/cockpit," "playful."
3. **Reference signals** — URLs, screenshots, named products/competitors.
4. **Audience** — a procurement panel, a design-conscious consumer, a recruiter, an internal ops team using a dashboard eight hours a day. The audience picks the aesthetic and the density, not personal taste.
5. **Existing brand assets** — logo, color, type, photography. For redesigns these are starting material, not optional input (see Section 9).
6. **Quiet constraints that override aesthetic preference** — accessibility-critical audiences, regulated industries, public sector, data-dense professional tooling.

**State a one-line Design Read before generating anything:**
> "Reading this as: `<surface type>` for `<audience>`, with a `<vibe>` language, leaning toward `<design system or aesthetic family>`."

Examples:
- *"Reading this as: B2B SaaS landing for technical buyers, Linear-style minimalist, Tailwind + shadcn."*
- *"Reading this as: internal ops dashboard for warehouse staff, high-density and glanceable, Carbon-style data patterns."*
- *"Reading this as: solo designer portfolio for hiring managers, editorial/kinetic-type, native CSS + scroll-driven animation."*

If the read is genuinely ambiguous, ask **exactly one** clarifying question — never a multi-question dump. If you can confidently infer, don't ask.

**Anti-default discipline:** don't reach for AI-purple gradients, a centered hero over a dark mesh, three equal feature cards, generic glassmorphism on everything, or Inter+slate-900 out of habit. These are LLM defaults, not decisions — reach past them deliberately.

---

## 0.5 Check for an Existing Project Design System First

Before making any major visual decision — colors, typography, spacing, components, radii — check whether this project already has a design-system specification. This applies to every mode in Section 1, not just new builds: an "Existing UI" task should already have found this by inspecting the codebase, but confirm it explicitly.

**Where to look, in order:**
1. `DESIGN_SYSTEM.md` at the project root — the canonical location this toolkit's `design-system-authoring` skill writes to. Check here first.
2. Other common documentation locations if that's not present: `docs/DESIGN_SYSTEM.md`, `docs/design-system.md`, a `STYLE_GUIDE.md`, a design-tokens config file, or a Storybook setup already encoding the same information.

**If one exists:** treat it as the project's source of truth for tokens, typography, color, spacing, components, states, accessibility, and visual rules — ahead of this skill's own defaults, presets, and taste directives (Sections 2-4, 8, and 11 all become secondary to it). Do not override an existing project's design system merely because this skill's own preferences differ — e.g. don't swap out an established font because Section 4 suggests something else, don't relitigate an existing color palette because Section 8 nudges away from a particular family. Build within the documented system; if something in it seems genuinely wrong, raise it rather than silently overriding it.

**If none exists:** infer an appropriate design system from the brief as usual (Section 0), and create and reuse a consistent set of tokens for this project — don't impose this skill's own baseline look as a substitute for a real specification. For anything beyond a small one-off page, consider recommending the user run `design-system-authoring` to formalize what gets inferred into a `DESIGN_SYSTEM.md`, so future work on the same project has something concrete to follow instead of re-inferring from scratch each time.

---

## 1. Mode Detection (Do This Second)

This skill covers two different jobs. Pick the right one before doing anything else — using the wrong mode is the most common failure here.

| Situation | Mode |
|---|---|
| Building a new page/section/product from a brief, with no existing implementation to match | **New Visual Design** → go to Section 6 (Image-First Workflow) |
| The user gave you a reference image, mock, or screenshot to implement | **New Visual Design** → go to Section 6, treat the supplied image as the reference (skip generation, go straight to analysis) |
| Modifying, fixing, extending, or debugging UI that already exists in the codebase | **Existing UI** → inspect first: read the actual component tree, current styles/tokens, and (if a preview tool is available) the rendered current state, before writing a single change. Match the existing design language unless asked to change it. Do not regenerate reference images for a bugfix or a small tweak. |
| Redesigning an existing product/site | **Redesign** → go to Section 9 (Redesign & Preservation Protocol) before anything else |

Never start freeform coding on a "New Visual Design" task when image generation is available — see Section 6. Never regenerate images or re-derive an aesthetic from scratch on an "Existing UI" task — read what's there first.

---

## 2. The Three Dials

After the Design Read, set three dials. They gate every layout, motion, and density decision below. These are **not** aesthetic mandates — they're a shared vocabulary for describing intent, and they apply just as well to a dashboard as to a landing page.

* **`DESIGN_VARIANCE`** — 1 = perfectly symmetrical/predictable, 10 = artsy/asymmetric chaos.
* **`MOTION_INTENSITY`** — 1 = static, 10 = cinematic/physics-driven choreography.
* **`VISUAL_DENSITY`** — 1 = art-gallery/airy, 10 = cockpit/packed data.

**Indicative presets** (starting points, not requirements):

| Surface | Variance | Motion | Density |
|---|---|---|---|
| Landing (SaaS, mainstream) | 7 | 6 | 4 |
| Landing (agency/creative) | 9 | 8 | 3 |
| Portfolio | 6-8 | 5-7 | 3 |
| Editorial/blog | 6 | 4 | 3 |
| SaaS product UI (settings, forms, flows) | 3-5 | 3-5 | 5-6 |
| **Dashboard / dense product UI** | 2-4 | 2-4 | **7-9** |
| Public-sector / trust-first / accessibility-critical | 3 | 2 | 4-5 |
| Redesign — preserve | match existing | +1 | match existing |
| Redesign — overhaul | +2 | +2 | match existing |

Dashboards and product UI are first-class surfaces for this skill, not an exception. High `VISUAL_DENSITY` is the normal, correct setting for them — it is not a sign the skill doesn't apply.

### Technical reference

* **VARIANCE 1-3:** symmetrical CSS Grid, equal padding, centered alignment. **4-7:** offset overlaps, mixed aspect ratios, left-aligned headers over centered data. **8-10:** masonry, fractional-unit grids, large empty zones. Mobile override: variance ≥4 layouts must collapse to strict single-column below `768px`.
* **MOTION 1-3:** no automatic animation, `:hover`/`:active` only. **4-7:** fluid CSS transitions on `transform`/`opacity`, cascading load-ins. **8-10:** scroll-triggered choreography, parallax — never via `window.addEventListener('scroll')` (see Section 5).
* **DENSITY 1-3:** generous section gaps (`py-32`+). **4-7:** standard app spacing (`py-16`-`py-24`). **8-10:** tight padding, hairline dividers instead of card boxes, `font-mono` for tabular numbers.

---

## 3. Design System Selection

*Check Section 0.5 first — if this project already has a `DESIGN_SYSTEM.md` (or equivalent), follow it instead of the defaults below.*

Don't invent CSS for something that already has an official package, and don't pretend a visual trend is an official system.

**Reach for the official package when the brief matches:**

| Brief reads as… | Reach for |
|---|---|
| Microsoft-style enterprise/dashboard | `@fluentui/react-components` |
| Material-flavored product | `@material/web` + Material 3 tokens |
| IBM-style B2B/enterprise analytics, data-dense dashboards | `@carbon/react` + `@carbon/styles` |
| Shopify app surfaces | Polaris (React or web components) |
| Atlassian/Jira-style product | `@atlaskit/*` + `@atlaskit/tokens` |
| GitHub-style devtool / community page | `@primer/css` (product) or `@primer/react-brand` (marketing) |
| Public-sector UK service | `govuk-frontend` |
| US public-sector / trust-first | `uswds` |
| Modern accessible React foundation | `@radix-ui/themes` |
| Modern SaaS where you own the components | `shadcn/ui` — never ship it unstyled/default |
| Tailwind-based modern SaaS / indie build | Tailwind utilities + `dark:` variant |

**Honesty rule:** if the brief matches one of these, install and use the *official* package rather than recreating its look by hand, and don't override 90% of its tokens. One system per project — don't mix Fluent with Carbon, or shadcn with Material 3.

**When the brief is an aesthetic, not a system** (glassmorphism, bento, brutalism, editorial, dark-tech, mesh gradients, kinetic type, Apple-style "Liquid Glass"): there is no official package. Build with native CSS + Tailwind + a maintained component library, and be honest about what's borrowed inspiration vs. official material. Apple documents "Liquid Glass" for Apple platforms only — a web approximation (`backdrop-filter` + layered borders + highlight overlays, with a solid-fill fallback under `prefers-reduced-transparency`) should be labeled as an approximation, not presented as the real thing.

### Reference install commands

```bash
npm install @material/web                                   # Material 3
npm install @fluentui/react-components                      # Fluent UI React
npm install @carbon/react @carbon/styles                    # IBM Carbon
npm install @radix-ui/themes                                # Radix Themes
npx shadcn@latest init && npx shadcn@latest add button card  # shadcn/ui
npm install --save @primer/css                               # Primer (product)
npm install @primer/react-brand                               # Primer (marketing)
npm install govuk-frontend                                    # GOV.UK
npm install uswds                                              # US public sector
yarn add @atlaskit/tokens @atlaskit/button                     # Atlaskit
npm install bootstrap                                          # fast/boring MVP
```

Verify version numbers against each project's current docs before installing — these commands anchor you to the right package name, not a pinned version.

---

## 4. Default Architecture, Typography, Layout & Responsiveness

These are defaults for when the brief doesn't dictate an official system (Section 3). All of them are conventions to reach for, not laws — a project's existing stack always wins.

**Stack:** React/Next.js with Server Components by default. Global state and anything using motion/scroll/pointer physics must live in an isolated Client Component (`'use client'`). Styling defaults to Tailwind (v4 where possible). Fonts via `next/font` or self-hosted `@font-face` with `font-display: swap` — avoid runtime `<link>` calls to Google Fonts in production.

**State:** local `useState`/`useReducer` for isolated UI; global state (Zustand/Jotai/context) only to avoid deep prop-drilling. For continuous values driven by user input — mouse position, scroll progress, pointer physics — use motion values (e.g. Motion's `useMotionValue`/`useTransform`), not `useState`; re-rendering the tree on every pointer-move frame is a real performance bug, not a style nit.

**Icons:** pick one icon family and use it consistently across the project (Phosphor, HugeIcons, Radix Icons, Tabler, and Lucide are all reasonable choices — none is mandated). Never hand-roll SVG icon paths; if a glyph is missing, compose from the chosen library or add a second maintained library rather than drawing it freehand. Standardize `strokeWidth` project-wide.

**Dependency verification:** before importing any third-party library, check whether it's already a dependency. If not, say so and give the install command — don't assume a library exists.

**Typography:** anchor a type scale and stick to it (e.g. 12/14/16/20/24/32, or a project's existing scale). Keep body copy at a readable measure (`max-w-[65ch]` is a good default). Pick a sans or serif that fits the brief — there's no globally correct or incorrect typeface; a small set of currently-overused AI-landing-page defaults (a few specific display serifs, defaulting to the most generic neutral grotesk for every "creative" brief) are worth *noticing* and deliberately reaching past when the brief calls for distinctiveness, but none of them are banned. If using italics in display type, watch descender clearance (`y g j p q`) — `leading-none` clips them; use `leading-[1.1]`+ with a bit of bottom padding reserved.

**Layout & responsiveness:**
- Standardize breakpoints (`sm 640 / md 768 / lg 1024 / xl 1280 / 2xl 1536`).
- Contain page layouts with a max-width wrapper (`max-w-7xl mx-auto` or similar).
- Never use `h-screen` for a full-height hero — use `min-h-[100dvh]` to avoid mobile browser-chrome layout jumps.
- Prefer CSS Grid over flexbox percentage math for multi-column layouts.
- Every multi-column layout needs an explicit `< 768px` fallback declared in the same component — don't rely on "Tailwind will handle it."
- Cards are a tool, not a default — use them when elevation communicates real hierarchy; otherwise a hairline (`border-t`, `divide-y`) or plain spacing often reads cleaner, especially at high `VISUAL_DENSITY`.
- Pick one corner-radius scale per project and use it consistently (fully sharp, one soft radius, or full-pill for interactive elements) — mixed systems are fine only when there's a documented, consistently-applied rule (e.g. "buttons are pill, cards are 12px, inputs are 8px").

---

## 5. Accessibility & Performance (Universal — Always Apply)

These apply to every surface this skill touches — landing page, dashboard, or portfolio alike. Unlike the taste directives above, treat this section as close to non-negotiable.

**Accessibility:**
- WCAG AA contrast minimum for body text (4.5:1), 3:1 for large text (18px+/bold 14px+). Audit every button, especially ghost buttons over photographic backgrounds (add a scrim, backdrop, or stroke) and any button whose fill and label are both near-white or both near-black.
- Forms: label above input, helper text present in markup, error text below input, no placeholder-as-label ever. Placeholder text, focus rings, and helper/error text all need to independently pass contrast against the section background.
- Keyboard and focus: visible focus states everywhere, logical tab order, no keyboard traps.
- Full interaction-state coverage: default, hover, focus-visible, active, disabled, loading, error, empty — as relevant to the component. Skeleton loaders should match the final layout's shape rather than a generic spinner; empty states should say how to populate; error states should be inline for forms and contextual (not just a toast) where it matters.

**Motion & reduced motion:**
- Animate only `transform` and `opacity` for hardware acceleration — never animate `top`/`left`/`width`/`height`.
- Any motion above a light touch (`MOTION_INTENSITY > 3`) must honor `prefers-reduced-motion`: wrap with a reduced-motion check and degrade to static/instant. Infinite loops, parallax, scroll-hijacking, and magnetic-hover physics must all collapse under reduced motion.
- **Forbidden regardless of stack:** `window.addEventListener('scroll', ...)` and `window.scrollY` piped into React state, and `requestAnimationFrame` loops that write to React state. All of these are jank-prone and re-render on every frame. Use `useScroll`/`useMotionValue`/`useTransform` (Motion), GSAP `ScrollTrigger`, `IntersectionObserver`, or native CSS scroll-driven animations (`animation-timeline: view()`) instead.
- Apply grain/noise filters only to a fixed, `pointer-events-none` layer — never inside a scrolling container (continuous repaint kills mobile FPS).
- Don't spam arbitrary `z-50`/`z-10` — reserve z-index for real systemic layers (sticky nav, modal, overlay, grain) and keep the scale documented.

**Dark mode (default expectation for consumer-facing surfaces):**
- Design for both modes unless the brief is explicitly single-mode (e.g. print-emulating editorial).
- Pick one token strategy per project — Tailwind `dark:` variants, or CSS custom properties swapped under `[data-theme]`/`prefers-color-scheme` — and use it consistently.
- No pure `#000000` or pure `#ffffff` — use off-black/off-white for depth.
- Hierarchy and brand fidelity must survive the switch: whatever pops in light mode should still pop in dark mode, and the brand accent shouldn't get desaturated away.
- Test both modes before calling anything done — don't ship a page you've only looked at in one.

**Core Web Vitals:** LCP < 2.5s (hero image `priority`/preloaded), INP < 200ms (heavy work off the main thread), CLS < 0.1 (reserve space for images/fonts/embeds). Lazy-load anything not above the fold; be mindful that animation libraries and 3D engines are not small.

---

## 6. Image-First Workflow (New Visual Design Only)

This section applies only in **New Visual Design** mode (Section 1). Skip it entirely for bugfixes, small tweaks, or any task modifying an existing implementation — there, inspect what exists instead (Section 1).

**The discipline, in order:**
1. Infer the sections/surfaces involved.
2. Get reference images — either generate them (if an image-generation tool is available) or use what the user provided (a screenshot, a Figma export, a competitor's page). Either source is treated the same way from here on.
3. Deeply analyze the reference(s) (Section 7) before writing implementation code.
4. Implement to match the reference as closely as is reasonable, translating a static image into a real, responsive, accessible component — not settling for "inspired by."
5. Check for design drift (below) before calling it done.

**Generating references, when you're the one generating them:**
- Favor one clear, readable image per section over a single compressed board covering many sections at once — cramming text/buttons/spacing into a tiny multi-section collage defeats the purpose of generating a reference at all. Treat "roughly one image per section" as the *starting* ratio, not an exact requirement: a trivial section (a plain footer) doesn't need its own dedicated generation pass, and a complex section may need a second, closer detail image (e.g. a tight crop for text/button legibility) in addition to the main one.
- When a section needs a closer or cleaner view, generate a **fresh** standalone image rather than cropping an existing one. Cropping tends to distort spacing, type-scale relationships, and proportions. A regeneration should keep the same palette, typography mood, button style, and radius logic as the original — it's a cleaner render of the same design, not a different design.
- Pick a coherent combination and commit to it rather than mashing everything together: one theme paradigm (e.g. light / dark / bold-solid / quiet-neutral), one background character, one typographic character, one hero architecture, one section system, a small consistent set of signature components (roughly 3-5 — a range, not an exact count), and a couple of motion-implied cues (roughly 1-3). These are creative-direction choices to help avoid a generic, sampled-from-everywhere result — not a checklist to satisfy exactly.

**Using a user-supplied reference:** treat it exactly like a self-generated one for the analysis and implementation steps below — there's no need to regenerate it or "improve" on it before analyzing it, unless the user asks for creative deviation.

---

## 7. Reference-Image Analysis Method

Whether the reference was generated or supplied, treat it as a specification, not a vibe, before writing code:

- **Text** — extract exact readable copy: headline, subheadline, CTA labels, section headings, nav labels. Don't paraphrase what's legible.
- **Typography** — size and weight relationships, line count, line-wrap behavior, alignment, serif/sans character, display-vs-body contrast.
- **Spacing** — headline-to-subhead distance, text-to-button distance, card gaps, section top/bottom padding, gutters, internal padding — faithful spacing *logic*, not pixel-perfect OCR.
- **Buttons & components** — size, shape, radius, fill vs. outline, icon usage, implied hover state, primary/secondary hierarchy, card structure, dividers, shadows, borders.
- **Color** — background, panel, accent, text hierarchy, borders, shadow tint, image treatment/grade, gradient intensity. Preserve the reference's color logic rather than swapping in generic web defaults.
- **Layout & rhythm** — grid structure, section ordering, density, repeated motifs that define the design language.

If something in the reference is too small or ambiguous to extract confidently, generate (or ask for) a closer detail image rather than guessing.

**Anti-drift check (do this before shipping):** the most common failure mode here is the reference looking strong but the coded result quietly reverting to a generic template — simplified spacing, flattened typography, swapped-out distinctive sections for generic rows. Compare the shipped implementation back against the reference and confirm the page still reads as the same design, not an "inspired-by" simplification of it.

---

## 8. Anti-AI-Slop Principles

These correct well-documented LLM defaults. Treat them as strong defaults to actively design away from — override any of them when the brief genuinely calls for the pattern (e.g. a launch page legitimately needs a "BETA" badge).

**Content:**
- No generic placeholder names ("John Doe," "Sarah Chan") — use specific, realistic, locale-appropriate names.
- No generic default-icon avatars — use believable photo placeholders or intentional styling.
- No suspiciously round or suspiciously precise numbers ("99.99%," "50%" everywhere) — real data is organic and messy ("47.2%"); if a number is a mock, label it as one.
- No startup-slop brand names ("Acme," "Nexus," "NovaCore," "Quantumly," "Flowbit") — invent something that sounds like it could be real, or use the actual brand.
- No filler marketing verbs standing in for substance — "elevate," "unleash," "seamless," "revolutionize," "next-gen" — say the concrete thing instead.
- Re-read every visible string before shipping (headlines, buttons, captions, alt text, errors) for grammatically broken or "trying too hard to sound clever" copy, and rewrite plainly rather than shipping something that reads as AI filler.

**Visual:**
- No hand-rolled decorative SVG icons or illustrations by default — use an icon library (Section 4) or a real image; hand-rolled marks are acceptable only for something simple and intentional (a wordmark, a basic geometric monogram).
- No `<div>`-built fake product screenshots (fake task lists, fake terminals, fake dashboards made of styled boxes) — use a real screenshot, a generated image, an actual embedded component preview, or skip the visual.
- No broken/placeholder-looking stock links — use a real asset, a generated image, or a clearly-labeled placeholder with a note to the user about what's needed (`https://picsum.photos/seed/{descriptive-seed}/{w}/{h}` is an acceptable interim placeholder).
- A "Trusted by" logo wall uses real SVG logos (Simple Icons/devicon) or a generated monogram for invented brands — not plain styled text wordmarks — and sits below the hero, not crammed into it, with no category label printed under each logo.
- Don't stack default AI-purple/blue glow gradients everywhere as a default accent treatment; a page keeps one accent color used consistently across every section, not swapped mid-page.
- A page has one light/dark theme; sections don't randomly flip inverted mid-scroll unless that's a deliberate, single, well-executed device.

**Layout:**
- The generic "three identical cards in a row" feature block is a well-known tell — reach for a zig-zag, asymmetric grid, or a different composition when `DESIGN_VARIANCE` supports it.
- Avoid nested boxes-in-boxes-in-boxes (a bordered panel containing bordered panels containing bordered panels) — prefer open layout, whitespace, and one primary framing move.
- Vary section-layout families across a page rather than repeating the same block shape section after section; on a long page, more than two consecutive sections using the identical image+text split pattern reads as repetitive.
- Long lists (>5 items) usually need something other than a plain bulleted `<ul>` — a card grid, tabs/accordion, grouped clusters, or a horizontal scroll — especially for spec-sheet-style content.

**Copy-level micro-clutter (treat as a smell to notice, not a fixed blocklist):** decorative pseudo-technical microcopy that doesn't inform anything real — invented status pills, section-numbering eyebrows ("00 / Index," "003 · Capabilities"), atmospheric locale/weather strips unrelated to the brand, scroll-cue labels ("Scroll to explore"), and fake version footers on marketing pages — tend to read as trying to look sophisticated rather than being useful. Notice the pattern and drop it rather than matching a literal banned-phrase list.

**Punctuation:** the em dash (`—`) is a well-known stylistic tic in AI-generated copy. Default to *not* using it in generated marketing copy (prefer a period, comma, or restructured sentence) — but this is a style default, not an absolute ban; don't strip a legitimate em dash from user-authored content or a project that already uses it intentionally.

---

## 9. Redesign & Preservation Protocol

Triggered whenever the task is a redesign, not a greenfield build.

**Detect the mode first** — ask once if genuinely ambiguous: *"Should this redesign preserve the existing brand, or are we starting visually from scratch?"*
- **Preserve** — modernize without breaking the brand. Audit first, extract tokens, evolve gradually.
- **Overhaul** — new visual language, same content and information architecture.
- If the brand itself is changing, treat it as greenfield (Sections 0-8).

**Audit before touching anything:**
- Current brand tokens (colors, type stack, logo treatment, radii).
- Information architecture (page tree, primary nav, key conversion paths).
- What content is doing real work vs. filler.
- Signature patterns worth preserving vs. patterns worth retiring (broken layouts, dead links, generic stock imagery, obvious perf traps).
- The existing site's own dial reading (current variance/motion/density) — that's the actual starting point, not a fresh baseline.
- SEO baseline — ranking pages, meta titles, structured data, OG cards. This is the single highest-risk area in a redesign.

**Never change silently, without explicit approval:** URL/route structure, primary nav labels, form field names/order (breaks analytics and autofill), the brand logo/wordmark, existing legal/consent copy, or existing accessibility wins (focus states, alt text, keyboard nav, contrast) already in place. Preserve copy voice unless a rewrite was explicitly requested — visual modernization is not the same task as a content rewrite.

**Modernization levers, in priority order (stop once the brief is satisfied):**
1. Typography refresh — biggest visual lift for the least structural risk.
2. Spacing/rhythm correction.
3. Color recalibration (desaturate, unify neutrals, keep the brand accent).
4. A motion layer added to existing components, at the dial-appropriate intensity.
5. Hero/key-section recomposition.
6. Full block replacement — only when a block is genuinely unsalvageable.

**Scoping:** if information architecture, content, and SEO are all sound, prefer targeted evolution (levers 1-4) over a full rebuild — it captures most of the value at a fraction of the risk. Reserve a full redesign for genuinely structural visual debt (broken IA, no design system, broken mobile).

---

## 10. Dashboards & Product UI

Dense product interfaces are a normal target for this skill, not an exception. For dashboards, internal tools, and settings/flow-heavy SaaS UI:
- Apply Sections 5 (Accessibility & Performance) and 3 (Design System Selection) in full — these are the sections that matter most here.
- Set `VISUAL_DENSITY` high (7-9) and `DESIGN_VARIANCE`/`MOTION_INTENSITY` low (2-4) per the preset table in Section 2 — restraint is correct here, not a compromise.
- Skip Section 11 (Landing/Marketing Extras) entirely — eyebrow-frequency limits, hero line-count caps, and marquee rules are marketing-page concerns and don't apply to a settings page or an admin table.
- Reach for data-table libraries (TanStack Table, AG Grid) rather than hand-rolling dense tabular UI, and for an official design system (Carbon, Fluent, Atlaskit) when the brief matches one — these ecosystems have already solved data-density patterns and accessibility that are easy to get wrong from scratch.
- The image-first workflow (Section 6) still applies for genuinely new dashboard visual design (a new analytics view, a new settings layout); for iterating on existing product screens, use Existing UI mode (Section 1) instead.

---

## 11. Landing/Marketing Quality Extras (Opt-In)

Apply this section only for landing pages, marketing sites, and portfolios — not dashboards or product UI (Section 10 opts out of it explicitly).

- **Hero discipline:** keep the hero to a single clear focal point — headline (aim for 1-3 lines; if it's running longer, cut the copy rather than shrinking the font past readability), a concise subhead, and one primary CTA (+ optionally one secondary). Avoid stuffing the hero with a trust micro-strip, a pricing teaser, and a feature list all at once — one small supporting text element, if any, beyond the headline/subhead/CTA. A "Trusted by" logo wall belongs directly below the hero, not squeezed inside it.
- **CTA hygiene:** button labels should fit on one line at desktop; if a label wraps, shorten it rather than fighting the layout. Avoid multiple CTAs with the same intent scattered across the page under different wording ("Get in touch," "Let's talk," "Start a project" are all the same ask) — pick one label per intent and reuse it.
- **Section rhythm:** vary layout families across the page rather than repeating the same block shape (this echoes Section 8, but is worth calling out specifically for long landing pages with many sections). Bento/feature grids should have exactly as many cells as there is real content for — resize the grid rather than leaving an empty cell.
- **Micro-label restraint:** small uppercase "eyebrow" labels above section headlines are easy to overuse — if most sections have one, the page reads as templated. Use them sparingly and only where they add real information the headline doesn't already convey; the same restraint applies to decorative separators (`·`) and status dots (reserve dots for real semantic state, not decoration).
- **Quotes/testimonials:** keep quote bodies short (roughly 2-3 lines) — a landing-page quote is a snippet, not the full review. Attribute with name + role (+ company), never a bare first name.
- **Palette/typeface variety across projects:** for recognizable verticals with a well-known default look (e.g. warm beige/brass/oxblood for premium-consumer/artisan brands), it's worth deliberately checking whether you're reaching for that exact combination again out of habit — not because it's banned, but because a brand can become invisible if every project in the same vertical looks identical.

---

## 12. Quality Gates

Two tiers. Always run the Universal gate. Run the Marketing gate only when Section 11 applied.

### Universal Quality Gate (always)

- [ ] Design Read stated, dials set with reasoning (Sections 0, 2)?
- [ ] Design system chosen deliberately (official package or honestly-labeled aesthetic, Section 3)?
- [ ] Correct mode used (new design / existing UI / redesign, Section 1) — no image regeneration on a bugfix, no freeform coding on a new visual-design task with image tools available?
- [ ] Contrast passes WCAG AA everywhere, including buttons, placeholders, and focus states (Section 5)?
- [ ] Full interaction states present: default/hover/focus/active/disabled/loading/error/empty as relevant?
- [ ] `prefers-reduced-motion` honored for anything above light motion; no `window.addEventListener('scroll')` or scroll position piped into React state?
- [ ] Dark mode implemented and tested in both modes (or explicitly out of scope for this project)?
- [ ] Responsive: `min-h-[100dvh]` not `h-screen`; grid over flex-percentage math; every multi-column layout has an explicit mobile fallback?
- [ ] Core Web Vitals plausible (LCP < 2.5s, INP < 200ms, CLS < 0.1)?
- [ ] One design system per project, not mixed?
- [ ] Anti-slop pass done (Section 8): no fake names/avatars/numbers, no startup-slop brand names, no filler verbs, no hand-rolled fake screenshots, no broken placeholder links?
- [ ] If this was a redesign: URLs, nav labels, form field names, logo, and legal copy left untouched without explicit approval (Section 9)?
- [ ] If images were generated or supplied as reference: deep analysis done, anti-drift check done before shipping (Sections 6-7)?

### Marketing/Landing Quality Gate (opt-in, Section 11 only)

- [ ] Hero fits the first viewport: 1-3 line headline, one clear primary CTA, no clutter?
- [ ] No duplicate-intent CTAs across the page?
- [ ] No 3+ consecutive sections sharing the same layout family?
- [ ] Bento/feature grids have exactly as many cells as there is content?
- [ ] Eyebrow labels used sparingly, not on every section?
- [ ] Quotes are short, properly attributed?
- [ ] "Trusted by" logo wall uses real logos, sits below the hero, has no category labels under each logo?
- [ ] Palette/typeface choice deliberately considered against this vertical's overused defaults, not defaulted to on autopilot?

If a box can't be honestly ticked, the work isn't done — fix it before calling it complete.
