/** Offline coverage of the exact CLI used by CI and Pages. No network, tokens or local Git required. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { version } from '../package.json';

const sha = 'a'.repeat(40);
const env = { GITHUB_REF: 'refs/heads/main', GITHUB_SHA: sha, GITHUB_REPOSITORY: 'example/board', MAIN_SHA: sha };
function cli(args: string[], input = '', extra: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, ['tools/release.mjs', ...args], {
    input, encoding: 'utf8', env: { ...env, ...extra },
  });
  if (result.error) throw result.error;
  return { status: result.status, out: result.stdout.trim(), err: result.stderr };
}
const run = {
  id: 400, run_number: 4, run_attempt: 2, head_branch: 'main', head_sha: sha,
  head_repository: { full_name: 'example/board' }, event: 'push', status: 'completed', conclusion: 'success',
};
function select(runs: object[], extra?: Record<string, string>) {
  return cli(['select'], JSON.stringify(runs.map((r) => ({ workflow_runs: [r] }))), extra);
}

describe('manual release gate', () => {
  it('selects by run number across pages and records the exact attempt', () => {
    const result = select([run, { ...run, event: 'workflow_dispatch', id: 501, run_number: 5 }]);
    expect(result).toMatchObject({ status: 0, out: 'run_id=501\nattempt=2\nrun_key=501-2' });
    expect(select([run], { EXPECTED_RUN: '400-2' }).status).toBe(0);
  });
  for (const [status, conclusion] of [['completed', 'failure'], ['completed', 'cancelled'], ['in_progress', null], ['queued', null]]) {
    it(`blocks an earlier success when the latest result is ${conclusion ?? status}`, () => {
      const result = select([run, { ...run, id: 501, run_number: 5, status, conclusion }]);
      expect(result.status).toBe(1);
      expect(result.err).toContain('Latest CI has not passed');
      expect(result.out).toBe('');
    });
  }
  it('does not accept PRs, forks, other commits or other branches as proof', () => {
    const ineligible = [{ event: 'pull_request' }, { head_repository: { full_name: 'fork/board' } },
      { head_sha: 'b'.repeat(40) }, { head_branch: 'topic' }];
    expect(select(ineligible.map((patch) => ({ ...run, ...patch }))).status).toBe(1);
    expect(select([]).status).toBe(1);
  });
  it('rejects a different branch, moved main, changed run or changed attempt', () => {
    expect(select([run], { GITHUB_REF: 'refs/heads/topic' }).status).toBe(1);
    expect(select([run], { MAIN_SHA: 'b'.repeat(40) }).status).toBe(1);
    expect(select([run], { EXPECTED_RUN: '399-2' }).status).toBe(1);
    expect(select([run], { EXPECTED_RUN: '400-1' }).status).toBe(1);
  });
});

describe('browser-tested artifact', () => {
  const site = (root: string, commit = sha, dirty = false) => {
    mkdirSync(join(root, 'assets'), { recursive: true });
    writeFileSync(join(root, 'assets/view3d-demo.js'), 'sample');
    writeFileSync(join(root, 'index.html'), 'test');
    writeFileSync(join(root, 'LICENSES.txt'), 'test');
    writeFileSync(join(root, 'version.json'), JSON.stringify({ commit, dirty, appVersion: version, buildDate: '2026-01-01' }));
  };
  it('verifies names and contents after transfer, including lazy chunks and unexpected files', ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), 'board-site-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    site(root);
    const digest = cli(['digest', root]);
    expect(digest.status, digest.err).toBe(0);
    expect(digest.out).toMatch(/^[a-f0-9]{64}$/);
    const verify = () => cli(['verify', root], '', { EXPECTED_DIGEST: digest.out });
    expect(verify().status).toBe(0);
    expect(cli(['verify', root]).status).toBe(1);
    const chunk = join(root, 'assets/view3d-demo.js');
    writeFileSync(chunk, 'changed');
    expect(verify().status).toBe(1);
    writeFileSync(chunk, 'sample');
    renameSync(chunk, join(root, 'assets/view3d-other.js'));
    expect(verify().status).toBe(1);
    site(root);
    expect(verify().status).toBe(1); // the renamed copy remains
  });
  it('rejects the wrong revision, dirty checkout or incomplete site before acceptance', ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), 'board-site-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    site(root, 'b'.repeat(40));
    expect(cli(['digest', root]).status).toBe(1);
    site(root, sha, true);
    expect(cli(['digest', root]).status).toBe(1);
    site(root);
    rmSync(join(root, 'LICENSES.txt'));
    expect(cli(['digest', root]).status).toBe(1);
  });
});
