# Papier Pivoine poll app: standing rules

## Fonts (Camélia's rule, Dec 6, 2026): Atelier Fleur only, on every page, poll and screen
- The only font family is Atelier Fleur (Fenotype), self-hosted from her MyFonts webfont licence: `fonts/*.woff2`, declared once in `css/fonts.css` (every page links it). Never add another font, a Google Fonts or other font-host link, or the desktop `.otf` files (never upload, link or convert them).
- Faces loaded: Regular 400, Italic 400, Bold 700, and "Atelier Fleur Script" Bold 700. Don't load Bold Italic or Script Regular unless she asks. `font-synthesis: none`. Preload Regular and Italic.
- Georgia is only the fallback, and draws the narrow and no-break spaces: wrap every U+202F / U+00A0 in `<span class="nb">` (the font's own U+202F is wider than a word space). French spacing before ? ! : ; and inside « », plus « 18 h », « 14,95 € »; curly ’.
- Styles: titles Regular 40 px (32 px mobile), one word may be Italic in #C8645A; questions Regular 23 px; answers, body and fields Regular 20 px, line height 1.45; small text, hints and footer Regular 16 px #6E6259; placeholders #6E6259; tag capsule Italic 16 px; buttons Bold 22 px, cream #F5EFE6 on #C8645A; signature « Camélia » Script Bold 32 px #C8645A.
- Script only for that signature (at most one short aside). Never a title, question, sentence or button in Script. Never turn on `ss01`.
- The « Papier Pivoine » wordmark is the PNG `assets/papier-pivoine-wordmark-peony.png`, never live text.
- If something seems to need another font, ask her first.
- Not covered by the webfont licence: e-mails (Kit). `tools/poll-links.html` makes e-mail HTML and keeps e-mail-safe fonts.
