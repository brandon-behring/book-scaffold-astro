/**
 * defineBookConfig — thin wrapper around Astro's defineConfig that
 * composes the resolved Style chain, threads the preset through
 * `bookScaffoldIntegration`, and applies profile-conditional KaTeX wiring.
 *
 * v4.0.0 (BREAKING, closes #35 architecture work): replaces the v3.x
 * `preset:`/`profile:` top-level fields with `styles: Style[]` composition.
 * Consumers using v3 fields receive an auto-suggested migration error
 * pointing at the exact replacement (D11). See MIGRATION-v3-to-v4.md.
 *
 * See PACKAGE_DESIGN.md §4.
 */
import mdx from '@astrojs/mdx';
import preact from '@astrojs/preact';
import sitemap from '@astrojs/sitemap';
import type { AstroUserConfig } from 'astro';
import type { BookConfigOptions, KatexRenderOptions } from './types.js';
import { BOOK_PRESETS, NUMBER_STYLES, BookConfigError, resolvePreset } from './types.js';
import { bookScaffoldIntegration } from './integration.js';
import { PROFILES } from './profiles/index.js';
import { composeStyles, type Style } from './lib/define-style.js';
import { BUILTIN_STYLES } from './styles/built-in.js';
import { assertBookCorpus, CORPUS_OWNED_ROUTE_FIELDS } from './lib/corpus.js';
import { createOgCardsIntegration, normalizeOgCardsConfig } from './lib/og-cards.js';

/**
 * v4.5.0: Default portfolio backlink baked into the scaffold. Rendered in
 * the auto-injected `/` landing footer for every consumer that doesn't
 * explicitly override `portfolio` in defineBookConfig.
 *
 * Single source of truth for the brandon-behring.dev URL across all
 * consumers — update here, bump scaffold version, every consumer inherits
 * on next build. This is the intentional Brandon-specific default
 * discussed in plan §Phase 6-pre. Consumers outside the brandon-behring.dev
 * ecosystem set `portfolio: false` (no link) or pass `{ url, label }` to
 * override.
 */
export const BRANDON_PORTFOLIO_DEFAULT = {
  url: 'https://brandon-behring.dev',
  label: 'brandon-behring.dev',
} as const;

/**
 * v4.0.0 migration error (D11) — emitted when consumer code passes the v3
 * `preset:` or `profile:` field. Builds a per-value auto-suggested
 * replacement showing the exact `styles: [<preset>Style]` syntax + import line.
 */
function v3MigrationError(opts: Record<string, unknown>): BookConfigError {
  const v3Value = (opts.preset ?? opts.profile) as string | undefined;
  const v3FieldUsed = 'preset' in opts ? 'preset' : 'profile';

  // Map preset value → style export name.
  const styleExportName =
    v3Value && BOOK_PRESETS.includes(v3Value as (typeof BOOK_PRESETS)[number])
      ? `${v3Value === 'research-portfolio'
          ? 'researchPortfolio'
          : v3Value === 'course-notes'
            ? 'courseNotes'
            : v3Value}Style`
      : null;

  const knownReplacement = styleExportName
    ? `
Replace this:
  defineBookConfig({ ${v3FieldUsed}: ${JSON.stringify(v3Value)}, ... })

With this:
  import { defineBookConfig, ${styleExportName} } from '@brandon_m_behring/book-scaffold-astro';
  defineBookConfig({ styles: [${styleExportName}], ... })
`
    : `
Replace the \`${v3FieldUsed}: <value>\` field with a \`styles: [<...Style>]\` array.
The v4 toolkit exports built-in styles for each preset: academicStyle, toolsStyle,
minimalStyle, courseNotesStyle, researchPortfolioStyle.
`;

  return new BookConfigError(
    `book-scaffold-astro v4.0.0 removed the \`${v3FieldUsed}\` field on defineBookConfig.
${knownReplacement}
See https://github.com/brandon-behring/book-scaffold-astro/blob/main/package/MIGRATION-v3-to-v4.md
for the full migration guide. If you hit friction migrating, please file an issue at
https://github.com/brandon-behring/book-scaffold-astro/issues — v4 is fresh and the API
will evolve based on real friction reports.`,
  );
}

/**
 * v5.3.0 (#230): true when an Astro remark-plugin entry is remark-math.
 * Entries may be the plugin function, a `[plugin, options]` tuple, or the
 * package name. remark-math's default export is the named function
 * `remarkMath`; matching on the name rather than identity also recognizes a
 * consumer's own copy of the package.
 *
 * @example
 * isRemarkMathPlugin(remarkMath)            // true
 * isRemarkMathPlugin([remarkMath, {}])      // true
 * isRemarkMathPlugin('remark-math')         // true
 * isRemarkMathPlugin(remarkGfm)             // false
 */
function isRemarkMathPlugin(entry: unknown): boolean {
  const plugin = Array.isArray(entry) ? entry[0] : entry;
  if (typeof plugin === 'string') return plugin === 'remark-math';
  return typeof plugin === 'function' && plugin.name === 'remarkMath';
}

export async function defineBookConfig(
  opts: BookConfigOptions,
): Promise<AstroUserConfig> {
  // 0. v3 → v4 migration check (D11). Hard break per D5; no shim.
  if ('preset' in opts || 'profile' in opts) {
    throw v3MigrationError(opts as Record<string, unknown>);
  }

  // v5 (#211): fail loud for JavaScript-authored configs too. BookConfigOptions
  // must retain an Astro escape-hatch index signature, so removing the named
  // TypeScript field alone would otherwise let this obsolete key leak to Astro.
  if (Object.prototype.hasOwnProperty.call(opts, 'deploy')) {
    throw new BookConfigError(
      'book-scaffold-astro v5 removed defineBookConfig({ deploy }) because the field ' +
        'never controlled deployment. Remove it and configure wrangler.toml or your ' +
        'deployment platform directly. See https://github.com/brandon-behring/' +
        'book-scaffold-astro/blob/main/package/MIGRATION-v4-to-v5.md.',
    );
  }

  // 1. Compose the style chain. A composed preset always wins; otherwise the
  //    required resolver checks BOOK_PRESET / BOOK_PROFILE / .env (#212).
  const composed = composeStyles((opts.styles as readonly Style[] | undefined) ?? []);

  // 2. Apply top-level opts on top of composed (top-level wins for shared fields).
  const corpus = opts.corpus;
  if (corpus !== undefined) {
    assertBookCorpus(corpus);
  }
  // The shared corpus manifest is itself an explicit preset source. A Style
  // remains higher precedence so a disagreement can fail below (#80/#212).
  const profile = resolvePreset(composed.preset ?? corpus?.preset) as (typeof BOOK_PRESETS)[number];
  if (corpus !== undefined) {
    if (corpus.preset !== profile) {
      throw new BookConfigError(
        `defineBookConfig corpus preset ${JSON.stringify(corpus.preset)} does not match ` +
          `the composed Style preset ${JSON.stringify(profile)}. One preset applies to the whole corpus.`,
      );
    }
    const incompatible = CORPUS_OWNED_ROUTE_FIELDS.filter((field) =>
      Object.prototype.hasOwnProperty.call(opts, field),
    );
    if (incompatible.length > 0) {
      throw new BookConfigError(
        `Corpus mode owns ${incompatible.join(', ')}; remove the explicit ` +
          `${incompatible.length === 1 ? 'override' : 'overrides'} so injected routes and navigation agree.`,
      );
    }
    const siblingKeys = new Set(Object.keys((opts.siblingBooks as Record<string, unknown> | undefined) ?? {}));
    const duplicateOwner = corpus.books.find((book) => siblingKeys.has(book.id));
    if (duplicateOwner) {
      throw new BookConfigError(
        `Book id ${JSON.stringify(duplicateOwner.id)} exists in both corpus.books and siblingBooks. ` +
          'A key must be either local or externally deployed, never both.',
      );
    }
  }
  const numberStyle = opts.numberStyle ?? composed.numberStyle ?? 'shared';
  if (!NUMBER_STYLES.includes(numberStyle)) {
    throw new BookConfigError(
      `numberStyle must be one of ${NUMBER_STYLES.join(' | ')} (got ${JSON.stringify(numberStyle)})`,
    );
  }

  const site = opts.site ?? composed.site;
  if (!site) {
    throw new BookConfigError(
      'book-scaffold-astro v4.0.0: `site` is required. Provide it via the top-level ' +
        '`site` field in defineBookConfig OR via a Style in the `styles` array.',
    );
  }

  // Merge routes: composed style routes + top-level opts.routes (top-level wins per-key).
  const mergedRoutes = {
    ...(composed.routes ?? {}),
    ...(opts.routes ?? {}),
  };

  // Merge katexMacros: composed style macros + top-level (top-level wins per-key).
  const consumerKatexMacros = {
    ...(composed.katexMacros ?? {}),
    ...((opts.katexMacros as Record<string, string> | undefined) ?? {}),
  };

  // Extra styles + integrations: concat composed + top-level.
  const mergedExtraStyles = [
    ...(composed.extraStyles ?? []),
    ...((opts.extraStyles as readonly string[] | undefined) ?? []),
  ];
  const mergedExtraIntegrations = [
    ...(composed.extraIntegrations ?? []),
    ...((opts.extraIntegrations as readonly NonNullable<AstroUserConfig['integrations']>[number][] | undefined) ?? []),
  ];

  // mdxComponentsModule: top-level beats composed.
  const mdxComponentsModule =
    (opts.mdxComponentsModule as string | undefined) ?? composed.mdxComponentsModule;

  // markdown: composed + top-level (top-level remark/rehype concat after composed).
  const composedMarkdown = composed.markdown ?? {};
  const userMarkdown = (opts.markdown as AstroUserConfig['markdown'] | undefined) ?? {};

  // v4.26.2 (#149; style inheritance + opt-out fixed in v4.26.3): omission
  // inherits from the composed chain; an explicit top-level value (including
  // false) wins. The integration receives only the renderable object shape.
  const resolvedReleaseStatus =
    opts.releaseStatus !== undefined ? opts.releaseStatus : composed.releaseStatus;

  // 3. Profile-conditional KaTeX wiring. v3.7.1 (#51) gate: PROFILES[profile]?.katex.
  const wantsKatex = PROFILES[profile]?.katex === true;
  const remarkPlugins: NonNullable<NonNullable<AstroUserConfig['markdown']>['remarkPlugins']> = [];
  const rehypePlugins: NonNullable<NonNullable<AstroUserConfig['markdown']>['rehypePlugins']> = [];

  // One object for the body and for components: math in a string prop (a
  // `<Figure caption>`) never reaches rehype-katex, so the component renders
  // it itself with these options, read from the book-config virtual module
  // (ssm-foundations#56). Null when this config does not wire KaTeX.
  let katexOptions: KatexRenderOptions | null = null;

  if (wantsKatex) {
    const { default: remarkMath } = await import(/* @vite-ignore */ 'remark-math');
    const { default: rehypeKatex } = await import(/* @vite-ignore */ 'rehype-katex');
    const { ssmMacros } = await import('./lib/katex-macros.js');
    katexOptions = {
      strict: 'error',
      trust: true,
      macros: { ...ssmMacros, ...consumerKatexMacros },
    };
    remarkPlugins.push(remarkMath);
    rehypePlugins.push([rehypeKatex, katexOptions]);
  }

  // v4.5.0: resolve portfolio backlink. Explicit `false` disables; explicit
  // `{ url, label }` overrides; absent → BRANDON_PORTFOLIO_DEFAULT.
  const resolvedPortfolio: { url: string; label: string } | false =
    opts.portfolio === false
      ? false
      : opts.portfolio ?? BRANDON_PORTFOLIO_DEFAULT;

  // v4.6.0 (#76 Secondary): resolve sitemap filter per D7 (consumer's
  // filter REPLACES profile default; only the profile default applies
  // when consumer omits the filter entirely). `customPages` passes
  // through unchanged.
  const profileSitemapFilter = PROFILES[profile]?.sitemapFilter;
  const sitemapFilter = opts.seo?.sitemap?.filter ?? profileSitemapFilter;
  const sitemapCustomPages = opts.seo?.sitemap?.customPages;
  const sitemapOptions: Record<string, unknown> = {};
  if (sitemapFilter) sitemapOptions.filter = sitemapFilter;
  if (sitemapCustomPages) sitemapOptions.customPages = sitemapCustomPages;

  // v5.2.0 (#157): validate and freeze the build-time OG-card policy during
  // config evaluation. The nested option stays out of the runtime virtual SEO
  // payload, which intentionally exposes only ogImage + twitterHandle.
  const ogCards = normalizeOgCardsConfig(opts.seo?.ogCards);

  // v5.3.0 (#230): the book renders TeX math when remark-math is among the
  // remark plugins this config will install (profile KaTeX wiring, composed
  // styles, or the consumer's own `markdown`). Package tooling must parse
  // authored links with the same grammar, or valid `$\pi_{\text{ref}}$`
  // braces read as MDX expressions and fail validation. An explicit
  // top-level `math` wins over detection.
  if (opts.math !== undefined && typeof opts.math !== 'boolean') {
    throw new BookConfigError(
      `defineBookConfig math must be a boolean (got ${JSON.stringify(opts.math)}).`,
    );
  }
  const math =
    opts.math ??
    [
      ...remarkPlugins,
      ...(composedMarkdown.remarkPlugins ?? []),
      ...(userMarkdown.remarkPlugins ?? []),
    ].some(isRemarkMathPlugin);

  const integrations = [
    mdx(),
    preact(),
    // v4.6.0: @astrojs/sitemap default integration. Emits
    // /sitemap-index.xml + per-route sitemaps from the resolved `site:`
    // (defineBookConfig throws above if site is missing, so the URL is
    // always available to the sitemap integration here).
    sitemap(sitemapOptions),
    bookScaffoldIntegration({
      profile,
      corpus,
      numberStyle,
      math,
      katex: katexOptions,
      routes: mergedRoutes,
      mdxComponentsModule,
      extraStyles: mergedExtraStyles,
      // v4.5.0: pass landing-page data through to the integration so it can
      // be exposed to the auto-injected /index.astro via the virtual module.
      title: opts.title,
      // v4.23.0 (#135): sidebar brand subtitle.
      subtitle: opts.subtitle,
      // v4.26.2 (#149; style inheritance + opt-out fixed in v4.26.3).
      releaseStatus:
        resolvedReleaseStatus === false ? undefined : resolvedReleaseStatus,
      // v4.27.0 (#188): undefined enables the audited defaults, false opts
      // out, and an object can replace only the CSP. The integration owns
      // the build:done emission because that is where Astro's output dir is
      // known and a copied consumer public/_headers can be detected.
      securityHeaders: opts.securityHeaders,
      description: opts.description,
      portfolio: resolvedPortfolio,
      // v4.6.0: book-level author + SEO config (ogImage, twitterHandle),
      // propagated through the renamed `book-config` virtual module to
      // Base.astro + Chapter.astro. `seo.sitemap` is NOT passed through —
      // it's consumed below at config-time by the @astrojs/sitemap call.
      author: opts.author,
      seo: opts.seo
        ? { ogImage: opts.seo.ogImage, twitterHandle: opts.seo.twitterHandle }
        : undefined,
      // v4.15.0 (#109): repo/branch override; integration auto-detects when undefined.
      githubRepo: opts.githubRepo as string | undefined,
      githubBranch: opts.githubBranch as string | undefined,
      // v4.16.0 (#96), extended in #147: cross-book link registry.
      siblingBooks: opts.siblingBooks,
      // v4.17.0 (#112): per-book exam-domain taxonomy for the questions collection.
      examDomains: opts.examDomains as readonly string[] | undefined,
      // v4.26.0 (#80): book-aware nav route patterns (undefined → single-book
      // defaults). Corpus mode owns these fields, so do not manufacture own
      // properties with undefined values when handing the validated manifest
      // to the independently exported integration.
      ...(corpus
        ? {}
        : {
            chapterRoute: opts.chapterRoute as string | undefined,
            bookField: opts.bookField as string | undefined,
            apparatusRoute: opts.apparatusRoute as string | undefined,
            apparatusRoutes: opts.apparatusRoutes as readonly string[] | undefined,
          }),
    }),
    ...mergedExtraIntegrations,
    // Post-render card generation must observe the final output from every
    // consumer/style integration, so its build:done hook is installed last.
    ...(ogCards
      ? [createOgCardsIntegration({
          profile,
          corpus,
          title: opts.title,
          description: opts.description,
          staticOgImage: opts.seo?.ogImage,
          ogCards,
        })]
      : []),
  ];

  // Consumer's `markdown` spreads after the package defaults so they can
  // override fields; the remark/rehype arrays merge additively from composed
  // styles → top-level user markdown.
  const finalRemark = [
    ...remarkPlugins,
    ...(composedMarkdown.remarkPlugins ?? []),
    ...(userMarkdown.remarkPlugins ?? []),
  ];
  const finalRehype = [
    ...rehypePlugins,
    ...(composedMarkdown.rehypePlugins ?? []),
    ...(userMarkdown.rehypePlugins ?? []),
  ];

  const markdown: AstroUserConfig['markdown'] = {
    shikiConfig: {
      theme: 'css-variables',
      wrap: false,
      ...((userMarkdown.shikiConfig ?? composedMarkdown.shikiConfig) ?? {}),
    },
    ...composedMarkdown,
    ...userMarkdown,
    remarkPlugins: finalRemark,
    rehypePlugins: finalRehype,
  };

  // Strip the package-specific options out of the rest before forwarding to Astro.
  const {
    styles: _styles,
    corpus: _corpus,
    numberStyle: _numberStyle,
    site: _site,
    routes: _routes,
    mdxComponentsModule: _mdxComponentsModule,
    extraIntegrations: _extraIntegrations,
    extraStyles: _extraStyles,
    markdown: _markdown,
    katexMacros: _katexMacros,
    // v4.5.0: strip new landing-related opts so they don't leak into AstroUserConfig.
    title: _title,
    subtitle: _subtitle,
    // v4.26.2 (#149): strip the release-state banner config.
    releaseStatus: _releaseStatus,
    // v4.27.0 (#188): consumed by the scaffold integration at build:done.
    securityHeaders: _securityHeaders,
    // v5.3.0 (#230): consumed by package tooling via integration metadata.
    math: _math,
    description: _description,
    portfolio: _portfolio,
    // v4.6.0: strip new book-level SEO opts (author + seo block).
    author: _author,
    seo: _seo,
    // v4.15.0: strip repo opts so they don't leak into AstroUserConfig.
    githubRepo: _githubRepo,
    githubBranch: _githubBranch,
    // v4.16.0: strip cross-book registry.
    siblingBooks: _siblingBooks,
    // v4.17.0: strip exam-domain taxonomy.
    examDomains: _examDomains,
    // v4.26.0 (#80): strip book-aware nav route patterns.
    chapterRoute: _chapterRoute,
    bookField: _bookField,
    apparatusRoute: _apparatusRoute,
    apparatusRoutes: _apparatusRoutes,
    ...rest
  } = opts;
  void _styles;
  void _corpus;
  void _numberStyle;
  void _site;
  void _routes;
  void _mdxComponentsModule;
  void _extraIntegrations;
  void _extraStyles;
  void _markdown;
  void _katexMacros;
  void _title;
  void _subtitle;
  void _releaseStatus;
  void _securityHeaders;
  void _description;
  void _portfolio;
  void _author;
  void _seo;
  void _githubRepo;
  void _githubBranch;
  void _siblingBooks;
  void _examDomains;
  void _chapterRoute;
  void _bookField;
  void _apparatusRoute;
  void _apparatusRoutes;

  // KaTeX externals — same v3.7.1 pattern, now gated on the composed preset.
  const katexExternals = wantsKatex ? [] : ['remark-math', 'rehype-katex', 'katex'];

  // #102: @fontsource-variable/* ship as `.css` entrypoints. Vite externalizes
  // them for SSR, and Node's ESM loader can't import a `.css` → `astro dev` 500s
  // on every page (build + preview are unaffected). `ssr.noExternal` keeps them
  // in the SSR bundle. Merge (not clobber) any consumer-supplied `vite.ssr`.
  const restVite = ((rest as Record<string, unknown>).vite as Record<string, unknown> | undefined) ?? {};
  const restSsr = (restVite.ssr as Record<string, unknown> | undefined) ?? {};
  const restNoExternal = restSsr.noExternal as string | RegExp | (string | RegExp)[] | boolean | undefined;
  const noExternal =
    restNoExternal === true
      ? true
      : [
          '@fontsource-variable/roboto',
          '@fontsource-variable/source-code-pro',
          ...(Array.isArray(restNoExternal)
            ? restNoExternal
            : restNoExternal != null
              ? [restNoExternal]
              : []),
        ];

  const config: AstroUserConfig = {
    site,
    ...rest,
    integrations,
    markdown,
    vite: {
      build: {
        rollupOptions: {
          external: katexExternals,
        },
      },
      ...restVite,
      ssr: {
        ...restSsr,
        noExternal,
      },
    },
  } as AstroUserConfig;
  return config;
}
