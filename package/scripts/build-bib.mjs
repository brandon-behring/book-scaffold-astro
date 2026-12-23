#!/usr/bin/env node
/**
 * scripts/build-bib.mjs — Bibliography + source-manifest pipeline.
 *
 * Reads bibliography.bib at scaffold root (BibTeX), parses via @citation-js,
 * emits src/data/references.json keyed by bibkey. The .bib path is
 * overridable via BOOK_BIB_PATH env var for books that keep their .bib
 * elsewhere (e.g. a shared `guides/shared/references.bib` outside the
 * Astro project — the post_transformers pattern).
 *
 * v4.10.0 (#85): ALSO reads sources/manifest.yaml (tools-profile sources,
 * cited inline via <Citation src>) and emits src/data/sources.json so the
 * auto-injected /references page can surface them. The two steps are
 * independent — a tools book with a manifest and no .bib still gets a
 * populated /references.
 *
 * Run on `prebuild` so every Astro build sees fresh bibliography data.
 * Idempotent: re-running with no .bib change produces a byte-identical
 * output (modulo timestamp, which we omit).
 *
 * Output shape:
 *   {
 *     "gu2024mamba": {
 *       "id": "gu2024mamba",
 *       "type": "article-journal",
 *       "title": "...",
 *       "author": [{ "family": "Gu", "given": "Albert" }, ...],
 *       "issued": { "date-parts": [[2024, 1]] },
 *       ...
 *     },
 *     ...
 *   }
 *
 * Build fails (non-zero exit) on:
 *   - references.bib not readable
 *   - duplicate bibkeys (citation-js silently overwrites; we surface)
 *   - parse errors on any entry (citation-js continues; we fail)
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readEnvFile } from './read-env.mjs';
import { loadResolvedBookConfig } from './resolve-book-config.mjs';
import { mergeCorpusArtifact, resolveBookSelection } from './corpus-tooling.mjs';

// --help / -h: non-mutating (closes #14).
const USAGE = `Usage: book-scaffold build-bib

Bibliography + source-manifest pipeline. Reads bibliography.bib (or
BOOK_BIB_PATH if set) -> src/data/references.json (BibTeX via @citation-js),
AND sources/manifest.yaml -> src/data/sources.json (tools-profile sources for
the /references page). Either input may be absent.

Env:
  BOOK_BIB_PATH      Override path to .bib file (process env wins, then root
                     .env; default: ./bibliography.bib).

Options:
  --book <id>        In corpus mode, rebuild only one registered book.
  --help, -h         Print this message and exit (non-mutating).
`;

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(USAGE);
  process.exit(0);
}
import { Cite } from '@citation-js/core';
import '@citation-js/plugin-bibtex';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = process.cwd();
const dotenv = readEnvFile(PROJECT_ROOT);

// Default: bibliography.bib at scaffold root.
// Override via BOOK_BIB_PATH=path/to/your.bib (absolute or relative to cwd).
const configuredBibPath = process.env.BOOK_BIB_PATH ?? dotenv.BOOK_BIB_PATH;
const BIB_PATH = configuredBibPath
  ? resolve(PROJECT_ROOT, configuredBibPath)
  : resolve(PROJECT_ROOT, 'bibliography.bib');
const OUT_PATH = resolve(PROJECT_ROOT, 'src/data/references.json');
const SOURCES_PATH = resolve(PROJECT_ROOT, 'sources/manifest.yaml');
const SOURCES_OUT = resolve(PROJECT_ROOT, 'src/data/sources.json');
let DIAGNOSTIC_SCOPE = null;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function buildReferences(selection) {
  // Graceful skip when the .bib file is absent (minimal/tools profile, or
  // an academic book that hasn't authored citations yet). Emits an empty
  // references.json so consumers can still `import refs from '...'`.
  let bibText;
  try {
    bibText = await readFile(BIB_PATH, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      bibText = null;
    } else {
      throw err;
    }
  }
  // v4.0.0 (closes #54): strip `%`-comment lines before passing to citation-js.
  // The plugin-bibtex lexer doesn't honor BibTeX's %-line-comment semantics —
  // any `@TYPE` token inside a commented block is consumed as an entry start,
  // then fails at the first real entry below. This caused 4 hotfix releases
  // in v3.6.1→v3.6.4 chasing the same parse quirk; the pre-pass eliminates the
  // entire class of bug.
  //
  // BibTeX's real comment grammar is "% at the start of a line (after optional
  // whitespace) to end of line". Mid-line `%` (e.g., `note = {50% confidence}`)
  // is NOT a comment and is preserved.
  const data = bibText === null
    ? []
    : new Cite(
        bibText
          .split(/\r?\n/)
          .map((line) => (line.trimStart().startsWith('%') ? '' : line))
          .join('\n'),
      ).data;

  // Detect duplicates the way biber would (citation-js silently
  // overwrites the earlier entry, which is the opposite of what we want).
  const seen = new Set();
  const dupes = [];
  for (const entry of data) {
    if (seen.has(entry.id)) dupes.push(entry.id);
    seen.add(entry.id);
  }
  if (dupes.length > 0) {
    const prefix = selection.corpus ? '[book:corpus] ' : '';
    console.error(`${prefix}build-bib: ${dupes.length} duplicate bibkeys:`);
    for (const id of dupes) console.error(`${prefix}build-bib:   - ${id}`);
    process.exit(1);
  }

  // citation-js records in `_graph` how it read each entry, and that record
  // holds the text of the whole .bib file. Copied into every entry, it makes
  // the file grow with the square of the number of entries (#250). Nothing
  // reads it.
  const byKey = Object.fromEntries(
    data.map(({ _graph, ...entry }) => [entry.id, entry]),
  );

  if (selection.corpus) {
    DIAGNOSTIC_SCOPE = 'corpus';
  }
  const output = selection.corpus
    ? await mergeCorpusArtifact({
        path: OUT_PATH,
        corpus: selection.corpus,
        requestedBook: selection.requestedBook,
        values: new Map(selection.books.map((book) => [book.id, byKey])),
        emptyValue: () => ({}),
        artifact: 'src/data/references.json',
        validateValue: isRecord,
      })
    : byKey;
  await mkdir(dirname(OUT_PATH), { recursive: true });
  await writeFile(OUT_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');

  if (selection.corpus) {
    for (const book of selection.books) {
      console.log(
        `[book:${book.id}] build-bib: ${data.length} entries -> ` +
          OUT_PATH.replace(PROJECT_ROOT + '/', ''),
      );
    }
    console.log(
      `[book:corpus] build-bib: ${data.length * selection.books.length} namespaced entries ` +
        `across ${selection.books.length} book${selection.books.length === 1 ? '' : 's'} -> ` +
        OUT_PATH.replace(PROJECT_ROOT + '/', ''),
    );
  } else if (bibText === null) {
    console.log(
      `build-bib: ${BIB_PATH.replace(PROJECT_ROOT + '/', '')} not found — ` +
        `emitting empty references.json (no citations to process).`,
    );
  } else {
    console.log(
      `build-bib: ${data.length} entries -> ${OUT_PATH.replace(PROJECT_ROOT + '/', '')}`,
    );
  }
}

// v4.10.0 (closes #85): tools-profile books keep their sources in
// sources/manifest.yaml (cited inline via <Citation src="id" />); the BibTeX
// path above never sees them, so the auto-injected /references page rendered
// blank. Emit those sources to src/data/sources.json so references.astro can
// surface them via the same defensive import.meta.glob it uses for
// references.json. Absent manifest -> no file written (academic/minimal books
// degrade to empty, exactly like a missing .bib). YAML is lazy-imported so the
// --help / no-manifest paths stay dependency-free.
async function buildSources(selection) {
  let yamlText;
  try {
    yamlText = await readFile(SOURCES_PATH, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      // A corpus artifact must be a complete, deterministic envelope. Clear
      // stale source data when the shared manifest disappears; legacy
      // single-book mode retains its historical no-file/no-write behavior.
      if (!selection.corpus) return;
      yamlText = null;
    } else {
      throw err;
    }
  }

  const { parse } = await import('yaml');
  const parsed = yamlText === null ? null : parse(yamlText);
  // The manifest is a YAML array of source objects. Keep only well-formed
  // entries (a string `id` is the citation key + the /references anchor target).
  // A blank or comments-only manifest parses to null/undefined/[].
  const sources = Array.isArray(parsed)
    ? parsed.filter((s) => s && typeof s.id === 'string')
    : [];

  const output = selection.corpus
    ? await mergeCorpusArtifact({
        path: SOURCES_OUT,
        corpus: selection.corpus,
        requestedBook: selection.requestedBook,
        values: new Map(selection.books.map((book) => [book.id, sources])),
        emptyValue: () => [],
        artifact: 'src/data/sources.json',
        validateValue: Array.isArray,
      })
    : sources;
  await mkdir(dirname(SOURCES_OUT), { recursive: true });
  await writeFile(SOURCES_OUT, JSON.stringify(output, null, 2) + '\n', 'utf8');
  if (selection.corpus) {
    for (const book of selection.books) {
      console.log(
        `[book:${book.id}] build-bib: ${sources.length} ` +
          `source${sources.length === 1 ? '' : 's'} -> ` +
          SOURCES_OUT.replace(PROJECT_ROOT + '/', ''),
      );
    }
    console.log(
      `[book:corpus] build-bib: ${sources.length * selection.books.length} namespaced ` +
        `source${sources.length * selection.books.length === 1 ? '' : 's'} across ` +
        `${selection.books.length} book${selection.books.length === 1 ? '' : 's'} -> ` +
        SOURCES_OUT.replace(PROJECT_ROOT + '/', ''),
    );
  } else {
    console.log(
      `build-bib: ${sources.length} source${sources.length === 1 ? '' : 's'} -> ` +
        `${SOURCES_OUT.replace(PROJECT_ROOT + '/', '')}`,
    );
  }
}

async function main() {
  const toolingConfig = await loadResolvedBookConfig(PROJECT_ROOT);
  if (toolingConfig.corpus) DIAGNOSTIC_SCOPE = 'corpus';
  const selection = resolveBookSelection(toolingConfig, process.argv.slice(2), 'build-bib');
  await buildReferences(selection);
  await buildSources(selection);
}

main().catch((err) => {
  const message = String(err?.message ?? err);
  const prefix = DIAGNOSTIC_SCOPE ? `[book:${DIAGNOSTIC_SCOPE}] ` : '';
  console.error(
    message.startsWith('[book:') ? message : `${prefix}build-bib: failed: ${message}`,
  );
  process.exit(1);
});
