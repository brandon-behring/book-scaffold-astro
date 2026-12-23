/**
 * tests/build-bib.test.mjs — node:test suite for scripts/build-bib.mjs.
 *
 * Covers both pipelines the script drives:
 *   - BibTeX → src/data/references.json (graceful empty when no .bib).
 *   - sources/manifest.yaml → src/data/sources.json (v4.10.0, #85) — the
 *     fix that makes the tools-profile /references page non-empty. Absent
 *     manifest must emit NO sources.json (academic/minimal stay clean).
 *
 * Runs the script in a temp cwd (like build-labels.test.mjs). Zero external
 * deps beyond node:test.
 * Run: node --test tests/build-bib.test.mjs
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from 'node:fs';
import { execSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(__dirname, '..', 'scripts', 'build-bib.mjs');
const MANIFEST_FIXTURE = resolve(__dirname, 'fixtures', 'sources', 'manifest.yaml');

/** Run build-bib in a temp cwd; optionally seed sources/manifest.yaml and bibliography.bib. */
function runInTempDir({ withManifest, bib } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'book-scaffold-bib-'));
  try {
    if (bib) writeFileSync(join(tmp, 'bibliography.bib'), bib);
    if (withManifest) {
      const sdir = join(tmp, 'sources');
      mkdirSync(sdir, { recursive: true });
      copyFileSync(MANIFEST_FIXTURE, join(sdir, 'manifest.yaml'));
    }
    execSync(`node ${SCRIPT}`, { cwd: tmp, stdio: 'pipe' });
    const refs = JSON.parse(
      readFileSync(join(tmp, 'src', 'data', 'references.json'), 'utf8'),
    );
    const sourcesPath = join(tmp, 'src', 'data', 'sources.json');
    const sources = existsSync(sourcesPath)
      ? JSON.parse(readFileSync(sourcesPath, 'utf8'))
      : null;
    return { refs, sources };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test('build-bib: no .bib → empty references.json (no crash)', () => {
  const { refs } = runInTempDir({ withManifest: false });
  assert.deepEqual(refs, {});
});

test('#250: an entry of references.json holds nothing of the other entries', () => {
  const { refs } = runInTempDir({
    bib: [
      '@article{alpha2024, author = {Alpha, Ada}, title = {First Title}, year = {2024}}',
      '@article{beta2025, author = {Beta, Ben}, title = {Second Title}, year = {2025}}',
    ].join('\n\n'),
  });
  assert.deepEqual(Object.keys(refs), ['alpha2024', 'beta2025']);
  assert.equal(refs.alpha2024.title, 'First Title');
  assert.equal(refs.alpha2024.author[0].family, 'Alpha');
  assert.equal(refs.beta2025.issued['date-parts'][0][0], 2025);
  assert.doesNotMatch(JSON.stringify(refs.alpha2024), /beta2025|Second Title/);
  assert.doesNotMatch(JSON.stringify(refs.beta2025), /alpha2024|First Title/);
});

test('build-bib: no manifest → no sources.json emitted (academic/minimal stay clean)', () => {
  const { sources } = runInTempDir({ withManifest: false });
  assert.equal(sources, null);
});

test('build-bib: manifest present → sources.json with ids + fields preserved', () => {
  const { sources } = runInTempDir({ withManifest: true });
  assert.ok(Array.isArray(sources), 'sources.json should be an array');
  assert.equal(sources.length, 2);
  assert.deepEqual(
    sources.map((s) => s.id),
    ['alpha-source', 'beta-source'],
  );
  const alpha = sources.find((s) => s.id === 'alpha-source');
  assert.equal(alpha.tier, 'T1-official');
  assert.equal(alpha.url, 'https://example.com/alpha');
  assert.equal(alpha.tool, 'claude-code');
});

test('build-bib: manifest present, no .bib → references.json still empty (independent pipelines)', () => {
  const { refs } = runInTempDir({ withManifest: true });
  assert.deepEqual(refs, {});
});

test('#186: BOOK_BIB_PATH process env wins over the project-root .env value', () => {
  const root = mkdtempSync(join(tmpdir(), 'book-scaffold-bib-'));
  try {
    mkdirSync(join(root, 'bib'), { recursive: true });
    writeFileSync(join(root, '.env'), 'BOOK_BIB_PATH=bib/dotenv.bib\n');
    writeFileSync(
      join(root, 'bib', 'dotenv.bib'),
      '@article{fromDotenv, title={Dotenv}, year={2026}}\n',
    );
    writeFileSync(
      join(root, 'bib', 'process.bib'),
      '@article{fromProcess, title={Process}, year={2026}}\n',
    );
    const result = spawnSync(process.execPath, [SCRIPT], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, BOOK_BIB_PATH: 'bib/process.bib' },
    });
    assert.equal(result.status, 0, result.stderr);
    const references = JSON.parse(
      readFileSync(join(root, 'src', 'data', 'references.json'), 'utf8'),
    );
    assert.deepEqual(Object.keys(references), ['fromProcess']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
