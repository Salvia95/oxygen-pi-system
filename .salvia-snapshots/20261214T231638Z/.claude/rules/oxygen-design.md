# Oxygen design standard (signature color, font, symbols)

Applies to every screen Oxygen Pi System draws: install, Tweak and the `oxy-tui` monitor, the pi extension `oxygen-pi-tui`, and the Windows Terminal profile.

## Signature color: Oxygen Sage

The sage green of the install TUI banner (`O²xyGEN`) and its accent is Oxygen's signature color; its partner is the pi purple of the banner's `PI`. The source of the values is `DARK_BG` and `LIGHT_BG` in `installer/oxy-tui/src/theme.rs`; where this table differs, `theme.rs` is right.

| Name | Use | Dark background | Light background | 256-color fallback |
| --- | --- | --- | --- | --- |
| `o2.sage` (signature) | brand mark, focus or current position, input border accent | `#A9CBA4` | `#3A6652` | 151 / 65 |
| `o2.mid` | second step of the signature (gradient, secondary accent) | `#7FA98A` | `#4C7A62` | 108 / 65 |
| `o2.shadow` | background and shadow of the signature family | `#3A5A4D` | `#A9CBA4` | 59 / 151 |
| `o2.white` | light text on the signature (the banner's `²`) | `#F1F7EE` | `#1E2E28` | 255 / 235 |
| `pi.purple` (partner) | only the `Pi` name and pi-side marks | `#A798D7` | `#7459B4` | 140 / 97 |

- Use the signature color in one or two places per screen: the brand mark (`◆` and the `Oxygen` name) and the one protagonist of that screen among focus, current position and the in-progress border.
- Never use the signature color for a state (success, warning, error, progress). States use the theme's `success`, `warning` and `error` tokens plus a symbol. Never put the signature green and the success green side by side on one line.
- Written names: `Oxygen` in `o2.sage`, `Pi` in `pi.purple` (the same pair as the banner's `OxyGEN` and `PI`).
- Signature values live in one file per screen: `theme.rs` for `oxy-tui`, `agent/extensions/oxygen-pi-tui/brand.ts` for the pi extension. Every other color follows that screen's theme.
- There is one theme, Oxygen: `config/pi-themes/oxygen.json` for pi, the `Oxygen` color scheme for Windows Terminal, the default sage palette for `oxy-tui`. The palette table is `docs/ui-unify-spec.md` §2.0. pi's `accent` is the sky blue `#7FB8D6`, not sage, so the signature stays in one or two places.
- Never draw Korean text in gray (the theme's `muted` or `dim`, `oxy-tui`'s `gray`): dark gray Korean is hard to read in mintty (`docs/tui-spec.md` §4). Gray is for borders, paths, numbers, times and code-context lines only.
- On a light background use the light column (pi: `theme.appearance`; `oxy-tui`: `OXY_TUI_THEME=light`). Without 24-bit color use the 256-color fallback. Under `NO_COLOR` drop color and keep weight and symbols.
- Screens the user already confirmed (banner, install, Tweak, Flow/Job Monitor captures) are not redrawn for this standard; a screen that is changed for another reason is brought in line then.

## Font: D2Coding 1.4.0

- The terminal font is D2Coding (Naver, OFL-1.1). The bundle carries only the regular and bold TTFs and `OFL.txt` in a `D2Coding/` folder (no ligature build, no TTC).
- Screens are designed for D2Coding: Hangul takes 2 cells; these symbols take 1 cell in D2Coding (checked against the font's width table):
  `● ○ ◆ ◇ ◐ ◓ ◑ ◒ ✓ ✗ × ! › ❯ · • … ─ │ └ ├ ╭ ╮ ╰ ╯ ▲ ▼ ◀ ▶ ▸ ← → ■ □ ▀ ▄ ▌ █ ²`
- Never use a glyph D2Coding lacks in a new screen — another font draws it and the width drifts: braille spinners `⠋⠙⠹…`, `⎿`, `⏺`, Nerd Font and powerline glyphs. Progress uses `◐ ◓ ◑ ◒`.
- A terminal may draw an East-Asian ambiguous-width glyph in 2 cells even when the font has it at 1. Confirm a new symbol is 1 cell with real mintty and Windows Terminal captures before using it.
- The existing braille spinner (`oxy-tui` `SPINNER`, `docs/tui-spec.md` §5) is checked by capture once D2Coding is applied; if it drifts, replace it with `◐ ◓ ◑ ◒` when that screen is next changed.
