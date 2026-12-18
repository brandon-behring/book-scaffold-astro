/**
 * tests/inline-math.test.mjs — node:test suite for src/lib/inline-math.mjs,
 * which turns a plain caption string into HTML: text is escaped and `$…$`
 * is rendered as math.
 *
 * Before this module a `caption="…"` string was printed as typed, so a figure
 * caption showed `$\mu_i = e^{\lambda_i \Delta}$` and unexpanded macros such
 * as `\statemat` (ssm-foundations#56).
 *
 * KaTeX here is the real package with the options the book body uses
 * (`strict: 'error'`, `trust: true`, the scaffold's macro table).
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import katex from 'katex';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkMath from 'remark-math';
import { ssmMacros } from '../dist/lib/katex-macros.mjs';
import { splitInlineMath, renderInlineMath, escapeHtml } from '../src/lib/inline-math.mjs';

const renderWith = (macros) => (tex) =>
  katex.renderToString(tex, { strict: 'error', trust: true, macros: { ...macros } });
const renderMath = renderWith(ssmMacros);

/**
 * The text a reader sees: tags dropped, and the TeX source that KaTeX keeps in
 * an `<annotation>` for assistive tools dropped with them.
 */
function visibleText(html) {
  return html
    .replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, '')
    .replace(/<[^>]+>/g, '');
}

test('splitInlineMath: separates text from $…$ math', () => {
  assert.deepEqual(splitInlineMath('via $\\mu_i$ and $\\Delta$.'), [
    { type: 'text', value: 'via ' },
    { type: 'math', value: '\\mu_i' },
    { type: 'text', value: ' and ' },
    { type: 'math', value: '\\Delta' },
    { type: 'text', value: '.' },
  ]);
});

test('splitInlineMath: a string without dollars is one text segment', () => {
  assert.deepEqual(splitInlineMath('Review catches most defects.'), [
    { type: 'text', value: 'Review catches most defects.' },
  ]);
  assert.deepEqual(splitInlineMath(''), []);
});

test('splitInlineMath: a lone dollar sign stays text', () => {
  assert.deepEqual(splitInlineMath('costs $5 today'), [
    { type: 'text', value: 'costs $5 today' },
  ]);
});

test('splitInlineMath: a backslash-escaped dollar is a literal dollar', () => {
  assert.deepEqual(splitInlineMath('from \\$5 to \\$10'), [
    { type: 'text', value: 'from $5 to $10' },
  ]);
});

test('splitInlineMath: as in the body, two unescaped dollars delimit math', () => {
  assert.deepEqual(splitInlineMath('from $5 to $10'), [
    { type: 'text', value: 'from ' },
    { type: 'math', value: '5 to ' },
    { type: 'text', value: '10' },
  ]);
});

test('splitInlineMath: a $$…$$ run closes only on a run of the same length', () => {
  assert.deepEqual(splitInlineMath('see $$a $ b$$ here'), [
    { type: 'text', value: 'see ' },
    { type: 'math', value: 'a $ b' },
    { type: 'text', value: ' here' },
  ]);
});

test('splitInlineMath: one space of padding is dropped from each side', () => {
  assert.deepEqual(splitInlineMath('$ x $'), [{ type: 'math', value: 'x' }]);
});

test('splitInlineMath: a doubled backslash does not escape the dollar after it', () => {
  assert.deepEqual(splitInlineMath('\\\\$x$'), [
    { type: 'text', value: '\\\\' },
    { type: 'math', value: 'x' },
  ]);
});

/** The inline-math spans the body's own parser finds in a string. */
test('splitInlineMath: as in the body, a code span is text and its dollars delimit nothing', () => {
  assert.deepEqual(splitInlineMath('see `$HOME` and `$PATH`'), [
    { type: 'text', value: 'see `$HOME` and `$PATH`' },
  ]);
  assert.deepEqual(splitInlineMath('``a ` $x$ `` $y$'), [
    { type: 'text', value: '``a ` $x$ `` ' },
    { type: 'math', value: 'y' },
  ]);
});

test('splitInlineMath: a backtick with no partner is text, and math after it is math', () => {
  assert.deepEqual(splitInlineMath('`a $x$'), [
    { type: 'text', value: '`a ' },
    { type: 'math', value: 'x' },
  ]);
});

test('splitInlineMath: a backtick inside math is part of the math', () => {
  assert.deepEqual(splitInlineMath('$a`b$ `c`'), [
    { type: 'math', value: 'a`b' },
    { type: 'text', value: ' `c`' },
  ]);
});

test('splitInlineMath: an escaped backtick opens no code span', () => {
  assert.deepEqual(splitInlineMath('\\`$x$\\`'), [
    { type: 'text', value: '\\`' },
    { type: 'math', value: 'x' },
    { type: 'text', value: '\\`' },
  ]);
});

test('splitInlineMath: text and math come back in the order typed', () => {
  assert.deepEqual(splitInlineMath('a $x$ b $y$ c'), [
    { type: 'text', value: 'a ' },
    { type: 'math', value: 'x' },
    { type: 'text', value: ' b ' },
    { type: 'math', value: 'y' },
    { type: 'text', value: ' c' },
  ]);
  assert.deepEqual(splitInlineMath('tight$x$fit, then \\$5 and $y$'), [
    { type: 'text', value: 'tight' },
    { type: 'math', value: 'x' },
    { type: 'text', value: 'fit, then $5 and ' },
    { type: 'math', value: 'y' },
  ]);
});

function bodyMath(text) {
  const found = [];
  const walk = (node) => {
    if (node.type === 'inlineMath') found.push(node.value);
    (node.children ?? []).forEach(walk);
  };
  walk(unified().use(remarkParse).use(remarkMath).parse(text));
  return found;
}

test('splitInlineMath: finds the same math spans as the body parser (remark-math)', () => {
  const strings = [
    'via $\\mu_i = e^{\\lambda_i \\Delta}$ and $\\Delta$.',
    'the set $\\{0.005, 0.05\\}$ of step sizes',
    'costs $5 today',
    'from \\$5 to \\$10',
    'from $5 to $10',
    'see $$a $ b$$ here',
    '$$x$$',
    '$$$x$$$',
    '$x$$y$',
    '$a$ $b$',
    'tight$x$fit',
    '$ x $',
    '$ x$',
    '$x $',
    '$ $',
    '$x',
    'x$',
    'a $$ b',
    'a \\$ b $c$ d',
    '$a \\$ b$ c$',
    '\\\\$x$',
    '`$x$`',
    'see `$HOME` and `$PATH`',
    '`a$ b$`',
    '$a`b$ `c`',
    '`a $x$',
    '``a ` $x$ `` $y$',
    '\\`$x$\\`',
    '`\\$` $z$',
    '$a `b$ c` d$',
  ];
  for (const text of strings) {
    const mine = splitInlineMath(text)
      .filter((segment) => segment.type === 'math')
      .map((segment) => segment.value);
    assert.deepEqual(mine, bodyMath(text), `math spans of ${JSON.stringify(text)}`);
  }
});

test('splitInlineMath: agrees with the body parser on every short string of its special characters', () => {
  // Every string of 1 to 6 characters over a dollar sign, a backtick, a
  // backslash, a letter and a space: 12,500 with no space at either end. A
  // string is compared when the body reads it as one paragraph, which is what
  // a caption is.
  const alphabet = ['$', '`', '\\', 'a', ' '];
  const parser = unified().use(remarkParse).use(remarkMath);
  let compared = 0;
  const visit = (text) => {
    if (text !== '' && !text.startsWith(' ') && !text.endsWith(' ')) {
      const tree = parser.parse(text);
      if (tree.children.length === 1 && tree.children[0].type === 'paragraph') {
        compared += 1;
        const mine = splitInlineMath(text)
          .filter((segment) => segment.type === 'math')
          .map((segment) => segment.value);
        assert.deepEqual(mine, bodyMath(text), `math spans of ${JSON.stringify(text)}`);
      }
    }
    if (text.length < 6) for (const char of alphabet) visit(text + char);
  };
  visit('');
  assert.ok(compared > 12000, `compared ${compared} strings`);
});

test('renderInlineMath: math becomes KaTeX output and no dollar sign is left', () => {
  const html = renderInlineMath(
    'ZOH maps eigenvalues via $\\mu_i = e^{\\lambda_i \\Delta}$.',
    renderMath,
  );
  assert.match(html, /^ZOH maps eigenvalues via <span class="katex">/);
  assert.match(html, /\.$/);
  const seen = visibleText(html);
  assert.ok(!seen.includes('$'), `dollar sign left in: ${seen}`);
  assert.ok(!seen.includes('\\'), `TeX command left in: ${seen}`);
});

test('renderInlineMath: a scaffold macro expands', () => {
  const viaMacro = renderInlineMath('$\\statemat$', renderMath);
  const direct = renderInlineMath('$\\boldsymbol{A}$', renderMath);
  assert.equal(visibleText(viaMacro), visibleText(direct));
  assert.ok(!visibleText(viaMacro).includes('statemat'));
});

test('renderInlineMath: a book macro expands', () => {
  const render = renderWith({ ...ssmMacros, '\\Var': '\\mathrm{Var}' });
  const seen = visibleText(renderInlineMath('$\\Var(X)$', render));
  assert.ok(seen.includes('Var'), seen);
  assert.ok(!seen.includes('\\'), seen);
});

test('renderInlineMath: text outside math is HTML-escaped', () => {
  assert.equal(renderInlineMath('1 < 2 & 3 > 2', renderMath), '1 &lt; 2 &amp; 3 &gt; 2');
  const html = renderInlineMath('<b>bold</b> then $x$', renderMath);
  assert.ok(html.startsWith('&lt;b&gt;bold&lt;/b&gt; then <span class="katex">'), html);
});

test('escapeHtml: escapes the five characters Astro escapes in element text', () => {
  assert.equal(escapeHtml(`"a" & 'b' <c>`), '&quot;a&quot; &amp; &#39;b&#39; &lt;c&gt;');
});

test('renderInlineMath: a string without math comes back escaped and otherwise unchanged', () => {
  assert.equal(
    renderInlineMath('Review catches most defects before publication.', renderMath),
    'Review catches most defects before publication.',
  );
});

test('renderInlineMath: invalid TeX throws, naming the place and the caption', () => {
  assert.throws(
    () =>
      renderInlineMath('Growth of $\\notamacro{x}$ over time.', renderMath, {
        where: '<Figure id="ch01:fig:growth"> caption',
      }),
    (error) => {
      assert.match(error.message, /<Figure id="ch01:fig:growth"> caption/);
      assert.match(error.message, /\\notamacro/);
      assert.match(error.message, /Growth of \$\\notamacro\{x\}\$ over time\./);
      return true;
    },
  );
});
