/**
 * tests/figure-caption-math.test.mjs — build-level coverage for math in a
 * `<Figure caption="…">` (ssm-foundations#56).
 *
 * Each test writes a small consumer under the workspace, runs `astro build`
 * and reads the page it produced:
 *   - in a book the scaffold renders math for, the caption's `$…$` is KaTeX
 *     output, with the scaffold's and the book's macros expanded;
 *   - in a book it renders no math for, the caption is printed as typed;
 *   - invalid TeX in a caption stops the build and names the figure.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(packageRoot, '..');
const astro = join(repoRoot, 'node_modules', '.bin', 'astro');

const routesOff = {
  references: false,
  search: false,
  print: false,
  chapters: false,
  convergence: false,
  landing: false,
  frontmatter: false,
  tips: false,
  exercises: false,
  practiceExam: false,
  glossary: false,
  answers: false,
  flashcards: false,
};

/**
 * Write a one-page consumer whose page is an MDX file, the place an author
 * writes a caption, and return its root.
 */
async function writeConsumer(sandbox, { style, preset, configExtra = '', figures }) {
  const root = join(sandbox, 'consumer');
  await mkdir(join(root, 'src', 'pages'), { recursive: true });
  await mkdir(join(root, 'src', 'content'), { recursive: true });
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'figure-caption-fixture',
      private: true,
      type: 'module',
      dependencies: {
        '@brandon_m_behring/book-scaffold-astro': '*',
        '@astrojs/mdx': '^5.0.3',
        '@astrojs/preact': '^5.1.1',
        astro: '^6.1.7',
        preact: '^10.29.1',
      },
    }, null, 2),
  );
  await writeFile(
    join(root, 'src', 'content.config.ts'),
    `import { defineBookSchemas } from '@brandon_m_behring/book-scaffold-astro/schemas';
export const collections = defineBookSchemas({ preset: '${preset}' }).collections;
`,
  );
  await writeFile(
    join(root, 'astro.config.mjs'),
    `import { defineBookConfig, ${style} } from '@brandon_m_behring/book-scaffold-astro';
export default await defineBookConfig({
  styles: [${style}],
  site: 'https://example.test/',
  outDir: './dist',
  routes: ${JSON.stringify(routesOff)},
  ${configExtra}
});
`,
  );
  await writeFile(
    join(root, 'src', 'pages', 'figures.mdx'),
    `import Figure from '@brandon_m_behring/book-scaffold-astro/components/Figure.astro';
import MarginFigure from '@brandon_m_behring/book-scaffold-astro/components/MarginFigure.astro';

${figures}
`,
  );
  return root;
}

function build(root) {
  return execFileAsync(astro, ['build'], {
    cwd: root,
    env: { ...process.env },
    maxBuffer: 8 * 1024 * 1024,
  });
}

/** The inner HTML of the figcaption of the figure with this id. */
function captionOf(html, id) {
  const figure = html.match(new RegExp(`<figure[^>]*id="${id}"[\\s\\S]*?</figure>`));
  assert.ok(figure, `no <figure id="${id}"> in the page`);
  const caption = figure[0].match(/<figcaption[^>]*>([\s\S]*?)<\/figcaption>/);
  assert.ok(caption, `<figure id="${id}"> has no figcaption`);
  return caption[1];
}

/**
 * The text a reader sees: tags dropped, and the TeX source that KaTeX keeps in
 * an `<annotation>` for assistive tools dropped with them.
 */
function visibleText(html) {
  return html
    .replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, '')
    .replace(/<[^>]+>/g, '');
}

const FIGURES = String.raw`
<Figure id="fig-math" src="/figures/a.png" alt="A" caption="ZOH maps eigenvalues via $\mu_i = e^{\lambda_i \stepsize}$; see $\Var(X)$." />

<Figure id="fig-plain" src="/figures/b.png" alt="B" caption="Review catches most defects & costs < 1 hour." />

<MarginFigure id="fig-margin" src="/figures/c.png" alt="C" caption="The dynamics matrix $\statemat$." />

<Figure id="fig-quotes" src="/figures/d.png" alt="D" caption="It's the 'slow' regime, say &quot;stiff&quot;." />
`;

// What Astro prints for the caption of fig-quotes when the scaffold renders no
// math. A math book must print the same bytes for a caption without math.
const QUOTES_AS_ASTRO_PRINTS = 'It&#39;s the &#39;slow&#39; regime, say &quot;stiff&quot;.';

test('ssm-foundations#56: a math book renders the math of a figure caption', async () => {
  const sandbox = await mkdtemp(join(packageRoot, '.test-figure-caption-'));
  try {
    const root = await writeConsumer(sandbox, {
      style: 'academicStyle',
      preset: 'academic',
      configExtra: String.raw`katexMacros: { '\\Var': '\\mathrm{Var}' },`,
      figures: FIGURES,
    });
    await build(root);
    const html = await readFile(join(root, 'dist', 'figures', 'index.html'), 'utf8');

    const math = captionOf(html, 'fig-math');
    assert.match(math, /class="katex"/, 'the caption holds KaTeX output');
    const seen = visibleText(math);
    assert.ok(!seen.includes('$'), `dollar sign left in: ${seen}`);
    assert.ok(!seen.includes('\\'), `TeX command left in: ${seen}`);
    assert.ok(seen.startsWith('ZOH maps eigenvalues via '), seen);
    assert.ok(seen.includes('Δ'), `the scaffold macro \\stepsize expands to Δ: ${seen}`);
    assert.ok(seen.includes('Var'), `the book macro \\Var expands: ${seen}`);

    const plain = captionOf(html, 'fig-plain');
    assert.equal(plain, 'Review catches most defects &amp; costs &lt; 1 hour.');

    assert.equal(captionOf(html, 'fig-quotes'), QUOTES_AS_ASTRO_PRINTS);

    const margin = captionOf(html, 'fig-margin');
    assert.match(margin, /class="katex"/, 'MarginFigure renders through Figure');
    assert.ok(!visibleText(margin).includes('statemat'), visibleText(margin));
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('ssm-foundations#56: a book without scaffold math prints the caption as typed', async () => {
  const sandbox = await mkdtemp(join(packageRoot, '.test-figure-caption-'));
  try {
    const root = await writeConsumer(sandbox, {
      style: 'minimalStyle',
      preset: 'minimal',
      figures: String.raw`<Figure id="fig-money" src="/figures/a.png" alt="A" caption="From $5 to $10 & more." />

<Figure id="fig-quotes" src="/figures/d.png" alt="D" caption="It's the 'slow' regime, say &quot;stiff&quot;." />`,
    });
    await build(root);
    const html = await readFile(join(root, 'dist', 'figures', 'index.html'), 'utf8');

    assert.equal(captionOf(html, 'fig-money'), 'From $5 to $10 &amp; more.');
    assert.equal(captionOf(html, 'fig-quotes'), QUOTES_AS_ASTRO_PRINTS);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('ssm-foundations#56: invalid TeX in a caption stops the build and names the figure', async () => {
  const sandbox = await mkdtemp(join(packageRoot, '.test-figure-caption-'));
  try {
    const root = await writeConsumer(sandbox, {
      style: 'academicStyle',
      preset: 'academic',
      figures: String.raw`<Figure id="fig-bad" src="/figures/a.png" alt="A" caption="Growth of $\notamacro{x}$ over time." />`,
    });
    await assert.rejects(build(root), (error) => {
      const output = `${error.stdout ?? ''}\n${error.stderr ?? ''}`;
      assert.match(output, /<Figure id="fig-bad"> caption/);
      assert.match(output, /\\notamacro/);
      return true;
    });
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});
