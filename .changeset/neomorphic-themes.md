---
"@tesserajs/element": minor
"@tesserajs/viz": patch
"@tesserajs/react": minor
---

Built-in neomorphic light and dark themes are now the default look (soft raised panels, no borders), picked by the new `theme` attribute: `auto` (default; follows the page's dark/light class or data-theme, then the OS), `light` or `dark`. Every `--tessera-*` variable a host sets still wins. New variables: `--tessera-bg`, `--tessera-padding`, `--tessera-accent`, `--tessera-shadow-dark`, `--tessera-shadow-light`, `--tessera-raised-shadow`, `--tessera-inset-shadow`, `--tessera-control-radius`. The dashboard now paints its own background and padding; set `--tessera-bg: transparent` and `--tessera-padding: 0` for the old flush look. The React wrapper takes a `theme` prop.
