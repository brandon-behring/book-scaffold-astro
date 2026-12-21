/**
 * src/lib/inline-math.mjs — render the math in a plain string.
 *
 * A component prop such as `<Figure caption="…">` is a string: it never passes
 * through the Markdown pipeline, so `$…$` in it used to be printed as typed
 * (ssm-foundations#56). This module splits such a string into text and inline
 * math, so a component can render the math with the options the book body uses.
 *
 * The delimiters follow the body's rule (remark-math's "math text"):
 *   - a run of N dollar signs opens math, and the next run of exactly N closes it;
 *   - an opening run with no closing run is text;
 *   - `\$` outside math is a literal dollar sign, and `\\` there does not
 *     escape a dollar sign that follows it;
 *   - nothing is escaped inside math, so `\$` there ends a single-dollar span;
 *   - one space of padding is dropped from each side when both sides have one;
 *   - a code span (a run of N backticks up to the next run of exactly N) that
 *     opens outside math is text, so a dollar sign inside it delimits nothing.
 *
 * Only math is rendered. Other Markdown in the string (backticks, emphasis)
 * stays as typed: a code span is recognised only to leave it alone.
 *
 * Pure: the caller supplies `renderMath`, so this file imports no renderer and
 * a book without KaTeX can load it.
 */

/**
 * @typedef {{ type: 'text' | 'math', value: string }} InlineSegment
 */

/**
 * Split a plain string into text and inline-math segments.
 *
 * @param {string} text
 * @returns {InlineSegment[]}
 */
export function splitInlineMath(text) {
  /** @type {InlineSegment[]} */
  const segments = [];
  let pending = '';
  const flushText = () => {
    if (pending !== '') segments.push({ type: 'text', value: pending });
    pending = '';
  };

  let i = 0;
  while (i < text.length) {
    const char = text[i];

    if (char === '\\' && (text[i + 1] === '\\' || text[i + 1] === '`')) {
      // An escaped backslash or backtick: kept as typed. The pair is consumed
      // together, so its second character neither escapes what follows nor
      // opens a code span.
      pending += char + text[i + 1];
      i += 2;
      continue;
    }
    if (char === '\\' && text[i + 1] === '$') {
      pending += '$';
      i += 2;
      continue;
    }
    if (char === '`') {
      // A code span is copied as typed, delimiters included. A run of
      // backticks with no closing run is text.
      const tickLength = runLength(text, i, '`');
      const tickClose = findClosingRun(text, i + tickLength, tickLength, '`');
      const end = tickClose === -1 ? i + tickLength : tickClose + tickLength;
      pending += text.slice(i, end);
      i = end;
      continue;
    }
    if (char !== '$') {
      pending += char;
      i += 1;
      continue;
    }

    const openLength = runLength(text, i, '$');
    const contentStart = i + openLength;
    const closeStart = findClosingRun(text, contentStart, openLength, '$');
    if (closeStart === -1) {
      pending += text.slice(i, contentStart);
      i = contentStart;
      continue;
    }

    flushText();
    segments.push({ type: 'math', value: trimPadding(text.slice(contentStart, closeStart)) });
    i = closeStart + openLength;
  }

  flushText();
  return segments;
}

/** Length of the run of `mark` characters that starts at `start`. */
function runLength(text, start, mark) {
  let end = start;
  while (text[end] === mark) end += 1;
  return end - start;
}

/** Index of the next run of exactly `length` `mark` characters, or -1. */
function findClosingRun(text, from, length, mark) {
  let i = from;
  while (i < text.length) {
    if (text[i] !== mark) {
      i += 1;
      continue;
    }
    const run = runLength(text, i, mark);
    if (run === length) return i;
    i += run;
  }
  return -1;
}

/** `$ x $` is `x`; a span of spaces alone is kept. */
function trimPadding(content) {
  const padded =
    content.length >= 2 &&
    content.startsWith(' ') &&
    content.endsWith(' ') &&
    content.trim() !== '';
  return padded ? content.slice(1, -1) : content;
}

/**
 * Escape a string for use as an element's text content. The five characters
 * and their replacements are the ones Astro uses for a `{string}` expression,
 * so a string without math is printed the same by either route.
 *
 * @param {string} text
 * @returns {string}
 */
export function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Render a plain string to HTML: text is escaped, and each inline-math span is
 * passed to `renderMath`. An error from `renderMath` is rethrown with the place
 * and the whole string, so a build that stops names what to fix.
 *
 * @param {string} text
 * @param {(tex: string) => string} renderMath  returns HTML for one math span
 * @param {{ where?: string }} [options]  `where` names the place in the error
 * @returns {string}
 */
export function renderInlineMath(text, renderMath, options = {}) {
  return splitInlineMath(text)
    .map((segment) => {
      if (segment.type === 'text') return escapeHtml(segment.value);
      try {
        return renderMath(segment.value);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const where = options.where ?? 'inline math';
        throw new Error(`${where}: cannot render $${segment.value}$ — ${reason}\n  in: ${text}`, {
          cause: error,
        });
      }
    })
    .join('');
}
