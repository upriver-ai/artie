import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { commentsHostingConfig, hostingConfig, marker, renderPage } from '../lib/page.mjs';
import { installComments, pushPage } from '../lib/publish.mjs';

const bin = fileURLToPath(new URL('../bin/artie.mjs', import.meta.url));
const team = { repository: 'sample/team', scope: 'sample', project: 'team', url: 'https://team.example.com' };

function temp(t) {
  const folder = mkdtempSync(join(tmpdir(), 'artie-comments-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test('init refuses --comments with --public or without --create-repo', (t) => {
  const folder = temp(t);
  const pubRes = spawnSync(process.execPath, [
    bin, 'init', '--public', '--comments',
    '--repo', 'sample/public', '--scope', 'sample', '--project', 'public', '--url', 'https://public.example.com',
  ], { cwd: folder, encoding: 'utf8' });
  assert.equal(pubRes.status, 1);
  assert.match(pubRes.stderr, /only on team destinations/);

  const noCreate = spawnSync(process.execPath, [
    bin, 'init', '--comments',
    '--repo', 'sample/team', '--scope', 'sample', '--project', 'team', '--url', 'https://team.example.com',
  ], { cwd: folder, encoding: 'utf8' });
  assert.equal(noCreate.status, 1);
  assert.match(noCreate.stderr, /--create-repo/);
});

test('installComments scaffolds team repo idempotently, supports publish, and builds dist/ with widget and authors', async (t) => {
  const folder = temp(t);
  const bare = join(folder, 'remote.git');
  const working = join(folder, 'working');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  git(folder, 'init', '--bare', '--initial-branch=main', bare);
  git(folder, 'init', '--initial-branch=main', working);
  mkdirSync(join(working, 'public'));
  writeFileSync(join(working, 'public/artie-check.txt'), marker('team'));
  writeFileSync(join(working, 'vercel.json'), hostingConfig);
  git(working, 'add', '.');
  git(working, '-c', 'user.name=Artie Test', '-c', 'user.email=artie@example.com', 'commit', '-m', 'seed');
  git(working, 'push', bare, 'HEAD:main');

  const env = {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.file://${bare}.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/sample/team.git',
    GIT_AUTHOR_NAME: 'Artie Test',
    GIT_AUTHOR_EMAIL: 'artie@example.com',
    GIT_COMMITTER_NAME: 'Artie Test',
    GIT_COMMITTER_EMAIL: 'artie@example.com',
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => previous === undefined ? delete process.env[key] : (process.env[key] = previous));
  }

  const first = await installComments(team, { verifyRemote: false });
  assert.equal(first.state, 'pushed');

  // Second run is a clean no-op
  const second = await installComments(team, { verifyRemote: false });
  assert.equal(second.state, 'unchanged');

  // Publishing a page works cleanly against commentsHostingConfig
  const html = Buffer.from(renderPage(
    '<!doctype html><html><head><title>Review Doc</title></head><body><h1>Review</h1></body></html>',
    'team',
    { author: 'Alex Rivera', authorEmail: 'alex@example.com' },
  ));
  const pushed = await pushPage(team, 'team', 'review', html);
  assert.equal(pushed.state, 'pushed');

  // Verify the scaffolded content repo builds cleanly with scripts/build.mjs
  const built = join(folder, 'built');
  git(folder, 'clone', bare, built);
  assert.equal(readFileSync(join(built, 'vercel.json'), 'utf8'), commentsHostingConfig);
  assert.equal(existsSync(join(built, 'public/comments-widget.js')), true);
  assert.equal(existsSync(join(built, 'api/comments.mjs')), true);
  assert.equal(existsSync(join(built, 'api/emojis.mjs')), true);
  assert.equal(existsSync(join(built, 'api/auth/slack/callback.mjs')), true);
  assert.equal(existsSync(join(built, 'people.example.json')), true);
  const pkgVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.equal(readFileSync(join(built, '.artie-comments-version'), 'utf8'), `${pkgVersion}\n`);

  execFileSync(process.execPath, [join(built, 'scripts/build.mjs')], { cwd: built, encoding: 'utf8' });
  assert.equal(existsSync(join(built, 'dist/.artie-comments-version')), false);
  assert.equal(readFileSync(join(built, 'dist/artie-check.txt'), 'utf8'), marker('team'));
  assert.ok(readFileSync(join(built, 'dist/p/review.html'), 'utf8').includes('/comments-widget.js'));
  assert.ok(!readFileSync(join(built, 'dist/index.html'), 'utf8').includes('/comments-widget.js'));
  const authors = readFileSync(join(built, 'api/_generated/page-authors.mjs'), 'utf8');
  assert.ok(authors.includes('"/p/review"'));
  assert.ok(authors.includes('"Alex Rivera"'));

  // Symlink traversal defense: a symlinked directory or dangling .gitignore symlink must be rejected
  const outsideDir = join(folder, 'outside');
  mkdirSync(outsideDir);
  const outsideFile = join(outsideDir, 'untouched.txt');
  writeFileSync(outsideFile, 'safe');

  const evilBare = join(folder, 'evil.git');
  const evilWork = join(folder, 'evil-work');
  git(folder, 'init', '--bare', '--initial-branch=main', evilBare);
  git(folder, 'init', '--initial-branch=main', evilWork);
  mkdirSync(join(evilWork, 'public'));
  writeFileSync(join(evilWork, 'public/artie-check.txt'), marker('team'));
  writeFileSync(join(evilWork, 'vercel.json'), hostingConfig);
  symlinkSync(outsideDir, join(evilWork, 'api'));
  git(evilWork, 'add', '.');
  git(evilWork, '-c', 'user.name=Artie Test', '-c', 'user.email=artie@example.com', 'commit', '-m', 'symlink trap');
  git(evilWork, 'push', evilBare, 'HEAD:main');

  process.env.GIT_CONFIG_KEY_0 = `url.file://${evilBare}.insteadOf`;
  await assert.rejects(
    installComments(team, { verifyRemote: false }),
    /unexpected path/,
  );
  assert.equal(existsSync(join(outsideDir, 'comments.mjs')), false);
  assert.equal(readFileSync(outsideFile, 'utf8'), 'safe');
});
