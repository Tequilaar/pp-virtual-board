// Dependency-free checks for CI and the manual Pages workflow. All inputs are local files or stdin.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const { GITHUB_REF, GITHUB_SHA, GITHUB_REPOSITORY, MAIN_SHA, EXPECTED_DIGEST, EXPECTED_RUN } = process.env;
const [command, root] = process.argv.slice(2);
assert.match(GITHUB_SHA ?? '', /^[a-f0-9]{40}$/, 'Expected a full commit SHA');

function select(pages) {
  assert.equal(GITHUB_REF, 'refs/heads/main', 'Only main can deploy');
  assert.equal(MAIN_SHA, GITHUB_SHA, 'The main branch has moved');
  assert.ok(GITHUB_REPOSITORY);
  // The caller queries ci.yml without a success filter. A newer failed or unfinished run vetoes release.
  const runs = pages.flatMap((page) => page.workflow_runs).filter((run) =>
    run.head_sha === GITHUB_SHA && run.head_branch === 'main' &&
    run.head_repository?.full_name === GITHUB_REPOSITORY &&
    (run.event === 'push' || run.event === 'workflow_dispatch'));
  const latest = runs.sort((a, b) => b.run_number - a.run_number)[0];
  assert.ok(latest, 'No eligible main CI run for this commit');
  assert.ok(latest.status === 'completed' && latest.conclusion === 'success', 'Latest CI has not passed');
  for (const n of [latest.id, latest.run_number, latest.run_attempt]) assert.ok(Number.isSafeInteger(n) && n > 0);
  const key = latest.id + '-' + latest.run_attempt;
  if (EXPECTED_RUN !== undefined) assert.equal(key, EXPECTED_RUN, 'CI changed during approval');
  console.log('run_id=' + latest.id);
  console.log('attempt=' + latest.run_attempt);
  console.log('run_key=' + key);
}

function digest() {
  const info = JSON.parse(readFileSync(join(root, 'version.json'), 'utf8'));
  assert.equal(info.commit, GITHUB_SHA, 'Wrong site commit');
  assert.equal(info.dirty, false, 'A release must come from a clean checkout');
  assert.equal(info.appVersion, JSON.parse(readFileSync('package.json', 'utf8')).version);
  assert.match(info.buildDate, /^\d{4}-\d{2}-\d{2}$/);
  const entries = [];
  function visit(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir + entry.name;
      if (entry.isDirectory()) visit(path + '/');
      else {
        assert.ok(entry.isFile(), 'Unexpected link or special file in site');
        const bytes = readFileSync(join(root, path));
        assert.ok(bytes.length, 'Empty site file ' + path);
        entries.push([path, createHash('sha256').update(bytes).digest('hex')]);
      }
    }
  }
  visit('');
  const files = entries.map(([path]) => path);
  for (const name of ['index.html', 'version.json', 'LICENSES.txt']) assert.ok(files.includes(name), 'Missing ' + name);
  assert.ok(files.some((path) => /^assets\/view3d-.*\.js$/.test(path)), 'Missing 3D chunk');
  // Include paths and bytes, ignoring OS-dependent traversal order, permissions and timestamps.
  const manifest = entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
}

if (command === 'select') select(JSON.parse(readFileSync(0, 'utf8')));
else if (command === 'digest') console.log(digest());
else if (command === 'verify') {
  assert.match(EXPECTED_DIGEST ?? '', /^[a-f0-9]{64}$/, 'Missing or invalid site digest');
  assert.equal(digest(), EXPECTED_DIGEST, 'Site differs from the accepted files');
} else throw new Error('Expected select, digest or verify');
