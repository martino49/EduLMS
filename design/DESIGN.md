# EduLMS DESIGN.md — Design System v2.0 "Tokenized Evolution"

> Plain-text design system for AI agents and developers. Every view in this
> project must consume the tokens defined here (via `public/css/design-system.css`)
> instead of hardcoded colors. Direction: **evolution** — keep the EduLMS brand
> identity (navy `#004289` + green `#35A321`) and rebuild the whole system on a
> strict token layer with **light (default) + dark** themes.
> Format follows the awesome-design-md convention (VoltAgent).

## 1. Brand & Principles

- **Brand:** EduLMS — navy `#004289` (primary identity), green `#35A321`
  (accent: success actions, sidebar active indicator, highlights).
- **Principles:**
  1. Tokens over literals — no hardcoded hex colors in views or new CSS.
  2. One surface hierarchy: canvas → surface → surface-2/3, hairline borders.
  3. Density with calm: tables and forms stay compact; whitespace comes from
     consistent spacing scale, not big paddings.
  4. Both themes are first-class: every color resolves through a token that
     flips under `[data-theme='dark']`.
  5. Bootstrap 5.1 is the skeleton; design-system.css is the skin (loaded
     last, overrides utilities via tokens).

## 2. Color Tokens

### Light (`:root`)
| Token | Value | Use |
|---|---|---|
| `--brand` | `#004289` | Brand identity |
| `--brand-dark` | `#002e5e` | Hover/pressed brand |
| `--brand-tint` | `#e8f0f9` | Brand washes, focus rings, subtle badges |
| `--brand-ui` | `#004289` | Links, primary buttons |
| `--accent` / `--accent-ui` | `#35a321` | Success actions, accent indicator |
| `--accent-tint` | `#eaf6e7` | Accent washes |
| `--canvas` | `#f1f5f9` | Page background |
| `--surface` | `#ffffff` | Cards, modals, dropdowns, sidebar usercard |
| `--surface-2` | `#f8fafc` | Table headers, inputs (subtle), hovers |
| `--surface-3` | `#eef2f7` | Chips, badges, light buttons, progress track |
| `--hairline` | `#e2e8f0` | Default borders/dividers |
| `--hairline-strong` | `#cbd5e1` | Input borders, emphasis dividers |
| `--ink` | `#1e293b` | Body text |
| `--ink-strong` | `#0f172a` | Headings |
| `--ink-muted` | `#64748b` | Secondary text |
| `--ink-subtle` | `#94a3b8` | Placeholder, meta |
| `--success/-tint/-ink` | `#198754` / `#dcfce7` / `#15803d` | Success semantic |
| `--warning/-tint/-ink` | `#ffc107` / `#fef9c3` / `#a16207` | Warning semantic |
| `--danger/-tint/-ink` | `#dc3545` / `#fee2e2` / `#b91c1c` | Danger semantic |
| `--info/-tint/-ink` | `#0dcaf0` / `#cff4fc` / `#087990` | Info semantic |

### Dark (`[data-theme='dark']`)
| Token | Value | Note |
|---|---|---|
| `--brand-ui` | `#6ea8de` | Lifted navy for links/buttons on dark |
| `--brand-tint` | `rgba(110,168,222,.14)` | Washes/focus |
| `--accent-ui` | `#57b845` | Lifted green |
| `--canvas` | `#0b1220` | Page background |
| `--surface` | `#131c2e` | Cards/modals |
| `--surface-2` | `#1a2438` | Table headers/hovers |
| `--surface-3` | `#223049` | Chips/tracks |
| `--hairline` | `#2a3a55` | Borders |
| `--hairline-strong` | `#3b4d6b` | Input borders |
| `--ink` | `#e6edf7` | Body text |
| `--ink-strong/-muted/-subtle` | `#f8fafc` / `#a5b3c6` / `#7c8aa0` | Text ramp |
| `--success/-warning/-danger/-info` | `#4ade80` / `#fbbf24` / `#f87171` / `#38bdf8` | Lifted semantics |
| `--*-tint` | same hues at ~13% alpha | Subtle badges/alerts |
| Sidebar `--sb-*` | deep-navy family | See sidebar rules below |

## 3. Typography

- **Sans (UI):** Inter — `--font-sans` (system fallback stack).
- **Display (headings, brand):** Outfit — `--font-display` (h1–h6, card titles).
- Scale (rem): display 2 / h1 1.75 / h2 1.5 / h3 1.25 / h4 1.1 / body 1 (line-height 1.6) / small .875 / caption .75.
- Weights: 400 body, 500 labels/buttons, 600 semibold, 700 headings, 800 role tags/eyebrows.
- Letter-spacing: uppercase micro-labels `0.10–0.14em`.

## 4. Geometry & Elevation

- Radii: `--radius-sm .5rem` (inputs, buttons), `--radius-md .75rem` (cards,
  dropdowns), `--radius-lg 1rem` (modals), `--radius-pill 50rem`.
- Shadows (light): `--shadow-sm` resting cards, `--shadow-md` raised/hover,
  `--shadow-lg` overlays. Dark theme uses deeper, lower-spread shadows;
  borders carry more weight than shadows.
- Spacing scale: 4/8/12/16/24/32 px (`.75rem` grid); card padding 1.25–1.5rem;
  table cells `0.75–1rem`.

## 5. Components (rules)

- **Sidebar (`.portal-sidebar`)** — 280px, `--sb-*` tokens; section labels are
  uppercase micro-captions; active item = tinted background + brand text +
  3px green inset bar (`--accent-ui`); collapsed rail 76px; off-canvas < 992px.
- **Header (`.header`, `.admin-header`)** — sticky, surface bg, hairline bottom;
  40px circular ghost actions (bell, **theme toggle** `.hb-theme`, avatar).
- **Cards** — surface bg, hairline border, `--radius-md`, `--shadow-sm`;
  header transparent with hairline bottom; families (`.dashboard-card`,
  `.fin-card`, `.stat-card`) share the same tokens.
- **Tables** — `--surface-2` uppercase muted headers, hairline row borders,
  hover = `--surface-3`; `.table-light` maps to surface-2.
- **Buttons** — primary = `--brand-ui`, success = `--accent-ui`, light =
  surface-3 chip, outlines use the same tokens; radius `--radius-sm`.
- **Badges** — subtle family (`bg-*-subtle` + `text-*`) is the standard chip;
  defined tokenized classes (Bootstrap 5.1 has none).
- **Alerts** — tint background + ink text, 1px tint border, `--radius-md`.
- **Forms** — surface bg, `--hairline-strong` border, brand focus ring
  (`0 0 0 .25rem var(--brand-tint)`).
- **Modals/Dropdowns** — surface + hairline + `--shadow-lg`, `--radius-md/lg`.
- **Theme toggle** — every authenticated header carries a `.hb-theme` button
  (`data-theme-toggle`, `onclick="themeToggle()"`); auth pages use
  `.auth-theme-fab`. Icon: moon (light) / sun (dark), synced by theme.js.

## 6. Theme Mechanics

1. Early inline script (every layout `<head>`) sets
   `<html data-theme="dark">` when localStorage says dark **or** (nothing
   stored and OS prefers dark) — before first paint, no flash.
2. `public/js/theme.js` exposes `themeToggle()`, persists the choice,
   syncs toggle icons/aria, and follows OS changes only while no explicit
   choice exists.
3. Dark corrections for Bootstrap utilities (`.text-dark`, `.bg-white`,
   `.bg-light`, `.border`, `.text-muted`, semantic text colors, btn-close)
   live in design-system.css under `[data-theme='dark']`.

## 7. Migration Rules (for agents editing views)

- NEVER write hex colors in views/inline styles — use tokens or existing
  utility classes (they are tokenized).
- NEVER add `<style>` blocks to views. All page styles live in the external
  per-portal stylesheets (`public/css/views-{admin,instructor,finance,student,
  shared}.css` — sources; `.min.css` are generated). After editing a source,
  run `npm run build:css` and commit both.
  Exceptions (inline styles allowed): `views/finance/payments/receipt.ejs`
  (standalone print page, `layout: false`) and the six layout shells.
- Inline `style="..."` attributes are only allowed with `var(--token)` values.
- View style conflicts from the old per-page blocks were resolved by majority
  during extraction; when a page needs different styling, scope it with a new
  unique class rather than redefining a shared one.
- Print stylesheet hides chrome (sidebar/header/toggles) — receipt and
  invoice prints rely on it.
- Logos are navy-on-transparent; dark theme inverts them via CSS filter until
  proper dark logo assets exist (`public/img/logo-dark.png` — TODO).
- Keep Bootstrap class names as the skeleton; only change tokens/skin.
- Test markers (ids, data-attributes, headings) must survive redesigns —
  the HTTP test suites assert on them.

## 8. Status

- v2.0 shell phase: tokens + dark theme + toggle + shell/component skin — DONE.
- v2.1 performance phase: all 52 view `<style>` blocks extracted into
  `views-{portal}.css` (tokenized, deduped, conflicts resolved by majority);
  every public CSS minified via `npm run build:css`
  (`scripts/minify-css.js`); layouts link `.min.css` only — DONE.
  CSS payload: ~113 KB → ~80 KB minified, cached across pages instead of
  re-sent inline per page view.
- Remaining polish: dark logo asset, visual QA pass over portal pages.