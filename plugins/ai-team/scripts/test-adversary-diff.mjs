#!/usr/bin/env node
// adversary-diff.mjs の確かめ。仮のリポジトリでスクリプトを呼んで、終了コードと標準出力を見る。
// 使い方：リポジトリの根から node plugins/ai-team/scripts/test-adversary-diff.mjs
// 秘密情報のファイルには「SECRET-」で始まる印を書き、出力に出ないことを見る。依存なし。

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, 'adversary-diff.mjs');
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

// 追加の環境変数は、最後の引数にオブジェクトで渡す
function run(cwd, ...args) {
	const extraEnv = typeof args[args.length - 1] === 'object' ? args.pop() : {};
	const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...extraEnv } });

	return { status: r.status, out: r.stdout, err: r.stderr };
}

// 出力を「== 見出し ==」ごとに分ける（[外したパス, 差分, 未コミット, 未追跡]）
function sections(out) {
	return out.split(/^== .* ==$/m).slice(1);
}

const sandbox = mkdtempSync(path.join(tmpdir(), 'adversary-diff-test-'));

try {
	// ---- 仮のリポジトリ：main に元の形を置き、work で変える ----
	const repo = path.join(sandbox, 'repo');
	mkdirSync(repo);
	git(repo, 'init', '-q', '-b', 'main');
	write(repo, '.claude/ai-team.json', JSON.stringify({ secretPatterns: ['private/**', 'caps/**', 'solo/**', 'p/?.json', '**.pem'] }));
	write(repo, 'normal.txt', 'base\n');
	write(repo, 'private/token.json', 'SECRET-RENAMED-OLD\nline2\nline3\nline4\nline5\n');
	write(repo, 'tracked.env.txt', 'x\n');
	write(repo, '.env', 'SECRET-TRACKED-OLD\n');
	git(repo, 'add', '-A');
	git(repo, 'commit', '-q', '-m', 'base');
	git(repo, 'checkout', '-q', '-b', 'work');

	write(repo, 'normal.txt', 'NORMAL-COMMITTED\n');
	write(repo, 'private/key.txt', 'SECRET-PRIVATE-DIR\n');
	write(repo, 'private/鍵.json', 'SECRET-PRIVATE-JA\n');
	write(repo, 'solo', 'SECRET-SOLO-ITSELF\n');
	write(repo, 'p/鍵.json', 'SECRET-QUESTION-JA\n');
	write(repo, 'deep/dir/key.pem', 'SECRET-DEEP-PEM\n');
	write(repo, 'sub/wp-config.php', 'SECRET-WPCONFIG\n');
	write(repo, 'deep/dir/note.txt', 'NORMAL-DEEP\n');

	if (folds) {
		write(repo, 'up/.ENV.LOCAL', 'SECRET-UPPER-ENV\n');
		write(repo, 'up/WP-CONFIG.PHP', 'SECRET-UPPER-WPCONFIG\n');
		write(repo, 'CAPS/Upper.txt', 'SECRET-UPPER-PATTERN\n');
	}

	// 名前を変える（中身も少し変えて、秘密の値を消す）。git の既定では名前の変更として出る
	mkdirSync(path.join(repo, 'examples'));
	renameSync(path.join(repo, 'private', 'token.json'), path.join(repo, 'examples', 'token.json'));
	write(repo, 'examples/token.json', 'NORMAL-RENAMED-NEW\nline2\nline3\nline4\nline5\n');
	git(repo, 'add', '-A');
	git(repo, 'commit', '-q', '-m', 'work');

	// 未コミット：書き換えた秘密情報・書き換えたふつうのファイル・未追跡の秘密情報・未追跡のふつうのファイル
	write(repo, '.env', 'SECRET-TRACKED-NEW\n');
	write(repo, 'normal.txt', 'NORMAL-UNCOMMITTED\n');
	write(repo, 'private/new.txt', 'SECRET-UNTRACKED\n');
	write(repo, 'untracked/plain.txt', 'NORMAL-UNTRACKED-BODY\n');

	// 未追跡のリンク（秘密情報を指す）。Windows で権限が無くて作れなければ、確かめを飛ばす
	let linked = true;
	try {
		symlinkSync(path.join(repo, '.env'), path.join(repo, 'preview.txt'));
	} catch {
		linked = false;
	}

	// 未追跡の、リンクのフォルダ（秘密情報のフォルダを指す）の中のファイル。Windows ではジャンクション（権限なしで作れる）
	write(repo, '.kv/token.json', 'SECRET-KV\n');
	symlinkSync(path.join(repo, '.kv'), path.join(repo, 'preview'), 'junction');

	const r = run(repo, 'main');
	const [excluded = '', committed = '', uncommitted = '', untracked = ''] = sections(r.out);

	check('終了コード 0 で、見出しが4つ出る', r.status === 0 && sections(r.out).length === 4);
	check('秘密の印が、出力のどこにも出ない', !r.out.includes('SECRET-'));
	check('ふつうのファイルの差分は出る（コミット済み）', committed.includes('NORMAL-COMMITTED') && committed.includes('NORMAL-DEEP'));
	check('名前を変えた先（ふつうのファイル）は出る', committed.includes('NORMAL-RENAMED-NEW') && committed.includes('examples/token.json'));
	check('ふつうのファイルの差分は出る（未コミット）', uncommitted.includes('NORMAL-UNCOMMITTED'));
	check('未追跡のふつうのファイルは、名前だけ出る', untracked.includes('untracked/plain.txt') && !r.out.includes('NORMAL-UNTRACKED-BODY'));
	check('未追跡の秘密情報は、未追跡の一覧に出ない', !untracked.includes('private/new.txt'));

	check('リンクのフォルダを通る未追跡のファイルは、未追跡の一覧に出ない', !untracked.includes('preview'));

	if (linked) {
		check('未追跡のリンクは、未追跡の一覧に出ない', !untracked.includes('preview.txt'));
	} else {
		console.log('skip 未追跡のリンク（この環境ではリンクを作れない）');
	}

	for (const name of ['private/key.txt', 'private/鍵.json', 'private/token.json', 'private/new.txt', 'solo', 'p/鍵.json', 'deep/dir/key.pem', 'sub/wp-config.php', '.env']) {
		check(`外したパスに出る：${name}`, excluded.split('\n').includes(name));
	}

	check('ふつうのファイルは、外したパスに出ない', !excluded.includes('normal.txt') && !excluded.includes('examples/token.json'));

	if (folds) {
		for (const name of ['up/.ENV.LOCAL', 'up/WP-CONFIG.PHP', 'CAPS/Upper.txt']) {
			check(`外したパスに出る（大文字小文字の違い）：${name}`, excluded.split('\n').includes(name));
		}
	}

	// pathspec の読み方を変える環境変数があっても、外れる
	const literal = run(repo, 'main', { GIT_LITERAL_PATHSPECS: '1' });
	check('GIT_LITERAL_PATHSPECS=1 でも同じ出力', literal.status === 0 && literal.out === r.out);

	// -C で作業の根を渡す（別のフォルダから呼ぶ）
	const viaC = run(sandbox, '-C', repo, 'main');
	check('-C で渡しても同じ出力', viaC.status === 0 && viaC.out === r.out);

	// サブフォルダから呼んでも、根からの差分が出る
	const fromSub = run(path.join(repo, 'deep'), 'main');
	check('サブフォルダから呼んでも同じ出力', fromSub.status === 0 && fromSub.out === r.out);

	// ---- worktree：設定がメインのチェックアウトの根にだけある ----
	const repo2 = path.join(sandbox, 'repo2');
	mkdirSync(repo2);
	git(repo2, 'init', '-q', '-b', 'main');
	write(repo2, 'normal.txt', 'base\n');
	git(repo2, 'add', '-A');
	git(repo2, 'commit', '-q', '-m', 'base');
	// 設定はコミットしない（メインのチェックアウトの作業ツリーにだけある）
	write(repo2, '.claude/ai-team.json', JSON.stringify({ secretPatterns: ['vault/**'] }));
	const wt = path.join(sandbox, 'wt');
	git(repo2, 'worktree', 'add', '-q', '-b', 'work', wt);
	write(wt, 'vault/a.txt', 'SECRET-WORKTREE\n');
	write(wt, 'normal.txt', 'NORMAL-WORKTREE\n');
	git(wt, 'add', '-A');
	git(wt, 'commit', '-q', '-m', 'work');

	const w = run(wt, 'main');
	check('worktree：メインの根の設定でも外れる', w.status === 0 && !w.out.includes('SECRET-') && w.out.includes('NORMAL-WORKTREE') && sections(w.out)[0].includes('vault/a.txt'));

	// ---- 止まる場合 ----
	write(wt, '.claude/ai-team.json', '{ 壊れている');
	const broken = run(wt, 'main');
	check('設定ファイルが壊れている：終了コード 2 で、何も出さない', broken.status === 2 && broken.out === '');
	rmSync(path.join(wt, '.claude'), { recursive: true, force: true });

	// UTF-8 として正しくない名前（Linux だけ作れる）：外す指定が元の名前に合わないので、何も出さずに止まる
	if (process.platform === 'linux') {
		const badName = Buffer.concat([Buffer.from(`${path.join(repo2, 'vault')}${path.sep}`), Buffer.from([0x66, 0xff, 0x2e, 0x74, 0x78, 0x74])]);
		mkdirSync(path.join(repo2, 'vault'), { recursive: true });
		writeFileSync(badName, 'SECRET-BAD-UTF8\n');
		const bad = run(repo2, 'main');
		check('UTF-8 として正しくない名前：終了コード 1 で、何も出さない', bad.status === 1 && bad.out === '');
		rmSync(badName);
	}

	// 制御文字（改行）を含む名前（Windows では作れない）：一覧が割れるので、何も出さずに止まる
	if (process.platform !== 'win32') {
		write(repo2, 'one\ntwo.txt', 'NORMAL-NEWLINE\n');
		const newline = run(repo2, 'main');
		check('改行を含む名前：終了コード 1 で、何も出さない', newline.status === 1 && newline.out === '');
		rmSync(path.join(repo2, 'one\ntwo.txt'));
	}

	// 名前の頭が U+FEFF：BOM として落とさずに照らす（差分の名前の並びの先頭に来る形）
	const repo3 = path.join(sandbox, 'repo3');
	mkdirSync(repo3);
	git(repo3, 'init', '-q', '-b', 'main');
	write(repo3, '.claude/ai-team.json', JSON.stringify({ secretPatterns: ['﻿bom.txt'] }));
	git(repo3, 'add', '-A');
	git(repo3, 'commit', '-q', '-m', 'base');
	git(repo3, 'checkout', '-q', '-b', 'work');
	write(repo3, '﻿bom.txt', 'SECRET-BOM-NAME\n');
	git(repo3, 'add', '-A');
	git(repo3, 'commit', '-q', '-m', 'work');
	const bom = run(repo3, 'main');
	check('名前の頭が U+FEFF：外れる', bom.status === 0 && !bom.out.includes('SECRET-') && sections(bom.out)[0].includes('﻿bom.txt'));

	// 追跡済みのフォルダを、秘密情報のフォルダへのリンク（Windows ではジャンクション）に差し替える：未コミットの差分に、先の中身が出ない
	const repo4 = path.join(sandbox, 'repo4');
	mkdirSync(repo4);
	git(repo4, 'init', '-q', '-b', 'main');
	write(repo4, 'shots/token.json', 'base\n');
	write(repo4, 'normal.txt', 'base\n');
	git(repo4, 'add', '-A');
	git(repo4, 'commit', '-q', '-m', 'base');
	rmSync(path.join(repo4, 'shots'), { recursive: true });
	write(repo4, '.kv/token.json', 'SECRET-VIA-TRACKED-LINK\n');
	symlinkSync(path.join(repo4, '.kv'), path.join(repo4, 'shots'), 'junction');
	write(repo4, 'normal.txt', 'NORMAL-REPO4\n');
	const tracked = run(repo4, 'main');
	check('追跡済みのフォルダがリンクに差し替わっていても、先の中身は出ない', tracked.status === 0 && !tracked.out.includes('SECRET-') && tracked.out.includes('NORMAL-REPO4'));

	// diff.submodule=diff の設定があっても、サブモジュールの中の差分は出ない
	const inner = path.join(sandbox, 'inner');
	mkdirSync(inner);
	git(inner, 'init', '-q', '-b', 'main');
	write(inner, '.env', 'SECRET-SUBMODULE\n');
	git(inner, 'add', '-A', '-f');
	git(inner, 'commit', '-q', '-m', 'inner');
	git(repo3, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'mod');
	git(repo3, 'commit', '-q', '-m', 'submodule');
	git(repo3, 'config', 'diff.submodule', 'diff');
	const sub = run(repo3, 'main');
	check('サブモジュールの中の差分は出ない（diff.submodule=diff でも）', sub.status === 0 && !sub.out.includes('SECRET-') && sub.out.includes('mod'));

	const dash = run(repo, '--output=x');
	check('比べるブランチが - で始まる：終了コード 1 で、何も出さない', dash.status === 1 && dash.out === '');

	const none = run(repo);
	check('比べるブランチが無い：終了コード 1', none.status === 1 && none.out === '');

	const missing = run(repo, 'no-such-branch');
	check('比べるブランチが無い名前：終了コード 1 で、何も出さない', missing.status === 1 && missing.out === '');

	const notRepo = run(sandbox, 'main');
	check('git の作業ツリーではない：終了コード 1', notRepo.status === 1 && notRepo.out === '');
} finally {
	rmSync(sandbox, { recursive: true, force: true });
}

if (failed > 0) {
	console.log(`\n${failed} 件失敗`);
	process.exit(1);
}

console.log('\n全部通った');
