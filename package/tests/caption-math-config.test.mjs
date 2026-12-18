/**
 * tests/caption-math-config.test.mjs — the KaTeX options a component needs to
 * render math in a string prop (a `<Figure caption>`) reach it through the
 * `virtual:book-scaffold/book-config` module, and they are the options the
 * book body is rendered with (ssm-foundations#56).
 *
 * Tests import from dist/ since node:test can't load TS. Run after build.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defineBookConfig, academicStyle, minimalStyle } from '../dist/index.mjs';

/** The object a component gets from `virtual:book-scaffold/book-config`. */
async function virtualBookConfig(astroConfig) {
  const scaffold = astroConfig.integrations.find(({ name }) => name === 'book-scaffold-astro');
  let injectedConfig;
  await scaffold.hooks['astro:config:setup']({
    injectScript() {},
    injectRoute() {},
    updateConfig(value) { injectedConfig = value; },
    config: { root: new URL('../', import.meta.url) },
  });
  const plugin = injectedConfig.vite.plugins.find(
    ({ name }) => name === 'book-scaffold:book-config',
  );
  const source = plugin.load(plugin.resolveId('virtual:book-scaffold/book-config'));
  return JSON.parse(source.slice('export default '.length, -1));
}

/** The options the body's rehype-katex plugin was given, or undefined. */
function bodyKatexOptions(astroConfig) {
  const entry = astroConfig.markdown.rehypePlugins.find(
    (plugin) => Array.isArray(plugin) && plugin[1] && 'macros' in plugin[1],
  );
  return entry?.[1];
}

test('ssm-foundations#56: a math book exposes the body KaTeX options to components', async () => {
  const astroConfig = await defineBookConfig({
    site: 'https://example.test',
    title: 'Fixture',
    styles: [academicStyle],
    katexMacros: { '\\Var': '\\mathrm{Var}', '\\stepsize': '\\tau' },
  });
  const { katex } = await virtualBookConfig(astroConfig);

  assert.equal(katex.strict, 'error');
  assert.equal(katex.trust, true);
  assert.equal(katex.macros['\\statemat'], '\\boldsymbol{A}', 'scaffold macro present');
  assert.equal(katex.macros['\\Var'], '\\mathrm{Var}', 'book macro present');
  assert.equal(katex.macros['\\stepsize'], '\\tau', 'the book wins on a shared name');

  const body = bodyKatexOptions(astroConfig);
  assert.ok(body, 'the body is rendered by rehype-katex with a macro table');
  assert.deepEqual(katex, JSON.parse(JSON.stringify(body)), 'components and body share one set of options');
});

test('ssm-foundations#56: a book the scaffold renders no math for exposes none', async () => {
  const astroConfig = await defineBookConfig({
    site: 'https://example.test',
    title: 'Fixture',
    styles: [minimalStyle],
  });
  const config = await virtualBookConfig(astroConfig);

  assert.ok('katex' in config, 'the field is always present');
  assert.equal(config.katex, null);
  assert.equal(bodyKatexOptions(astroConfig), undefined);
});
