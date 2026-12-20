#!/usr/bin/env node
// review-paths-check.mjs の確かめ。仮のリポジトリでスクリプトを呼んで、終了コードと標準出力を見る。
// 使い方：リポジトリの根から node plugins/ai-team/scripts/test-review-paths-check.mjs
// OS で作れない場面は飛ばして「skip」と出す。依存なし。

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, 'review-paths-check.mjs');
const OK_MARK = 'review-paths-check: ok';
// 大文字小文字をそろえて照らす OS（共有モジュールの forMatch と同じ）
const folds = process.platform === 'win32' || process.platform === 'darwin';

let failed = 0;

function check(name, ok) {
	if (!ok) {
		failed++;
	}
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
}

function git(cwd, ...args) {
	const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' });

	if (r.status !== 0) {
		throw new Error(`git ${args.join(' ')} が失敗: ${r.stderr}`);
	}

	return r.stdout;
}

function write(root, rel, text) {
	const file = path.join(root, ...rel.split('/'));
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text, 'utf8');
}

function run(cwd, ...args) {
	const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });

	return { status: r.status, out: r.stdout, err: r.stderr };
}

const lines = (out) => out.split('\n');

// 仮のリポジトリを作る：main に元の形（ふつうのファイルだけ）を置いて、work に切り替える
function makeRepo(name, config = { secretPatterns: ['private/**', 'caps/**', 'p/?.json'] }) {
	const repo = path.join(sandbox, name);
	mkdirSync(repo);
	git(repo, 'init', '-q', '-b', 'main');

	if (config !== null) {
		write(repo, '.claude/ai-team.json', JSON.stringify(config));
	}

	write(repo, 'normal.txt', 'base\n');
	write(repo, 'assets/a.txt', 'a\n');
	write(repo, 'private/token.json', 'old\n');
	write(repo, 'private/gone.txt', 'gone\n');
	git(repo, 'add', '-A');
	git(repo, 'commit', '-q', '-m', 'base');
	git(repo, 'checkout', '-q', '-b', 'work');

	return repo;
}

function commit(repo, message = 'work') {
	git(repo, 'add', '-A');
	git(repo, 'commit', '-q', '-m', message);
}

const sandbox = mkdtempSync(path.join(tmpdir(), 'review-paths-check-test-'));

try {
	// ---- 当たらない ----
	const clean = makeRepo('clean');
	write(clean, 'normal.txt', 'changed\n');
	commit(clean);
	write(clean, 'normal.txt', 'changed again\n');
	write(clean, 'untracked/plain.txt', 'x\n');
	const ok = run(clean, '-C', clean, 'main');
	check('当たらない：終了コード 0 で、1行目が印', ok.status === 0 && lines(ok.out)[0] === OK_MARK);

	const fromElsewhere = run(sandbox, '-C', clean, 'main');
	check('別のフォルダから -C で呼んでも同じ', fromElsewhere.status === 0 && fromElsewhere.out === ok.out);

	// ---- 既定の4つ（コミット済み）----
	for (const name of ['.env', '.env.local', 'sub/.dev.vars', 'sub/wp-config.php', '.kv/token.json']) {
		const repo = makeRepo('def-' + name.replace(/[^a-z]/gi, '-'));
		write(repo, name, 'x\n');
		commit(repo);
		const r = run(repo, '-C', repo, 'main');
		check(`既定の4つに当たる（コミット済み）：${name}`, r.status === 3 && lines(r.out).includes(name) && !r.out.includes(OK_MARK));
	}

	// ---- secretPatterns のグロブ・日本語・名前の変更の元・消した名前・ステージ済み・未追跡 ----
	const glob = makeRepo('glob');
	write(glob, 'private/key.txt', 'x\n');
	commit(glob);
	const globR = run(glob, '-C', glob, 'main');
	check('secretPatterns のグロブに当たる', globR.status === 3 && lines(globR.out).includes('private/key.txt'));

	const ja = makeRepo('ja');
	write(ja, 'private/鍵 の ファイル.json', 'x\n');
	commit(ja);
	const jaR = run(ja, '-C', ja, 'main');
	check('日本語・空白の名前に当たる（引用されずに出る）', jaR.status === 3 && lines(jaR.out).includes('private/鍵 の ファイル.json'));

	const renamed = makeRepo('renamed');
	mkdirSync(path.join(renamed, 'examples'));
	renameSync(path.join(renamed, 'private', 'token.json'), path.join(renamed, 'examples', 'token.json'));
	commit(renamed);
	const renamedR = run(renamed, '-C', renamed, 'main');
	check('名前を変えた元の名前（private/token.json）に当たる', renamedR.status === 3 && lines(renamedR.out).includes('private/token.json') && !renamedR.out.includes('examples/token.json'));

	const deleted = makeRepo('deleted');
	rmSync(path.join(deleted, 'private', 'gone.txt'));
	commit(deleted);
	const deletedR = run(deleted, '-C', deleted, 'main');
	check('このブランチで消した名前（private/gone.txt）に当たる', deletedR.status === 3 && lines(deletedR.out).includes('private/gone.txt'));

	const staged = makeRepo('staged');
	write(staged, 'private/staged.txt', 'x\n');
	git(staged, 'add', 'private/staged.txt');
	const stagedR = run(staged, '-C', staged, 'main');
	check('ステージ済み（未コミット）に当たる', stagedR.status === 3 && lines(stagedR.out).includes('private/staged.txt'));

	const modified = makeRepo('modified');
	write(modified, 'private/token.json', 'new\n');
	const modifiedR = run(modified, '-C', modified, 'main');
	check('追跡済みの未コミットの書き換えに当たる', modifiedR.status === 3 && lines(modifiedR.out).includes('private/token.json'));

	const untracked = makeRepo('untracked');
	write(untracked, '.env', 'x\n');
	const untrackedR = run(untracked, '-C', untracked, 'main');
	check('未追跡に当たる', untrackedR.status === 3 && lines(untrackedR.out).includes('.env'));

	// 基準の先頭が進んだ（基準側だけの変更）とき：分かれ目からの差分には出ないが、じかの差分には出る
	const behind = makeRepo('behind');
	git(behind, 'checkout', '-q', 'main');
	write(behind, '.env', 'x\n');
	commit(behind, 'main moved');
	git(behind, 'checkout', '-q', 'work');
	const behindR = run(behind, '-C', behind, 'main');
	check('基準の先頭とじかに比べた差分（基準側だけの変更）にも当たり、添え書きが付く', behindR.status === 3 && lines(behindR.out).includes('.env（基準側だけの変更。基準を取り込めば消える）'));
	check('このブランチで足した名前には、基準側だけの添え書きを付けない', !globR.out.includes('基準側だけ') && !untrackedR.out.includes('基準側だけ'));

	// 秘密情報でない名前を消した・変えた：0 と印
	const plain = makeRepo('plain');
	rmSync(path.join(plain, 'assets', 'a.txt'));
	renameSync(path.join(plain, 'normal.txt'), path.join(plain, 'renamed.txt'));
	commit(plain);
	const plainR = run(plain, '-C', plain, 'main');
	check('秘密情報でない名前を消した・変えた：終了コード 0 で、1行目が印', plainR.status === 0 && lines(plainR.out)[0] === OK_MARK);

	// 入れ子のリポジトリ：git status が inner/ の1項目で出す。リンクではないので理由を分ける
	const nest = makeRepo('nest');
	const nestInner = path.join(nest, 'inner');
	mkdirSync(nestInner);
	git(nestInner, 'init', '-q', '-b', 'main');
	write(nestInner, 'a.txt', 'a\n');
	commit(nestInner, 'n1');
	const nestR = run(nest, '-C', nest, 'main');
	check('入れ子のリポジトリ：終了コード 4 で、入れ子のリポジトリと理由を出す（リンクとは言わない）', nestR.status === 4 && lines(nestR.out).some((l) => l.startsWith('inner/') && l.includes('入れ子のリポジトリ')) && !nestR.out.includes('リンク') && !nestR.out.includes(OK_MARK));

	// 入れ子のリポジトリの名前そのものが秘密情報に当たるなら 3
	const nestSecret = makeRepo('nest-secret');
	const nestSecretInner = path.join(nestSecret, 'private', 'repo');
	mkdirSync(nestSecretInner, { recursive: true });
	git(nestSecretInner, 'init', '-q', '-b', 'main');
	write(nestSecretInner, 'a.txt', 'a\n');
	commit(nestSecretInner, 'n1');
	const nestSecretR = run(nestSecret, '-C', nestSecret, 'main');
	check('入れ子のリポジトリの名前が秘密情報に当たる：終了コード 3', nestSecretR.status === 3 && lines(nestSecretR.out).includes('private/repo/'));

	// 分かれ目が無い（履歴がつながらない基準）：基準は解けるので「はありますか？」ではなく分かれ目の文で 1
	const orphan = makeRepo('orphan');
	git(orphan, 'checkout', '-q', '--orphan', 'unrelated');
	git(orphan, 'rm', '-rfq', '.');
	write(orphan, 'only.txt', 'x\n');
	commit(orphan, 'unrelated root');
	const orphanR = run(orphan, '-C', orphan, 'main');
	check('分かれ目が無い：終了コード 1 で、分かれ目の文が出る（印は出ない）', orphanR.status === 1 && orphanR.err.includes('分かれ目') && !orphanR.err.includes('ありますか') && !orphanR.out.includes(OK_MARK));

	// ---- サブモジュール：ignore=all でも、置き場所のパス（.env.sub）に当たる ----
	const sub = makeRepo('sub', null);
	const inner = path.join(sub, '.env.sub');
	mkdirSync(inner);
	git(inner, 'init', '-q', '-b', 'main');
	write(inner, 'a.txt', 'a\n');
	commit(inner, 's1');
	write(sub, '.gitmodules', '[submodule ".env.sub"]\n\tpath = .env.sub\n\turl = ./.env.sub\n\tignore = all\n');
	git(sub, 'add', '.gitmodules', '.env.sub');
	git(sub, 'commit', '-q', '-m', 'add submodule');
	write(inner, 'a.txt', 'b\n');
	commit(inner, 's2');
	check('サブモジュール：ignore=all が効いていて、ふつうの git status には出ない', git(sub, 'status', '--porcelain').trim() === '');
	const subR = run(sub, '-C', sub, 'main');
	check('サブモジュール：ignore=all でも、置き場所（.env.sub）に当たる', subR.status === 3 && lines(subR.out).includes('.env.sub'));

	// ---- worktree：設定がメインのチェックアウトの根にだけある ----
	const main2 = path.join(sandbox, 'main2');
	mkdirSync(main2);
	git(main2, 'init', '-q', '-b', 'main');
	write(main2, 'normal.txt', 'base\n');
	git(main2, 'add', '-A');
	git(main2, 'commit', '-q', '-m', 'base');
	// 設定はコミットしない（メインのチェックアウトの作業ツリーにだけある）
	write(main2, '.claude/ai-team.json', JSON.stringify({ secretPatterns: ['vault/**'] }));
	const wt = path.join(sandbox, 'wt');
	git(main2, 'worktree', 'add', '-q', '-b', 'work', wt);
	write(wt, 'vault/a.txt', 'x\n');
	commit(wt);
	const wtR = run(main2, '-C', wt, 'main');
	check('worktree：メインの根の設定（vault/**）でも当たる', wtR.status === 3 && lines(wtR.out).includes('vault/a.txt'));
	const mainR = run(main2, '-C', main2, 'main');
	check('worktree：メインを指すと、worktree の変更は見ない', mainR.status === 0 && lines(mainR.out)[0] === OK_MARK);

	// ---- 止まる場合 ----
	const broken = makeRepo('broken');
	write(broken, '.claude/ai-team.json', '{ 壊れている');
	const brokenR = run(broken, '-C', broken, 'main');
	check('設定ファイルが壊れている：終了コード 2 で、印が出ない', brokenR.status === 2 && !brokenR.out.includes(OK_MARK));

	const noBase = run(clean, '-C', clean);
	check('基準が無い（引数なし）：終了コード 1', noBase.status === 1 && !noBase.out.includes(OK_MARK));

	const noOrigin = run(clean, '-C', clean, 'origin/main');
	check('基準が解けない（origin が無い）：終了コード 1', noOrigin.status === 1 && !noOrigin.out.includes(OK_MARK));

	const typo = run(clean, '-C', clean, 'no-such-branch');
	check('基準の打ち間違い：終了コード 1', typo.status === 1 && !typo.out.includes(OK_MARK));

	const dash = run(clean, '-C', clean, '--output=x');
	check('- で始まる値：終了コード 1', dash.status === 1 && !dash.out.includes(OK_MARK));

	const noDir = run(clean, 'main');
	check('-C が無い：終了コード 1', noDir.status === 1 && !noDir.out.includes(OK_MARK));

	const dashDir = run(clean, '-C', '-x', 'main');
	check('-C の値が - で始まる：終了コード 1', dashDir.status === 1 && !dashDir.out.includes(OK_MARK));

	const notRepo = run(sandbox, '-C', sandbox, 'main');
	check('git の作業ツリーではない：終了コード 1', notRepo.status === 1 && !notRepo.out.includes(OK_MARK));

	// 最初のコミットの前
	const empty = path.join(sandbox, 'empty');
	mkdirSync(empty);
	git(empty, 'init', '-q', '-b', 'main');
	const emptyR = run(empty, '-C', empty, 'main');
	check('最初のコミットの前：終了コード 1', emptyR.status === 1 && !emptyR.out.includes(OK_MARK));

	// ---- リンク：先が秘密情報かは確かめられないので 4（Windows ではジャンクション）----
	const link = makeRepo('link');
	let linked = true;

	try {
		symlinkSync(path.join(link, 'assets'), path.join(link, 'shots'), 'junction');
	} catch {
		linked = false;
	}

	if (linked) {
		const linkR = run(link, '-C', link, 'main');
		check('リンクを通る名前（未追跡）：終了コード 4 で、名前を出す', linkR.status === 4 && lines(linkR.out).some((l) => l.startsWith('shots') && l.includes('リンクを通る名前')) && !linkR.out.includes(OK_MARK));

		// 秘密情報にも当たるときは 3（両方の名前を出す）
		write(link, '.env', 'x\n');
		const bothR = run(link, '-C', link, 'main');
		check('秘密情報とリンクの両方：終了コード 3 で、両方の名前を出す', bothR.status === 3 && lines(bothR.out).includes('.env') && lines(bothR.out).some((l) => l.startsWith('shots')));
	} else {
		console.log('skip リンク（この環境ではリンクを作れない）');
	}

	// ---- OS で作れる場面 ----
	if (folds) {
		const caps = makeRepo('caps');
		write(caps, 'up/.ENV.LOCAL', 'x\n');
		write(caps, 'CAPS/Upper.txt', 'x\n');
		write(caps, 'up/WP-CONFIG.PHP', 'x\n');
		commit(caps);
		const capsR = run(caps, '-C', caps, 'main');
		check('大文字の名前に当たる', capsR.status === 3 && ['up/.ENV.LOCAL', 'CAPS/Upper.txt', 'up/WP-CONFIG.PHP'].every((n) => lines(capsR.out).includes(n)));
	} else {
		console.log('skip 大文字の名前（大文字小文字を区別する OS では、そろえて照らさない）');
	}

	if (process.platform === 'linux') {
		const bad = makeRepo('bad');
		const badName = Buffer.concat([Buffer.from(`${bad}${path.sep}`), Buffer.from([0x66, 0xff, 0x2e, 0x74, 0x78, 0x74])]);
		writeFileSync(badName, 'x\n');
		const badR = run(bad, '-C', bad, 'main');
		check('UTF-8 として正しくない名前：終了コード 1 で、印が出ない', badR.status === 1 && !badR.out.includes(OK_MARK));
	} else {
		console.log('skip UTF-8 として正しくない名前（Linux だけ作れる）');
	}

	if (process.platform !== 'win32') {
		const nl = makeRepo('newline');
		write(nl, 'one\ntwo.txt', 'x\n');
		const nlR = run(nl, '-C', nl, 'main');
		check('改行を含む名前：終了コード 1 で、印が出ない', nlR.status === 1 && !nlR.out.includes(OK_MARK));
	} else {
		console.log('skip 改行を含む名前（Windows では作れない）');
	}
} finally {
	rmSync(sandbox, { recursive: true, force: true });
}

if (failed > 0) {
	console.log(`\n${failed} 件失敗`);
	process.exit(1);
}

console.log('\n全部通った');
