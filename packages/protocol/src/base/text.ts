// Characters that change how the text around them reads without being seen. A name or a note
// that is shown to someone else (a room's viewers, the lobby's visitors) never carries them:
// React and the canvas print every character as text, so markup is no threat there, but these
// still move, hide or break what is printed beside them.

/**
 * C0 and C1 controls, the line and paragraph separators (U+2028, U+2029), and the bidirectional
 * embeddings, overrides and isolates (U+202A to U+202E, U+2066 to U+2069), which reorder the text
 * after them ("Trojan Source"). The marks a right-to-left script needs (U+200E, U+200F) and the
 * joiners of emoji and of some scripts (U+200C, U+200D) are ordinary text and pass.
 */
export const HIDDEN_CONTROL = /[\p{Cc}\u{2028}\u{2029}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u;

/** `HIDDEN_CONTROL` less the tab and the line feed, which a text of several lines holds. */
export const HIDDEN_CONTROL_IN_LINES =
  /[^\P{Cc}\t\n]|[\u{2028}\u{2029}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u;

/** Whether `text` holds a `HIDDEN_CONTROL`; with `lines`, tabs and line feeds are allowed. */
export function hasHiddenControls(text: string, lines = false): boolean {
  return (lines ? HIDDEN_CONTROL_IN_LINES : HIDDEN_CONTROL).test(text);
}

/**
 * What no market symbol holds: white space, controls, format characters (the bidirectional
 * controls and zero-width ones among them), private-use code points and lone surrogates. The
 * exchanges spell their symbols without them (`BTCUSDT`, `BTC-USDT`, `xyz:NVDA`,
 * `GOLD(XAUT)USDC`, `币安人生USDT`).
 */
const NOT_IN_SYMBOL = /[\s\p{Cc}\p{Cf}\p{Co}\p{Cs}]/u;

/** Whether `symbol` is spelled as an exchange spells one: see `NOT_IN_SYMBOL`. */
export function isPlainSymbol(symbol: string): boolean {
  return !NOT_IN_SYMBOL.test(symbol);
}
