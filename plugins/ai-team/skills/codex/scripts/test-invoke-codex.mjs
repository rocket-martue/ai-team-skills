// test-invoke-codex.mjs
// invoke-codex.mjs の review の前の秘密情報の確かめを、偽物の codex だけで確かめる。Windows・Mac・Linux で動く（#100）。
// 本物の健さん（codex）は呼ばない。依存なし（Node.js の標準モジュールだけ）。
//
// 使い方（リポジトリの根から）:
//   node plugins/ai-team/skills/codex/scripts/test-invoke-codex.mjs（プラグインを入れたリポジトリでは、プラグインの skills/codex/scripts/ の下）
//
// 終了コード: 0 = すべて通った / 1 = 1つでも落ちた

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const wrapper = path.join(here, 'invoke-codex.mjs');
// 前の呼び方を残すための中継（Windows だけで確かめる）
const wrapperPs1 = path.join(here, 'invoke-codex.ps1');
const isWindows = process.platform === 'win32';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-invoke-codex-'));
const fakeDir = path.join(root, 'fake-bin');
fs.mkdirSync(fakeDir);
// 利用者のグローバルな除外（core.excludesFile）に左右されないよう、空のファイルを指す
const emptyExcludes = path.join(root, 'empty-excludes');
fs.writeFileSync(emptyExcludes, '');
// 子プロセスの TEMP・TMP をここに向ける（ラッパーの一時ファイルが本物の %TEMP% に残らないようにし、消し忘れも確かめるため）
const tempDir = path.join(root, 'tmp');
fs.mkdirSync(tempDir);

// ---- 偽物の codex（呼ばれたら、-o の次の値のファイルに返事を書いて、印のファイル（受け取った引数）を書き、終了コード 0 で終わる） ----
// 返事は FAKE_CODEX_REPLY（無ければ fake reply）。本体は JS で、npm で入れたときと同じ置き場所に置く
// （Windows のラッパーは、シム（codex.cmd）の隣の node_modules/@openai/codex/bin/codex.js を node で起動するため）
const fakeJs = path.join(fakeDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
fs.mkdirSync(path.dirname(fakeJs), { recursive: true });
fs.writeFileSync(fakeJs, [
	"const fs = require('fs');",
	'const args = process.argv.slice(2);',
	// -Container は、この PC の codex の版を聞く（印は書かない。健さんを呼んだことにはしない）
	"if (args[0] === '--version') { process.stdout.write('codex-cli 0.0.1\\n'); process.exit(0); }",
	"const i = args.indexOf('-o');",
	"if (i >= 0 && i + 1 < args.length) fs.writeFileSync(args[i + 1], process.env.FAKE_CODEX_REPLY || 'fake reply');",
	"fs.writeFileSync(process.env.FAKE_CODEX_MARK, ['called', ...args].join(' '));",
	// 引数を配列のままでも残す（空白を含むパスでも、要素ごとに比べられるように）
	"fs.writeFileSync(process.env.FAKE_CODEX_MARK + '.json', JSON.stringify(args));",
	// 返事のファイルを置くディレクトリ（ラッパーの一時ディレクトリ）の権限を、印の隣に書く（Mac・Linux で持ち主だけかを見るため）
	"if (i >= 0 && i + 1 < args.length) fs.writeFileSync(process.env.FAKE_CODEX_MARK + '.dirmode', (fs.statSync(require('path').dirname(args[i + 1])).mode & 0o777).toString(8));",
	'process.exit(0);',
	'',
].join('\n'));
// 本体を CommonJS として読ませる（偽物の置き場所の上の package.json に左右されないように）
fs.writeFileSync(path.join(path.dirname(fakeJs), 'package.json'), '{"type":"commonjs"}\n');
if (isWindows) {
	// npm のシムの形。ラッパーはこれを起動せず、隣の codex.js を node で起動する
	fs.writeFileSync(path.join(fakeDir, 'codex.cmd'), `@"${process.execPath}" "%~dp0\node_modules\@openai\codex\bin\codex.js" %*\r\n`);
} else {
	// 実行できる codex（改行は LF。CRLF だと shebang が壊れる）
	const shim = path.join(fakeDir, 'codex');
	fs.writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${fakeJs}" "$@"\n`);
	fs.chmodSync(shim, 0o755);
}

// ---- 子プロセスの環境（今の PATH・PATHEXT・GIT_ を引き継がず、作り直す） ----
function findGitDir() {
	// where の出力は CP932 のことがあるので使わず、PATH を自分で分けて git を探す
	const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH');
	const name = isWindows ? 'git.exe' : 'git';
	for (const dir of (process.env[pathKey] || '').split(path.delimiter)) {
		if (dir.trim() === '') continue;
		if (fs.existsSync(path.join(dir, name))) return dir;
	}
	throw new Error('git が見つかりません');
}
// git の場所は最初に1回だけ求める。見つからなければ一時ディレクトリを消して落ちる
let gitDir;
try {
	gitDir = findGitDir();
} catch (e) {
	console.error(String(e.message));
	fs.rmSync(root, { recursive: true, force: true });
	process.exit(1);
}
const sysRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
const psDir = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0');
const psExe = path.join(psDir, 'powershell.exe');

function buildEnv(mark) {
	const env = {};
	for (const [k, v] of Object.entries(process.env)) {
		if (/^GIT_/i.test(k)) continue;
		if (/^(PATH|PATHEXT)$/i.test(k)) continue;
		env[k] = v;
	}
	if (isWindows) {
		env.PATH = [fakeDir, gitDir, path.dirname(process.execPath), path.join(sysRoot, 'System32'), psDir].join(';');
		env.PATHEXT = '.COM;.EXE;.BAT;.CMD;.PS1';
	} else {
		env.PATH = [fakeDir, gitDir, path.dirname(process.execPath), '/usr/bin', '/bin'].join(':');
	}
	// 利用者の diff.renames の設定に左右されないよう、環境変数で固定する
	env.GIT_CONFIG_COUNT = '2';
	env.GIT_CONFIG_KEY_0 = 'diff.renames';
	env.GIT_CONFIG_VALUE_0 = 'true';
	env.GIT_CONFIG_KEY_1 = 'core.excludesFile';
	env.GIT_CONFIG_VALUE_1 = emptyExcludes;
	env.FAKE_CODEX_MARK = mark;
	// 一時ディレクトリの向け先は OS で違う（Windows は TEMP・TMP、Mac・Linux は TMPDIR）。全部向ける
	env.TEMP = tempDir;
	env.TMP = tempDir;
	env.TMPDIR = tempDir;
	return env;
}

let total = 0;
let passed = 0;
function report(name, ok, detail = '') {
	total++;
	if (ok) passed++;
	console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${ok ? '' : ' ' + detail}`);
}

function finish() {
	fs.rmSync(root, { recursive: true, force: true });
	console.log(`${passed}/${total} 通った`);
	process.exit(passed === total && total > 0 ? 0 : 1);
}

let caseNo = 0;
function makeRepo(rel = '') {
	caseNo++;
	const repo = path.join(root, rel || `repo-${caseNo}`);
	const mark = path.join(root, `mark-${caseNo}.txt`);
	fs.mkdirSync(repo, { recursive: true });
	const env = buildEnv(mark);
	const git = (...args) => {
		const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: repo, env, encoding: 'utf8' });
		if (r.status !== 0) throw new Error(`git ${args.join(' ')} が失敗: ${r.stderr}`);
		return r.stdout;
	};
	const write = (rel, text = 'x\n') => {
		const full = path.join(repo, rel);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, text);
	};
	git('init', '-q', '-b', 'main');
	write('README.md', 'readme\n');
	return { repo, mark, env, git, write };
}

function commitAll(git, msg) {
	git('add', '-A');
	git('commit', '-q', '-m', msg);
}

// consult の頼みの文
const promptFile = path.join(root, 'prompt-consult.md');
// 頼みの文の頭は「ガネーシャから」か「メジェドから」で始める決まり（無いとラッパーが止める）
fs.writeFileSync(promptFile, 'ガネーシャから\n相談です\n');

// workDir：作業の根（省略時は ctx.repo）。worktree から呼ぶときに指す
// ラッパー（invoke-codex.mjs）を今の node で呼ぶ
function runNode(wrapperPath, args, opts) {
	return spawnSync(process.execPath, [wrapperPath, ...args], { encoding: 'utf8', ...opts });
}

function runWrapper(ctx, base, mode = 'review', workDir = ctx.repo, wrapperPath = wrapper) {
	const args = ['-Mode', mode, '-WorkingDirectory', workDir];
	if (mode === 'consult') args.push('-PromptFile', promptFile);
	if (base) args.push('-Base', base);
	const r = runNode(wrapperPath, args, { cwd: workDir, env: ctx.env });
	return { code: r.status, stderr: r.stderr || '', stdout: r.stdout || '', called: fs.existsSync(ctx.mark) };
}

// ---- 最初の確かめ：子プロセスの PATH で、ラッパーが選ぶ codex が偽物か ----
// ラッパー（invoke-codex.mjs の findCodex）と同じ見方で PATH を前から探す。存在だけでなく「使えるか」まで見る
// （ラッパーは、隣に codex.js の無いシム（Windows）や実行できない codex（Mac・Linux。noexec の一時ディレクトリなど）を飛ばして
// 後ろを探す。node のフォルダに本物の codex があると、そこに届くため）
{
	const env = buildEnv(path.join(root, 'mark-probe.txt'));
	const usable = (dir) => {
		if (isWindows) {
			if (fs.existsSync(path.join(dir, 'codex.exe'))) return true;
			const shim = ['codex.cmd', 'codex.ps1', 'codex'].some((n) => fs.existsSync(path.join(dir, n)));
			return shim && fs.existsSync(path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'));
		}
		try {
			fs.accessSync(path.join(dir, 'codex'), fs.constants.X_OK);
			return fs.statSync(path.join(dir, 'codex')).isFile();
		} catch {
			return false;
		}
	};
	// 場所の比べ方はラッパーの sameLocation と同じ（大文字小文字は Windows だけそろえる）
	const sameDir = (a, b) => (isWindows ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
	const first = env.PATH.split(path.delimiter).find((dir) => dir.trim() !== '' && usable(dir)) || null;
	if (first === null || !sameDir(first, fakeDir)) {
		console.error(`ラッパーが選ぶ codex が偽物ではありません（${first}）。本物に届くかもしれないので、ラッパーを呼ばずに落とします。`);
		fs.rmSync(root, { recursive: true, force: true });
		process.exit(1);
	}
}

// 止まる：偽物の印が無く、ラッパーが期待の言葉で止まる
function expectStop(name, setup, { base = '', word = '秘密情報', mode = 'review' } = {}) {
	try {
		const ctx = makeRepo();
		setup(ctx);
		const r = runWrapper(ctx, base, mode);
		const ok = !r.called && r.code !== 0 && r.stderr.includes(word);
		report(`止まる: ${name}`, ok, `(called=${r.called} code=${r.code} stderr=${r.stderr.trim().slice(0, 200)})`);
	} catch (e) {
		report(`止まる: ${name}`, false, String(e.message));
	}
}

// 止まらない：偽物の印がある（健さんを呼ぶところまで進んだ）
function expectPass(name, setup, { base = '', mode = 'review' } = {}) {
	try {
		const ctx = makeRepo();
		setup(ctx);
		const r = runWrapper(ctx, base, mode);
		report(`止まらない: ${name}`, r.called, `(code=${r.code} stderr=${r.stderr.trim().slice(0, 200)})`);
	} catch (e) {
		report(`止まらない: ${name}`, false, String(e.message));
	}
}

const envBody = Array.from({ length: 20 }, (_, i) => `KEY_${i}=value${i}`).join('\n') + '\n';

// 名前に `\` を含む未追跡の秘密情報（Linux・Mac では `.env\local` は1つの名前で、.env* に当たる。#107）。Windows は名前に `\` を使えないので飛ばす
if (isWindows) {
	console.log('SKIP: 名前に \\ を含む未追跡の .env\\local（Windows は名前に \\ を使えない）');
} else {
	const bsName = '.env' + String.fromCharCode(92) + 'local';
	expectStop('名前に \\ を含む未追跡の秘密情報（.env\\local）', ({ git, write }) => {
		commitAll(git, 'init');
		write(bsName, 'S=1\n');
	});
}

// ---- 止まる 9つ ----
expectStop('未追跡の .dev.vars', ({ git, write }) => {
	commitAll(git, 'init');
	write('.dev.vars', 'S=1\n');
});

expectStop('ステージした .dev.vars', ({ git, write }) => {
	commitAll(git, 'init');
	write('.dev.vars', 'S=1\n');
	git('add', '.dev.vars');
});

expectStop('追跡していて書き換えた wp-config.php（ステージしていない）', ({ git, write }) => {
	write('wp-config.php', '<?php // a\n');
	commitAll(git, 'init');
	write('wp-config.php', '<?php // b\n');
});

expectStop('名前を変えて、新しい名前が秘密情報（git mv a.txt .env）', ({ git, write }) => {
	write('a.txt', envBody);
	commitAll(git, 'init');
	git('mv', 'a.txt', '.env');
});

expectStop('名前を変えて、元の名前が秘密情報（git mv .env a.txt）', ({ git, write }) => {
	write('.env', envBody);
	commitAll(git, 'init');
	git('mv', '.env', 'a.txt');
});

expectStop('-Base で、基準ブランチの後のコミットで .kv/x を足した', ({ git, write }) => {
	commitAll(git, 'init');
	git('checkout', '-q', '-b', 'feature');
	write('.kv/x', 'v\n');
	commitAll(git, 'add kv');
}, { base: 'main' });

expectStop('-Base で、基準ブランチの後のコミットで .env を env.example に名前を変えた', (ctx) => {
	const { git, write, repo, env } = ctx;
	write('.env', envBody);
	commitAll(git, 'init');
	git('checkout', '-q', '-b', 'feature');
	git('mv', '.env', 'env.example');
	write('env.example', envBody.replace('KEY_3=value3', 'KEY_3=changed'));
	commitAll(git, 'rename');
	// git が名前の変更（R）と読んでいることを先に確かめる（--no-renames の付け忘れを見分けるため）
	const r = spawnSync('git', ['diff', '-M', '--name-status', 'main...HEAD'], { cwd: repo, env, encoding: 'utf8' });
	if (!/^R/.test((r.stdout || '').trim())) throw new Error(`git が R と読んでいません: ${r.stdout}`);
}, { base: 'main' });

expectStop('-Base で、差分は秘密情報でないが、未コミットの .dev.vars をステージした', ({ git, write }) => {
	commitAll(git, 'init');
	git('checkout', '-q', '-b', 'feature');
	write('ok.txt', 'ok\n');
	commitAll(git, 'ok');
	write('.dev.vars', 'S=1\n');
	git('add', '.dev.vars');
}, { base: 'main' });

expectStop('-Base で、無い基準ブランチ', ({ git }) => {
	commitAll(git, 'init');
}, { base: 'no-such-branch', word: 'git diff が失敗' });

// サブモジュール（#60）：ignore=all の設定があっても、サブモジュールの変更のパスを照らす。
// 置き場所を秘密情報に当たる名前（.env.sub）にして、変更が拾われれば止まることで確かめる
function addIgnoredSubmodule(ctx) {
	const { git, repo, env } = ctx;
	// git submodule（シェルのスクリプト）も、ローカルの git clone も、テストの絞った PATH では動かない。
	// そこで、置き場所の中で直接 git init し、親から git add して、サブモジュールの参照（gitlink）と .gitmodules を作る
	const inner = path.join(repo, '.env.sub');
	fs.mkdirSync(inner, { recursive: true });
	const ig = (...args) => {
		const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: inner, env, encoding: 'utf8' });
		if (r.status !== 0) throw new Error(`git ${args.join(' ')} が失敗: ${r.stderr}`);
	};
	ig('init', '-q', '-b', 'main');
	fs.writeFileSync(path.join(inner, 'a.txt'), 'a\n');
	ig('add', '-A');
	ig('commit', '-q', '-m', 's1');
	fs.writeFileSync(path.join(repo, '.gitmodules'), '[submodule ".env.sub"]\n\tpath = .env.sub\n\turl = ./.env.sub\n\tignore = all\n');
	git('add', '.gitmodules', '.env.sub');
	git('commit', '-q', '-m', 'add submodule');
	// サブモジュールの中で1つコミットを進める（親から見ると、サブモジュールの参照の変更）
	fs.writeFileSync(path.join(inner, 'a.txt'), 'b\n');
	ig('commit', '-q', '-am', 's2');
	// ignore=all が効いていて、ふつうの git status には出ないことを先に確かめる（直しの前の漏れを再現しているか）
	const r = spawnSync('git', ['status', '--porcelain'], { cwd: repo, env, encoding: 'utf8' });
	if ((r.stdout || '').trim() !== '') throw new Error(`ignore=all が効いていません: ${r.stdout}`);
}

expectStop('サブモジュール：ignore=all でも、未コミットのサブモジュールの変更（.env.sub）を照らす', (ctx) => {
	commitAll(ctx.git, 'init');
	addIgnoredSubmodule(ctx);
}, { word: '.env.sub' });

expectStop('サブモジュール：-Base で、ignore=all でも、コミットしたサブモジュールの更新（.env.sub）を照らす', (ctx) => {
	const { git } = ctx;
	commitAll(git, 'init');
	addIgnoredSubmodule(ctx);
	// サブモジュールを足したところを基準にし、その後のコミットで参照だけを進める
	git('branch', 'base-point');
	git('checkout', '-q', '-b', 'feature');
	git('add', '--force', '.env.sub');
	git('commit', '-q', '-m', 'bump submodule');
}, { base: 'base-point', word: '.env.sub' });

// ---- 止まらない 3つ ----
expectPass('作業ツリーがきれい', ({ git }) => {
	commitAll(git, 'init');
});

expectPass('秘密情報でないファイル（空白と日本語のパス）を未追跡・ステージ・書き換え', ({ git, write }) => {
	write('メモ 一覧.txt', 'a\n');
	commitAll(git, 'init');
	write('メモ 一覧.txt', 'b\n');
	write('新しい 資料.txt', 'c\n');
	git('add', '新しい 資料.txt');
	write('未追跡 ファイル.txt', 'd\n');
});

expectPass('-Base で、基準ブランチの後のコミットが秘密情報でないファイルだけ', ({ git, write }) => {
	commitAll(git, 'init');
	git('checkout', '-q', '-b', 'feature');
	write('docs/説明 書.md', 'doc\n');
	commitAll(git, 'doc');
}, { base: 'main' });

// ---- 設定ファイル（.claude/ai-team.json・repo-files/claude/ai-team.json）。判定は共有モジュール（ガードと同じ）に任せている ----
const j = (obj) => JSON.stringify(obj);
const wrangler = j({ secretPatterns: ['**/.wrangler/**'] });

expectStop('設定: .wrangler/ の未追跡のファイル', ({ git, write }) => {
	write('.claude/ai-team.json', wrangler);
	commitAll(git, 'init');
	write('.wrangler/state.json', 's\n');
});

expectStop('設定: sub/.wrangler/x の未追跡のファイル', ({ git, write }) => {
	write('.claude/ai-team.json', wrangler);
	commitAll(git, 'init');
	write('sub/.wrangler/x', 's\n');
});

expectStop('設定: 日本語のパス（.wrangler/日本語.json）は止まり、止まった文に化けずに出る', ({ git, write }) => {
	write('.claude/ai-team.json', wrangler);
	commitAll(git, 'init');
	write('.wrangler/日本語.json', 's\n');
}, { word: '.wrangler/日本語.json' });

expectStop('設定: U+2028 を含むパス（.wrangler/state<U+2028>.json）も止まる', ({ git, write }) => {
	write('.claude/ai-team.json', wrangler);
	commitAll(git, 'init');
	write('.wrangler/state .json', 's\n');
});

expectPass('設定: .wrangler/ に当たる変更が無い（wrangler.toml だけ）', ({ git, write }) => {
	write('.claude/ai-team.json', wrangler);
	commitAll(git, 'init');
	write('wrangler.toml', 'name = "x"\n');
});

expectPass('設定: 設定ファイルが無ければ今までどおり（.wrangler/ は秘密情報ではない）', ({ git, write }) => {
	commitAll(git, 'init');
	write('.wrangler/state.json', 's\n');
});

expectStop('設定: 既定の秘密情報は、設定ファイルがあっても止まる', ({ git, write }) => {
	write('.claude/ai-team.json', wrangler);
	commitAll(git, 'init');
	write('.dev.vars', 'S=1\n');
});

expectPass('設定: repo-files/claude/ai-team.json だけのリポジトリ（テンプレートのリポジトリ）で、当たらなければ通る', ({ git, write }) => {
	write('repo-files/claude/ai-team.json', wrangler);
	commitAll(git, 'init');
	write('src/a.txt', 'a\n');
});

expectStop('設定: .claude/ が無く repo-files/claude/ai-team.json だけのリポジトリ（テンプレートのリポジトリ）', ({ git, write }) => {
	write('repo-files/claude/ai-team.json', wrangler);
	commitAll(git, 'init');
	write('.wrangler/state.json', 's\n');
});

// 壊れている設定：consult も止まる（健さんを呼ばない）
const brokenWord = '壊れている';
expectStop('設定が JSON として壊れている: consult も止まる', ({ git, write }) => {
	write('.claude/ai-team.json', '{ not json');
	commitAll(git, 'init');
}, { mode: 'consult', word: brokenWord });

expectStop('設定が JSON として壊れている: review も止まる', ({ git, write }) => {
	write('.claude/ai-team.json', '{ not json');
	commitAll(git, 'init');
}, { word: brokenWord });

// 設定ファイルの中身（秘密情報かもしれない）を、止めた文に出さない
for (const [label, body] of [['JSON でない中身', 'API_KEY=abc123secret'], ['大文字小文字違いのキーの中身', '{"SecretPatterns": ["abc123secret"]}'], ['呼び名', '{"names": {"だれか": "abc123secret"}}']]) {
	const name = `止まる: 設定の中身（${label}）が止めた文に出ない`;
	try {
		const ctx = makeRepo();
		ctx.write('.claude/ai-team.json', body);
		commitAll(ctx.git, 'init');
		const r = runWrapper(ctx, '', 'consult');
		const out = `${r.stdout}${r.stderr}`;
		const ok = !r.called && r.code !== 0 && out.includes(brokenWord) && !out.includes('abc123secret');
		report(name, ok, `(called=${r.called} code=${r.code} out=${out.trim().slice(0, 200)})`);
	} catch (e) {
		report(name, false, String(e.message));
	}
}

expectStop('設定に、知っているキーと大文字小文字だけ違うキー（SecretPatterns）がある: 止まる', ({ git, write }) => {
	write('.claude/ai-team.json', j({ SecretPatterns: [] }));
	commitAll(git, 'init');
}, { mode: 'consult', word: brokenWord });

expectStop('設定の plannerWritable が [1]: 止まる', ({ git, write }) => {
	write('.claude/ai-team.json', j({ plannerWritable: [1] }));
	commitAll(git, 'init');
}, { mode: 'consult', word: brokenWord });

expectStop('設定のグロブが壊れている（{a,b}）: 止まる', ({ git, write }) => {
	write('.claude/ai-team.json', j({ secretPatterns: ['{a,b}'] }));
	commitAll(git, 'init');
}, { mode: 'consult', word: brokenWord });

expectStop('設定が UTF-16LE（BOM 付き）: 止まる', (ctx) => {
	fs.mkdirSync(path.join(ctx.repo, '.claude'), { recursive: true });
	fs.writeFileSync(path.join(ctx.repo, '.claude', 'ai-team.json'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(wrangler, 'utf16le')]));
	commitAll(ctx.git, 'init');
}, { mode: 'consult', word: brokenWord });

expectPass('設定が UTF-8 の BOM 付きで中身が正しい: 読める（consult が通る）', (ctx) => {
	fs.mkdirSync(path.join(ctx.repo, '.claude'), { recursive: true });
	fs.writeFileSync(path.join(ctx.repo, '.claude', 'ai-team.json'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(wrangler, 'utf8')]));
	commitAll(ctx.git, 'init');
}, { mode: 'consult' });

// 設定がリンク切れ（シンボリックリンクを作れない環境では飛ばす）
try {
	const ctx = makeRepo();
	commitAll(ctx.git, 'init');
	fs.mkdirSync(path.join(ctx.repo, '.claude'), { recursive: true });
	let linked = true;
	try {
		fs.symlinkSync(path.join(ctx.repo, 'no-such-target.json'), path.join(ctx.repo, '.claude', 'ai-team.json'), 'file');
	} catch {
		linked = false;
	}
	if (linked) {
		const r = runWrapper(ctx, '', 'consult');
		report('設定がリンク切れ: consult も止まる', !r.called && r.code !== 0 && r.stderr.includes('壊れている'), `(called=${r.called} code=${r.code} stderr=${r.stderr.trim().slice(0, 200)})`);
	} else {
		console.log('skip 設定がリンク切れの確かめ（シンボリックリンクを作れない環境）');
	}
} catch (e) {
	report('設定がリンク切れ: consult も止まる', false, String(e.message));
}

// worktree から呼ぶ：worktree の根に設定が無くても、メインのチェックアウトの根の設定を読む
function worktreeCase(name, configRel) {
	try {
		const main = makeRepo();
		commitAll(main.git, 'init');
		const wt = path.join(root, `wt-cfg-${caseNo}`);
		gitIn(main.repo, main.env, 'worktree', 'add', '-q', '-b', 'feature', wt);
		// 設定は worktree を作った後に、メインのチェックアウトの根だけに置く（worktree の根には無い）
		const full = path.join(main.repo, ...configRel.split('/'));
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, wrangler);
		fs.mkdirSync(path.join(wt, '.wrangler'), { recursive: true });
		fs.writeFileSync(path.join(wt, '.wrangler', 'state.json'), 's\n');
		const r = runWrapper(main, '', 'review', wt);
		const ok = !r.called && r.code !== 0 && r.stderr.includes('秘密情報') && r.stderr.includes('.wrangler/state.json');
		report(`止まる: ${name}`, ok, `(called=${r.called} code=${r.code} stderr=${r.stderr.trim().slice(0, 200)})`);
	} catch (e) {
		report(`止まる: ${name}`, false, String(e.message));
	}
}
worktreeCase('設定: worktree の根に設定が無く、メインのチェックアウトの .claude/ai-team.json に .wrangler/ がある', '.claude/ai-team.json');
worktreeCase('設定: worktree の根にもメインの .claude/ にも設定が無く、メインの repo-files/claude/ai-team.json に .wrangler/ がある', 'repo-files/claude/ai-team.json');

// 共有モジュールの置き方の確かめ：ラッパーのコピーの 3 つ上に hooks/ を置く（skills/codex/scripts/ の形）
function makeWrapperTree(hooksKind) {
	const tree = path.join(root, `wrapper-tree-${hooksKind}-${caseNo}`);
	const scripts = path.join(tree, 'skills', 'codex', 'scripts');
	fs.mkdirSync(scripts, { recursive: true });
	fs.copyFileSync(wrapper, path.join(scripts, 'invoke-codex.mjs'));
	const realHooks = path.join(here, '..', '..', '..', 'hooks');
	const hooks = path.join(tree, 'hooks');
	if (hooksKind === 'junction') {
		fs.symlinkSync(realHooks, hooks, 'junction');
	} else {
		fs.mkdirSync(hooks, { recursive: true });
		fs.writeFileSync(path.join(hooks, 'ai-team-config.mjs'), 'process.exit(0);\n');
	}
	return path.join(scripts, 'invoke-codex.mjs');
}

// hooks/ がジャンクション経由でも、秘密情報で review が止まる（起動の判定が実体のパスにそろっている）
try {
	const ctx = makeRepo();
	commitAll(ctx.git, 'init');
	ctx.write('.dev.vars', 'S=1\n');
	let tree = null;
	try {
		tree = makeWrapperTree('junction');
	} catch {
		console.log('skip hooks がジャンクション経由の確かめ（ジャンクションを作れない環境）');
	}
	if (tree) {
		const r = runWrapper(ctx, '', 'review', ctx.repo, tree);
		report('止まる: hooks/ がジャンクション経由でも、未追跡の .dev.vars で review が止まる', !r.called && r.code !== 0 && r.stderr.includes('秘密情報'), `(called=${r.called} code=${r.code} stderr=${r.stderr.trim().slice(0, 200)})`);
	}
} catch (e) {
	report('止まる: hooks/ がジャンクション経由でも、未追跡の .dev.vars で review が止まる', false, String(e.message));
}

// 共有モジュールが何も書かずに終了コード 0 で終わる（印が無い）と、確かめが済んだか分からないので止まる
try {
	const ctx = makeRepo();
	commitAll(ctx.git, 'init');
	const r = runWrapper(ctx, '', 'consult', ctx.repo, makeWrapperTree('stub'));
	report('止まる: 共有モジュールが印を書かずに 0 で終わると、consult も止まる', !r.called && r.code !== 0 && r.stderr.includes('済んだか分からない'), `(called=${r.called} code=${r.code} stderr=${r.stderr.trim().slice(0, 200)})`);
} catch (e) {
	report('止まる: 共有モジュールが印を書かずに 0 で終わると、consult も止まる', false, String(e.message));
}

// ---- 返事は標準出力に出すだけ（保存しない）。偽物の codex で、返事を出すまで通す ----
function gitIn(dir, env, ...args) {
	const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: dir, env, encoding: 'utf8' });
	if (r.status !== 0) throw new Error(`git ${args.join(' ')} が失敗: ${r.stderr}`);
	return r.stdout;
}
function gitStatus(ctx) {
	return gitIn(ctx.repo, ctx.env, 'status', '--porcelain', '-uall');
}
// ラッパーは <TEMP>/claude/ の下に一時ディレクトリを作って消す。claude/ そのものは残ってよい
function listTemp() {
	fs.mkdirSync(path.join(tempDir, 'claude'), { recursive: true });
	return [...fs.readdirSync(tempDir), ...fs.readdirSync(path.join(tempDir, 'claude')).map((n) => `claude/${n}`)].sort().join(',');
}

for (const mode of ['review', 'consult']) {
	const name = `返事: ${mode} の返事が標準出力に出て、リポジトリにも一時ディレクトリにも何も残さない`;
	try {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const before = gitStatus(ctx);
		const tempBefore = listTemp();
		const r = runWrapper(ctx, '', mode);
		const ok = r.code === 0
			&& r.called
			&& /^fake reply\s*$/m.test(r.stdout)
			&& !/^SAVED:/m.test(r.stdout)
			&& gitStatus(ctx) === before
			&& !fs.existsSync(path.join(ctx.repo, 'docs'))
			&& listTemp() === tempBefore
			// consult は Git のリポジトリでも read-only のまま（#97 で引数を足したときに崩れていないか）
			&& (mode !== 'consult' || / -s read-only /.test(fs.readFileSync(ctx.mark, 'utf8')));
		report(name, ok, `(code=${r.code} stdout=${r.stdout.trim().slice(0, 200)} stderr=${r.stderr.trim().slice(0, 200)})`);
	} catch (e) {
		report(name, false, String(e.message));
	}
}

// consult：Git のリポジトリでないフォルダでも呼べる（#97）。本物の codex は --skip-git-repo-check が無いと止まるので、渡ったかを印で見る
function runNoGitConsult(name, config) {
	const dir = path.join(root, `nogit-consult-${name}`);
	fs.mkdirSync(dir, { recursive: true });
	if (config !== undefined) {
		fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
		fs.writeFileSync(path.join(dir, '.claude', 'ai-team.json'), config);
	}
	const mark = path.join(root, `mark-nogit-consult-${name}.txt`);
	const env = buildEnv(mark);
	// %TEMP% が Git の作業ツリーの下にある PC でも、テストの外のリポジトリを拾わない
	env.GIT_CEILING_DIRECTORIES = root;
	const r = spawnSync(process.execPath, [wrapper, '-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', dir], { cwd: dir, env, encoding: 'utf8' });
	return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', called: fs.existsSync(mark), args: fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8') : '', dir };
}
{
	const name = '返事: Git のリポジトリでないフォルダでも consult が通り、--skip-git-repo-check を渡す';
	try {
		const r = runNoGitConsult('pass', j({ secretPatterns: [] }));
		const ok = r.code === 0
			&& r.called
			&& r.args.includes('--skip-git-repo-check')
			&& /^fake reply\s*$/m.test(r.stdout)
			&& !fs.existsSync(path.join(r.dir, 'docs'));
		report(name, ok, `(code=${r.code} args=${r.args.trim().slice(0, 200)} stderr=${r.stderr.trim().slice(0, 200)})`);
	} catch (e) {
		report(name, false, String(e.message));
	}
}
{
	const name = '止まる: Git のリポジトリでないフォルダでも、設定が壊れていれば consult は止まる';
	try {
		const r = runNoGitConsult('broken', '{ not json');
		report(name, !r.called && r.code !== 0 && r.stderr.includes(brokenWord), `(called=${r.called} code=${r.code} stderr=${r.stderr.trim().slice(0, 200)})`);
	} catch (e) {
		report(name, false, String(e.message));
	}
}

// image：偽物の codex は IMAGE_PATH の行を書かないので、返事を出したあと終了コード 2 で止まる（Git のリポジトリでなくても呼べる）
try {
	const dir = path.join(root, 'nogit');
	fs.mkdirSync(dir, { recursive: true });
	const prompt = path.join(root, 'prompt-image.md');
	fs.writeFileSync(prompt, 'メジェドから\n画像を作って\n');
	const img = path.join(root, 'ref-image.png');
	fs.writeFileSync(img, 'x');
	const mark = path.join(root, 'mark-image.txt');
	const env = buildEnv(mark);
	const r = spawnSync(process.execPath, [wrapper, '-Mode', 'image', '-PromptFile', prompt, '-WorkingDirectory', dir, '-Image', img], { cwd: dir, env, encoding: 'utf8' });
	const ok = r.status === 2
		&& fs.existsSync(mark)
		&& /^fake reply\s*$/m.test(r.stdout || '')
		&& (r.stderr || '').includes('IMAGE_PATH')
		&& !fs.existsSync(path.join(dir, 'docs'));
	report('返事: image は IMAGE_PATH が無ければ、返事を出したあと終了コード 2 で止まる', ok, `(code=${r.status} stderr=${(r.stderr || '').trim().slice(0, 200)})`);
} catch (e) {
	report('返事: image は IMAGE_PATH が無ければ、返事を出したあと終了コード 2 で止まる', false, String(e.message));
}

// 消したモードは受け付けない
for (const mode of ['save-code-review', 'make-patch']) {
	const name = `止まる: 消したモード ${mode} は受け付けない`;
	try {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const r = spawnSync(process.execPath, [wrapper, '-Mode', mode, '-WorkingDirectory', ctx.repo], { cwd: ctx.repo, env: ctx.env, encoding: 'utf8' });
		report(name, r.status !== 0 && !fs.existsSync(ctx.mark), `(code=${r.status})`);
	} catch (e) {
		report(name, false, String(e.message));
	}
}

// check：確かめだけで終わり、codex を呼ばない。設定ファイルが壊れていれば止まる
function runCheck(ctx) {
	const r = spawnSync(process.execPath, [wrapper, '-Mode', 'check', '-WorkingDirectory', ctx.repo], { cwd: ctx.repo, env: ctx.env, encoding: 'utf8' });
	return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', called: fs.existsSync(ctx.mark) };
}
{
	const name = 'check: 確かめだけで終わり、CHECK: ok を出し、健さんを呼ばない';
	try {
		const ctx = makeRepo();
		ctx.write('.claude/ai-team.json', j({ secretPatterns: [], plannerWritable: [] }));
		commitAll(ctx.git, 'init');
		ctx.write('.env', 'S=1\n');
		const tempBefore = listTemp();
		const r = runCheck(ctx);
		const ok = r.code === 0 && !r.called && /^CHECK: ok/m.test(r.stdout) && listTemp() === tempBefore;
		report(name, ok, `(code=${r.code} called=${r.called} stdout=${r.stdout.trim().slice(0, 200)} stderr=${r.stderr.trim().slice(0, 200)})`);
	} catch (e) {
		report(name, false, String(e.message));
	}
}
{
	const name = 'check: 設定ファイルが壊れていれば止まり、健さんを呼ばない';
	try {
		const ctx = makeRepo();
		ctx.write('.claude/ai-team.json', '{ not json');
		commitAll(ctx.git, 'init');
		const r = runCheck(ctx);
		report(name, r.code !== 0 && !r.called && r.stderr.includes('壊れている') && !/^CHECK:/m.test(r.stdout), `(code=${r.code} called=${r.called} stderr=${r.stderr.trim().slice(0, 200)})`);
	} catch (e) {
		report(name, false, String(e.message));
	}
}

// 古い呼び方の互換：-Task を渡されても止めず、何も保存しない
{
	const name = '返事: 古い呼び方（-Task 付き）でも review が通り、何も保存しない';
	try {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const tempBefore = listTemp();
		const r = spawnSync(process.execPath, [wrapper, '-Mode', 'review', '-Task', 't', '-WorkingDirectory', ctx.repo], { cwd: ctx.repo, env: ctx.env, encoding: 'utf8' });
		const ok = r.status === 0
			&& fs.existsSync(ctx.mark)
			&& /^fake reply\s*$/m.test(r.stdout || '')
			&& !fs.existsSync(path.join(ctx.repo, 'docs'))
			&& listTemp() === tempBefore;
		report(name, ok, `(code=${r.status} stderr=${(r.stderr || '').trim().slice(0, 200)})`);
	} catch (e) {
		report(name, false, String(e.message));
	}
}

// 呼び名の対応（names。#46）と、これより後の版のキー：どちらも健さんを呼べる
expectPass('設定に names（呼び名の対応）があっても consult が通る', ({ git, write }) => {
	write('.claude/ai-team.json', j({ secretPatterns: [], names: { 健さん: 'ケン', ガネーシャ: 'アヤ' } }));
	commitAll(git, 'init');
}, { mode: 'consult' });

expectPass('設定に知らないキーがあっても読み捨てて consult が通る', ({ git, write }) => {
	write('.claude/ai-team.json', j({ secretPatterns: [], futureKey: [1] }));
	commitAll(git, 'init');
}, { mode: 'consult' });

expectStop('設定の names が壊れている（知らない名前のキー）: 止まる', ({ git, write }) => {
	write('.claude/ai-team.json', j({ names: { だれか: 'x' } }));
	commitAll(git, 'init');
}, { mode: 'consult', word: brokenWord });

// 導入済みのリポジトリの互換：設定に plannerWritable が残っていても、健さんを呼べる
expectPass('設定に plannerWritable が残っていても consult が通る', ({ git, write }) => {
	write('.claude/ai-team.json', j({ secretPatterns: [], plannerWritable: [] }));
	commitAll(git, 'init');
}, { mode: 'consult' });

// ---- codex への引数（-Container を足しても、付けないときの引数が変わらないことの基準。#99） ----
// -o の値（ラッパーの一時ディレクトリ）と -C の値（作業の根）は呼ぶたびに違うので、置き換えてから比べる
function expectArgs(name, mode, base, expected) {
	try {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		if (base) {
			ctx.git('checkout', '-q', '-b', 'feature');
			ctx.write('a.txt', 'a\n');
			commitAll(ctx.git, 'a');
		}
		const r = runWrapper(ctx, base, mode);
		const args = JSON.parse(fs.readFileSync(`${ctx.mark}.json`, 'utf8'));
		const o = args.indexOf('-o');
		if (o >= 0) args[o + 1] = '<out>';
		const c = args.indexOf('-C');
		if (c >= 0 && path.resolve(args[c + 1]) === path.resolve(ctx.repo)) args[c + 1] = '<repo>';
		const ok = r.code === 0 && JSON.stringify(args) === JSON.stringify(expected);
		report(`引数: ${name}`, ok, `(code=${r.code} args=${JSON.stringify(args)})`);
	} catch (e) {
		report(`引数: ${name}`, false, String(e.message));
	}
}

expectArgs('review（-Base 無し）は未コミットの変更を read-only で見る', 'review', '', ['exec', 'review', '--uncommitted', '-c', 'sandbox_mode=read-only', '-o', '<out>']);
expectArgs('review（-Base あり）は基準ブランチとの差分を read-only で見る', 'review', 'main', ['exec', 'review', '--base', 'main', '-c', 'sandbox_mode=read-only', '-o', '<out>']);
expectArgs('consult は read-only で作業の根を読む', 'consult', '', ['exec', '--ephemeral', '--color', 'never', '--skip-git-repo-check', '-s', 'read-only', '-C', '<repo>', '-o', '<out>']);

// ---- ラッパーが自分で読んで送るものと、git に渡す値の確かめ（#106） ----
// ラッパーを呼ぶ（cwd は既定でリポジトリ。extraEnv は子プロセスだけに渡す）。本物の codex には届かない（PATH は buildEnv のまま）
function runSend(ctx, args, { cwd = ctx.repo, extraEnv = {} } = {}) {
	const r = spawnSync(process.execPath, [wrapper, ...args], { cwd, env: { ...ctx.env, ...extraEnv }, encoding: 'utf8' });
	return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', called: fs.existsSync(ctx.mark) };
}
function sendCase(name, fn) {
	try {
		const [ok, info] = fn();
		report(name, ok, info);
	} catch (e) {
		report(name, false, String(e.message));
	}
}
const sendDetail = (r) => `(called=${r.called} code=${r.code} stderr=${r.stderr.trim().slice(0, 200)})`;
const stopped = (r, word) => !r.called && r.code !== 0 && r.stderr.includes(word);
const sendWord = '健さんに送りません';

// 1. 頼みの文・参照画像のファイルを、送る前に秘密情報の照らしに通す
sendCase('止まる: -PromptFile が .env（作業の根の中の秘密情報）', () => {
	const ctx = makeRepo();
	commitAll(ctx.git, 'init');
	ctx.write('.env', 'ガネーシャから\nK=1\n');
	const r = runSend(ctx, ['-Mode', 'consult', '-WorkingDirectory', ctx.repo, '-PromptFile', '.env']);
	return [stopped(r, sendWord) && r.stderr.includes('.env'), sendDetail(r)];
});

sendCase('止まる: -PromptFile が作業の根の外の秘密情報の名前のファイル（.dev.vars）', () => {
	const ctx = makeRepo();
	commitAll(ctx.git, 'init');
	const outside = path.join(root, `outside-send-${caseNo}`);
	fs.mkdirSync(outside);
	fs.writeFileSync(path.join(outside, '.dev.vars'), 'ガネーシャから\nS=1\n');
	const r = runSend(ctx, ['-Mode', 'consult', '-WorkingDirectory', ctx.repo, '-PromptFile', path.join(outside, '.dev.vars')]);
	return [stopped(r, sendWord), sendDetail(r)];
});

sendCase('止まる: -PromptFile が秘密情報へのリンク（見たままのパスは普通の名前。実体が .kv/ の下）', () => {
	const ctx = makeRepo();
	commitAll(ctx.git, 'init');
	const secretDir = path.join(root, `link-target-${caseNo}`, '.kv');
	fs.mkdirSync(secretDir, { recursive: true });
	fs.writeFileSync(path.join(secretDir, 'p.md'), 'ガネーシャから\nS=1\n');
	// フォルダへのリンク（Windows はジャンクションで、権限が要らない）
	fs.symlinkSync(secretDir, path.join(ctx.repo, 'lnk'), isWindows ? 'junction' : 'dir');
	const r = runSend(ctx, ['-Mode', 'consult', '-WorkingDirectory', ctx.repo, '-PromptFile', 'lnk/p.md']);
	return [stopped(r, sendWord), sendDetail(r)];
});

sendCase('止まる: -Image に .kv/x.png（2枚目が秘密情報）', () => {
	const ctx = makeRepo();
	commitAll(ctx.git, 'init');
	ctx.write('ok.png', 'x');
	ctx.write('.kv/x.png', 'x');
	const r = runSend(ctx, ['-Mode', 'image', '-WorkingDirectory', ctx.repo, '-PromptFile', promptFile, '-Image', 'ok.png|.kv/x.png']);
	return [stopped(r, sendWord) && r.stderr.includes('.kv'), sendDetail(r)];
});

sendCase('止まらない: 秘密情報でない -PromptFile・-Image（作業の根の中）', () => {
	const ctx = makeRepo();
	commitAll(ctx.git, 'init');
	ctx.write('prompt.md', 'メジェドから\n相談です\n');
	ctx.write('ok.png', 'x');
	const a = runSend(ctx, ['-Mode', 'consult', '-WorkingDirectory', ctx.repo, '-PromptFile', 'prompt.md']);
	const calledConsult = a.called;
	fs.rmSync(ctx.mark, { force: true });
	// image は偽物が IMAGE_PATH を書かないので、返事のあとに終了コード 2 で止まる（呼ぶところまで進んだかは印で見る）
	const b = runSend(ctx, ['-Mode', 'image', '-WorkingDirectory', ctx.repo, '-PromptFile', 'prompt.md', '-Image', 'ok.png']);
	return [a.code === 0 && calledConsult && b.code === 2 && b.called, `${sendDetail(a)} ${sendDetail(b)}`];
});

// 2. -WorkingDirectory がホームの認証情報・設定の置き場所を指す。HOME・USERPROFILE は、この子プロセスだけを一時ディレクトリに向ける
{
	const home = path.join(root, 'home-106');
	for (const d of ['.codex/sub', '.ssh', '.aws', '.gnupg', '.config/gh', '.claude', '.codexx', '.config/other']) fs.mkdirSync(path.join(home, ...d.split('/')), { recursive: true });
	const homeEnv = { HOME: home, USERPROFILE: home, GIT_CEILING_DIRECTORIES: root };
	for (const rel of ['.codex', '.codex/sub', '.ssh', '.aws', '.gnupg', '.config/gh', '.claude']) {
		sendCase(`止まる: -WorkingDirectory がホームの ${rel}`, () => {
			const ctx = makeRepo();
			commitAll(ctx.git, 'init');
			const r = runSend(ctx, ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', path.join(home, ...rel.split('/'))], { extraEnv: homeEnv });
			return [stopped(r, 'ホームの'), sendDetail(r)];
		});
	}
	if (isWindows) {
		sendCase('止まる: -WorkingDirectory がホームの .codex（大文字小文字を変えて指す。Windows）', () => {
			const ctx = makeRepo();
			commitAll(ctx.git, 'init');
			const r = runSend(ctx, ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', path.join(home, '.CODEX')], { extraEnv: homeEnv });
			return [stopped(r, 'ホームの'), sendDetail(r)];
		});
	}
	for (const rel of ['.codexx', '.config/other']) {
		sendCase(`止まらない: -WorkingDirectory がホームの ${rel}（名前が似ているだけ）`, () => {
			const ctx = makeRepo();
			commitAll(ctx.git, 'init');
			const r = runSend(ctx, ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', path.join(home, ...rel.split('/'))], { extraEnv: homeEnv });
			return [r.called && r.code === 0, sendDetail(r)];
		});
	}
}

// 3. -Base が - で始まる（git・codex にオプションとして渡る）
sendCase('止まる: -Base --output=x', () => {
	const ctx = makeRepo();
	commitAll(ctx.git, 'init');
	const r = runWrapper(ctx, '--output=x', 'review');
	return [stopped(r, '基準ブランチの名前が - で始まっています'), sendDetail(r)];
});

// 4. 頼みの文の頭（最初の空でない行）
{
	let promptNo = 0;
	const headerRun = (body, mode = 'consult', config) => {
		const ctx = makeRepo();
		if (config !== undefined) ctx.write('.claude/ai-team.json', config);
		commitAll(ctx.git, 'init');
		const file = path.join(root, `prompt-header-${++promptNo}.md`);
		fs.writeFileSync(file, body);
		const args = ['-Mode', mode, '-WorkingDirectory', ctx.repo, '-PromptFile', file];
		if (mode === 'image') {
			ctx.write('ref.png', 'x');
			args.push('-Image', 'ref.png');
		}
		return runSend(ctx, args);
	};
	const headerWord = '頼みの文の頭';
	sendCase('止まる: 頭の無い頼みの文（consult）', () => {
		const r = headerRun('相談です\n');
		return [stopped(r, headerWord), sendDetail(r)];
	});
	sendCase('止まる: 頭の無い頼みの文（image）', () => {
		const r = headerRun('画像を作って\n', 'image');
		return [stopped(r, headerWord), sendDetail(r)];
	});
	sendCase('止まる: 最初の空でない行が頭でない（2行目に「ガネーシャから」）', () => {
		const r = headerRun('相談です\nガネーシャから\n');
		return [stopped(r, headerWord), sendDetail(r)];
	});
	sendCase('止まる: 呼び名を変えていても、頭は既定の名前（names でガネーシャをアヤにしても「アヤから」は止まる）', () => {
		const r = headerRun('アヤから\n相談です\n', 'consult', j({ secretPatterns: [], names: { ガネーシャ: 'アヤ' } }));
		return [stopped(r, headerWord), sendDetail(r)];
	});
	sendCase('止まらない: 「メジェドから」で始まる頼みの文', () => {
		const r = headerRun('メジェドから\n相談です\n');
		return [r.called && r.code === 0, sendDetail(r)];
	});
	sendCase('止まらない: 先頭に空行があっても、最初の空でない行が頭なら通る', () => {
		const r = headerRun('\n  \nガネーシャから（相談）\n相談です\n');
		return [r.called && r.code === 0, sendDetail(r)];
	});
	sendCase('止まらない: 頭の前に BOM があっても通る', () => {
		const r = headerRun(String.fromCharCode(0xfeff) + 'ガネーシャから\n相談です\n');
		return [r.called && r.code === 0, sendDetail(r)];
	});
	// レビュー1巡目 6：前後の空白を外してから見る
	sendCase('止まらない: 頭の行の前に空白・タブ・全角空白があっても通る', () => {
		const a = headerRun('  ガネーシャから\n相談です\n');
		const b = headerRun('\tメジェドから\n相談です\n');
		const c = headerRun(String.fromCharCode(0x3000) + 'メジェドから\n相談です\n');
		return [[a, b, c].every((r) => r.called && r.code === 0), `${sendDetail(a)} ${sendDetail(b)} ${sendDetail(c)}`];
	});
	sendCase('止まる: 空白を外しても頭でない（「相談です ガネーシャから」）', () => {
		const r = headerRun('  相談です ガネーシャから\n');
		return [stopped(r, headerWord), sendDetail(r)];
	});
}

// ---- 1巡目のレビューの確かめ（#106） ----
// 1. 最低要件。Node の版は、関数を import して確かめる（子プロセスの版は差し込めないため）
{
	const { checkNodeVersion } = await import(pathToFileURL(wrapper).href);
	const nodeStop = (v) => {
		try {
			checkNodeVersion(v);
			return null;
		} catch (e) {
			return String(e.message);
		}
	};
	sendCase('止まる: Node.js 22 未満（21.9.0・18.0.0・9.0.0）', () => {
		const msgs = ['21.9.0', '18.0.0', '9.0.0'].map(nodeStop);
		return [msgs.every((m) => m !== null && m.includes('Node.js 22 以降が要ります')), msgs.join(' | ')];
	});
	sendCase('止まらない: Node.js 22 以上（22.0.0・24.1.0）と、今の node', () => {
		const msgs = ['22.0.0', '24.1.0', process.versions.node].map(nodeStop);
		return [msgs.every((m) => m === null), msgs.join(' | ')];
	});
}

// 2・4. 守る場所の照らし。HOME・USERPROFILE は、この子プロセスだけを一時ディレクトリに向ける
{
	const home = path.join(root, 'home-106b');
	for (const d of ['.codex', '.ssh', '.aws', 'proj']) fs.mkdirSync(path.join(home, d), { recursive: true });
	fs.writeFileSync(path.join(home, '.codex', 'auth.json'), 'ガネーシャから\n{}\n');
	fs.writeFileSync(path.join(home, '.aws', 'credentials'), 'ガネーシャから\n[default]\n');
	fs.writeFileSync(path.join(home, 'notes.md'), 'メジェドから\n相談です\n');
	const homeEnv = { HOME: home, USERPROFILE: home, GIT_CEILING_DIRECTORIES: root };
	const wdRun = (dir, extraEnv = homeEnv) => {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		return runSend(ctx, ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', dir], { extraEnv });
	};

	// 2. 8.3 の短い名前（Windows）。作れなければ skip
	if (isWindows) {
		const long = path.join(home, '.codex');
		const q = spawnSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${long}") do @echo %~sI"`], { encoding: 'utf8', windowsVerbatimArguments: true });
		const short = (q.stdout || '').trim();
		let usable = false;
		try {
			usable = short !== '' && short.includes('~') && fs.realpathSync(short).toLowerCase() === short.toLowerCase() && fs.realpathSync.native(short).toLowerCase() === long.toLowerCase();
		} catch {
			usable = false;
		}
		if (usable) {
			sendCase('止まる: -WorkingDirectory がホームの .codex の 8.3 の短い名前（CODEX~1。実体で比べる）', () => {
				const r = wdRun(short);
				return [stopped(r, 'ホームの'), sendDetail(r)];
			});
		} else {
			console.log('skip 8.3 の短い名前の確かめ（短い名前が無い環境）');
		}
	} else {
		console.log('skip 8.3 の短い名前の確かめ（Windows だけ）');
	}

	// 2. 守る場所そのものがリンク：リンク先を直接渡してもすり抜けない
	{
		const home2 = path.join(root, 'home-106c');
		const target = path.join(root, 'ssh-target-106');
		fs.mkdirSync(home2, { recursive: true });
		fs.mkdirSync(target, { recursive: true });
		let linked = true;
		try {
			fs.symlinkSync(target, path.join(home2, '.ssh'), isWindows ? 'junction' : 'dir');
		} catch {
			linked = false;
		}
		if (linked) {
			sendCase('止まる: ホームの .ssh がリンクのとき、リンク先を -WorkingDirectory に直接渡す', () => {
				const r = wdRun(target, { HOME: home2, USERPROFILE: home2, GIT_CEILING_DIRECTORIES: root });
				return [stopped(r, 'ホームの'), sendDetail(r)];
			});
		} else {
			console.log('skip 守る場所がリンクのときの確かめ（リンクを作れない環境）');
		}
	}

	// 4. CODEX_HOME を別の場所にしているなら、そこも守る
	{
		const other = path.join(root, 'codex-home-106');
		fs.mkdirSync(other, { recursive: true });
		fs.writeFileSync(path.join(other, 'auth.json'), 'ガネーシャから\n{}\n');
		const env2 = { ...homeEnv, CODEX_HOME: other };
		sendCase('止まる: -WorkingDirectory が CODEX_HOME（別の場所）', () => {
			const r = wdRun(other, env2);
			return [stopped(r, 'CODEX_HOME'), sendDetail(r)];
		});
		sendCase('止まる: -PromptFile が CODEX_HOME（別の場所）の中のファイル', () => {
			const ctx = makeRepo();
			commitAll(ctx.git, 'init');
			const r = runSend(ctx, ['-Mode', 'consult', '-WorkingDirectory', ctx.repo, '-PromptFile', path.join(other, 'auth.json')], { extraEnv: env2 });
			return [stopped(r, sendWord), sendDetail(r)];
		});
	}

	// 4. ホームそのもの・祖先・ドライブの根
	sendCase('止まる: -WorkingDirectory がホームそのもの', () => {
		const r = wdRun(home);
		return [stopped(r, 'ホームそのもの'), sendDetail(r)];
	});
	sendCase('止まる: -WorkingDirectory がホームの祖先（ホームの1つ上）', () => {
		const r = wdRun(path.dirname(home));
		return [stopped(r, 'ホームそのもの'), sendDetail(r)];
	});
	sendCase('止まる: -WorkingDirectory がドライブ（ファイルシステム）の根', () => {
		const r = wdRun(path.parse(home).root);
		return [stopped(r, 'ホームそのもの'), sendDetail(r)];
	});
	sendCase('止まらない: -WorkingDirectory がホームの中の普通のフォルダ（proj）', () => {
		const r = wdRun(path.join(home, 'proj'));
		return [r.called && r.code === 0, sendDetail(r)];
	});

	// 4. -PromptFile・-Image が守る場所の中のファイル
	for (const rel of ['.codex/auth.json', '.aws/credentials']) {
		sendCase(`止まる: -PromptFile がホームの ${rel}`, () => {
			const ctx = makeRepo();
			commitAll(ctx.git, 'init');
			const r = runSend(ctx, ['-Mode', 'consult', '-WorkingDirectory', ctx.repo, '-PromptFile', path.join(home, ...rel.split('/'))], { extraEnv: homeEnv });
			return [stopped(r, sendWord), sendDetail(r)];
		});
	}
	sendCase('止まる: -Image がホームの .ssh の中のファイル', () => {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		fs.writeFileSync(path.join(home, '.ssh', 'shot.png'), 'x');
		const r = runSend(ctx, ['-Mode', 'image', '-WorkingDirectory', ctx.repo, '-PromptFile', promptFile, '-Image', path.join(home, '.ssh', 'shot.png')], { extraEnv: homeEnv });
		return [stopped(r, sendWord), sendDetail(r)];
	});
	sendCase('止まらない: -PromptFile がホームの中の守る場所の外のファイル（notes.md）', () => {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const r = runSend(ctx, ['-Mode', 'consult', '-WorkingDirectory', ctx.repo, '-PromptFile', path.join(home, 'notes.md')], { extraEnv: homeEnv });
		return [r.called && r.code === 0, sendDetail(r)];
	});
}

// 3. 照らしたファイルをそのまま送る：/repo/link/../x の .. は、リンクの先の親を指す（Windows の Win32 は .. を字面で畳むので、Mac・Linux だけ）
if (!isWindows) {
	const dotdotSetup = (secretParent) => {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const parent = path.join(root, `dotdot-${caseNo}`, secretParent ? '.kv' : 'plain');
		const sub = path.join(parent, 'sub');
		fs.mkdirSync(sub, { recursive: true });
		fs.symlinkSync(sub, path.join(ctx.repo, 'lnk'), 'dir');
		return { ctx, parent };
	};
	sendCase('止まる: -PromptFile lnk/../p.md（リンクの先の親が .kv/。見たままの親の根には何も無い）', () => {
		const { ctx, parent } = dotdotSetup(true);
		fs.writeFileSync(path.join(parent, 'p.md'), 'ガネーシャから\nS=1\n');
		const r = runSend(ctx, ['-Mode', 'consult', '-WorkingDirectory', ctx.repo, '-PromptFile', 'lnk/../p.md']);
		return [stopped(r, sendWord), sendDetail(r)];
	});
	sendCase('止まる: -Image lnk/../x.png（根に別の x.png がある。送る実体は .kv/ の下）', () => {
		const { ctx, parent } = dotdotSetup(true);
		fs.writeFileSync(path.join(parent, 'x.png'), 'secret');
		ctx.write('x.png', 'plain');
		const r = runSend(ctx, ['-Mode', 'image', '-WorkingDirectory', ctx.repo, '-PromptFile', promptFile, '-Image', 'lnk/../x.png']);
		return [stopped(r, sendWord), sendDetail(r)];
	});
	sendCase('止まらない: -PromptFile lnk/../p.md（実体が普通の場所なら、その実体を読んで通る）', () => {
		const { ctx, parent } = dotdotSetup(false);
		fs.writeFileSync(path.join(parent, 'p.md'), 'メジェドから\n相談です\n');
		const r = runSend(ctx, ['-Mode', 'consult', '-WorkingDirectory', ctx.repo, '-PromptFile', 'lnk/../p.md']);
		return [r.called && r.code === 0, sendDetail(r)];
	});
} else {
	console.log('skip lnk/../ の確かめ 3 つ（Windows は .. を字面で畳むので、Mac・Linux だけ）');
}

// ---- 2巡目のレビューの確かめ（#106） ----
// 1. 実体のパスを、入っているチェックアウトの根（メインの根）からの相対パスでも照らす。
// worktree の中の lnk がメインの private/sub を指し、-Image lnk/../ref.png の実体はメインの private/ref.png（設定の private/** に当たる）
if (!isWindows) {
	sendCase('止まる: -Image lnk/../ref.png（worktree の lnk がメインの private/sub を指す。メインの設定の private/** に当たる）', () => {
		const main = makeRepo();
		commitAll(main.git, 'init');
		const wt = path.join(root, `wt-private-${caseNo}`);
		gitIn(main.repo, main.env, 'worktree', 'add', '-q', '-b', 'feature-private', wt);
		fs.mkdirSync(path.join(main.repo, '.claude'), { recursive: true });
		fs.writeFileSync(path.join(main.repo, '.claude', 'ai-team.json'), j({ secretPatterns: ['private/**'] }));
		fs.mkdirSync(path.join(main.repo, 'private', 'sub'), { recursive: true });
		fs.writeFileSync(path.join(main.repo, 'private', 'ref.png'), 'secret');
		fs.symlinkSync(path.join(main.repo, 'private', 'sub'), path.join(wt, 'lnk'), 'dir');
		const r = runSend(main, ['-Mode', 'image', '-WorkingDirectory', wt, '-PromptFile', promptFile, '-Image', 'lnk/../ref.png'], { cwd: wt });
		return [stopped(r, sendWord) && r.stderr.includes('lnk'), sendDetail(r)];
	});
} else {
	console.log('skip worktree のリンク経由でメインの private/** に当たる確かめ（Windows は .. を字面で畳むので、Mac・Linux だけ）');
}

// 2. 健さんが作った画像（<CODEX_HOME>/generated_images/ の下）は -Image に通す。auth.json など、ほかの守る場所の中は止める
{
	const codexHome106 = path.join(root, `codex-home-106-gen`);
	fs.mkdirSync(path.join(codexHome106, 'generated_images', 'x'), { recursive: true });
	fs.writeFileSync(path.join(codexHome106, 'generated_images', 'x', 'a.png'), 'x');
	fs.writeFileSync(path.join(codexHome106, 'auth.json'), '{"dummy":true}\n');
	const genEnv = { CODEX_HOME: codexHome106 };
	sendCase('止まらない: -Image が <CODEX_HOME>/generated_images/x/a.png（健さんが作った画像。偽物の codex まで届く）', () => {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const r = runSend(ctx, ['-Mode', 'image', '-WorkingDirectory', ctx.repo, '-PromptFile', promptFile, '-Image', path.join(codexHome106, 'generated_images', 'x', 'a.png')], { extraEnv: genEnv });
		return [r.called && r.code === 2, sendDetail(r)];
	});
	sendCase('止まる: -Image が <CODEX_HOME>/auth.json（generated_images の外の守る場所）', () => {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const r = runSend(ctx, ['-Mode', 'image', '-WorkingDirectory', ctx.repo, '-PromptFile', promptFile, '-Image', path.join(codexHome106, 'auth.json')], { extraEnv: genEnv });
		return [stopped(r, sendWord), sendDetail(r)];
	});
	sendCase('止まる: -PromptFile が <CODEX_HOME>/generated_images/x/a.png（外すのは -Image だけ）', () => {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const r = runSend(ctx, ['-Mode', 'consult', '-WorkingDirectory', ctx.repo, '-PromptFile', path.join(codexHome106, 'generated_images', 'x', 'a.png')], { extraEnv: genEnv });
		return [stopped(r, sendWord), sendDetail(r)];
	});
	// generated_images がホームの .ssh へのリンク：外すのは Codex の場所の守りだけで、.ssh の守りは残る
	{
		const home106 = path.join(root, 'home-106-gen');
		const codexHome106b = path.join(root, 'codex-home-106-genlink');
		fs.mkdirSync(path.join(home106, '.ssh'), { recursive: true });
		fs.mkdirSync(codexHome106b, { recursive: true });
		fs.writeFileSync(path.join(home106, '.ssh', 'k.png'), 'x');
		let linked = true;
		try {
			fs.symlinkSync(path.join(home106, '.ssh'), path.join(codexHome106b, 'generated_images'), isWindows ? 'junction' : 'dir');
		} catch {
			linked = false;
		}
		if (linked) {
			sendCase('止まる: -Image が <CODEX_HOME>/generated_images/k.png（generated_images がホームの .ssh へのリンク。.ssh の守りは残る）', () => {
				const ctx = makeRepo();
				commitAll(ctx.git, 'init');
				const r = runSend(ctx, ['-Mode', 'image', '-WorkingDirectory', ctx.repo, '-PromptFile', promptFile, '-Image', path.join(codexHome106b, 'generated_images', 'k.png')], { extraEnv: { CODEX_HOME: codexHome106b, HOME: home106, USERPROFILE: home106 } });
				return [stopped(r, sendWord) && r.stderr.includes('.ssh'), sendDetail(r)];
			});
		} else {
			console.log('skip generated_images が .ssh へのリンクの確かめ（リンクを作れない環境）');
		}
	}
}

// 3. relOrAbs の大文字小文字のそろえ方（Mac の動きは、関数に fold を渡して確かめる）
{
	const { relOrAbs } = await import(pathToFileURL(wrapper).href);
	const base = path.resolve(path.sep, 'Repo106');
	const child = path.join(base, 'Private', 'x.png');
	const lowerBase = base.toLowerCase();
	sendCase('relOrAbs: 大文字小文字をそろえると、綴りが違う根の中でも相対パスになる（fold あり）', () => {
		const got = relOrAbs(child, lowerBase, true);
		return [got === 'Private/x.png', got];
	});
	sendCase('relOrAbs: そろえないと、綴りが違う根の中は絶対パスのまま（fold なし）', () => {
		const got = relOrAbs(child, lowerBase, false);
		return [got === child.replace(/\\/g, '/'), got];
	});
	sendCase('relOrAbs: 綴りが同じ根の中は、どちらでも相対パス', () => {
		const a = relOrAbs(child, base, true);
		const b = relOrAbs(child, base, false);
		return [a === 'Private/x.png' && b === 'Private/x.png', `${a} ${b}`];
	});
	sendCase('relOrAbs: 根の外は絶対パス', () => {
		const other = path.resolve(path.sep, 'Other106', 'y.png');
		const got = relOrAbs(other, base, true);
		return [got === other.replace(/\\/g, '/'), got];
	});
	// `\` を `/` にするのは Windows だけ（#107）。OS の引数（4つ目）で両方の枝を確かめる
	const bs = '\\';
	sendCase('relOrAbs: Linux・Mac（windows なし）では、名前の中の \\ をそのままにする', () => {
		const got = relOrAbs(path.join(base, `.env${bs}local`), base, false, false);
		return [got === `.env${bs}local`, got];
	});
	sendCase('relOrAbs: Windows では、\\ を / にする', () => {
		const got = relOrAbs(`${base}${path.sep}.env${bs}local`, base, false, true);
		return [got === '.env/local', got];
	});
}

// 5. メインのチェックアウトの根（git worktree list）。git の呼び出しを偽物の git に差し替える確かめは、シェルのスクリプトが要るので Mac・Linux だけ
if (!isWindows) {
	const realGit = path.join(gitDir, 'git');
	const fakeGit = (kind, body) => {
		const dir = path.join(root, `fake-git-${kind}`);
		fs.mkdirSync(dir, { recursive: true });
		const file = path.join(dir, 'git');
		fs.writeFileSync(file, `#!/bin/sh\ncase "$*" in\n*"worktree list"*)\n${body}\n;;\nesac\nexec "${realGit}" "$@"\n`);
		fs.chmodSync(file, 0o755);
		return dir;
	};
	const withFakeGit = (dir) => ({ PATH: `${dir}${path.delimiter}${buildEnv('').PATH}` });
	sendCase('止まる: git worktree list が失敗する（リポジトリの中）', () => {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const r = runSend(ctx, ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', ctx.repo], { extraEnv: withFakeGit(fakeGit('fail', 'exit 1')) });
		return [stopped(r, 'git worktree list が失敗'), sendDetail(r)];
	});
	sendCase('止まる: worktree list の1件目の場所がディレクトリでない', () => {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const r = runSend(ctx, ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', ctx.repo], { extraEnv: withFakeGit(fakeGit('nodir', "printf 'worktree /no/such/dir\\0\\0'")) });
		return [stopped(r, 'ディレクトリではありません'), sendDetail(r)];
	});
	// 1巡目のレビュー 1・5：古い git（-z を知らない）・リポジトリの確かめの失敗の理由
	const fakeGitMulti = (kind, script) => {
		const dir = path.join(root, `fake-git-${kind}`);
		fs.mkdirSync(dir, { recursive: true });
		const file = path.join(dir, 'git');
		fs.writeFileSync(file, `#!/bin/sh\ncase "$*" in\n${script}\nesac\nexec "${realGit}" "$@"\n`);
		fs.chmodSync(file, 0o755);
		return dir;
	};
	sendCase('止まる: 古い git（worktree list の -z を知らない）は「Git 2.36 以降が要ります」', () => {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const dir = fakeGitMulti('old', `*"worktree list"*) echo "error: unknown switch \\\`z'" >&2; exit 129;;`);
		const r = runSend(ctx, ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', ctx.repo], { extraEnv: withFakeGit(dir) });
		return [stopped(r, 'Git 2.36 以降が要ります'), sendDetail(r)];
	});
	sendCase('止まる: worktree list が失敗し、リポジトリかの確かめも「not a git repository」以外で失敗（safe.directory など）', () => {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const dir = fakeGitMulti('dubious', `*"worktree list"*) echo "fatal: detected dubious ownership in repository" >&2; exit 128;;\n*"is-inside-work-tree"*) echo "fatal: detected dubious ownership in repository" >&2; exit 128;;`);
		const r = runSend(ctx, ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', ctx.repo], { extraEnv: withFakeGit(dir) });
		return [stopped(r, 'リポジトリかを確かめられません'), sendDetail(r)];
	});
	sendCase('止まらない: worktree list が失敗し、確かめの文に「not a git repository」があれば、作業の根だけで進む', () => {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const dir = fakeGitMulti('notrepo', `*"worktree list"*) echo "fatal: not a git repository" >&2; exit 128;;\n*"is-inside-work-tree"*) echo "fatal: not a git repository" >&2; exit 128;;`);
		const r = runSend(ctx, ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', ctx.repo], { extraEnv: withFakeGit(dir) });
		return [r.called && r.code === 0, sendDetail(r)];
	});
	// 名前に改行・末尾の空白があるメインのチェックアウト：-z で読むので、そこの設定ファイル（.wrangler/ が秘密情報）も読める
	for (const [label, dirName] of [['改行', 'main\nrepo'], ['末尾の空白', 'main-space ']]) {
		sendCase(`止まる: メインのチェックアウトの名前に${label}があっても、worktree から呼ぶとメインの設定ファイルを読む`, () => {
			const main = makeRepo(dirName);
			commitAll(main.git, 'init');
			const wt = path.join(root, `wt-name-${caseNo}`);
			gitIn(main.repo, main.env, 'worktree', 'add', '-q', '-b', 'feature', wt);
			fs.mkdirSync(path.join(main.repo, '.claude'), { recursive: true });
			fs.writeFileSync(path.join(main.repo, '.claude', 'ai-team.json'), wrangler);
			fs.mkdirSync(path.join(wt, '.wrangler'), { recursive: true });
			fs.writeFileSync(path.join(wt, '.wrangler', 'state.json'), 's\n');
			const r = runWrapper(main, '', 'review', wt);
			return [!r.called && r.code !== 0 && r.stderr.includes('.wrangler/state.json'), sendDetail(r)];
		});
	}
} else {
	console.log('skip git worktree list の確かめ 4 つと、古い git・リポジトリの確かめの 3 つ（偽物の git はシェルのスクリプトなので、Mac・Linux だけ）');
}

// 6. PATH の相対の項目（.）は飛ばす：先頭に . があり、今いるフォルダに別の codex があっても、PATH の後ろの絶対パスの codex（テストの偽物）が選ばれる。
// 今いるフォルダの codex は、偽物の印とは別の印だけを書く別の偽物（本物の codex には届かない。PATH の絶対の項目は buildEnv のまま）
sendCase('止まらない: PATH の先頭が相対の項目（.）で、そこに別の codex があっても、PATH の後ろの codex（偽物）が選ばれる', () => {
	const ctx = makeRepo();
	commitAll(ctx.git, 'init');
	const decoyDir = path.join(root, `decoy-${caseNo}`);
	const decoyMark = path.join(root, `mark-decoy-${caseNo}.txt`);
	const decoyJs = path.join(decoyDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
	fs.mkdirSync(path.dirname(decoyJs), { recursive: true });
	fs.writeFileSync(decoyJs, `require('fs').writeFileSync(${JSON.stringify(decoyMark)}, 'decoy');\nprocess.exit(0);\n`);
	fs.writeFileSync(path.join(path.dirname(decoyJs), 'package.json'), '{"type":"commonjs"}\n');
	if (isWindows) {
		fs.writeFileSync(path.join(decoyDir, 'codex.cmd'), `@"${process.execPath}" "%~dp0\node_modules\@openai\codex\bin\codex.js" %*\r\n`);
	} else {
		const shim = path.join(decoyDir, 'codex');
		fs.writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${decoyJs}" "$@"\n`);
		fs.chmodSync(shim, 0o755);
	}
	const r = runSend(ctx, ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', ctx.repo], { cwd: decoyDir, extraEnv: { PATH: ['.', ctx.env.PATH].join(path.delimiter) } });
	return [r.code === 0 && r.called && !fs.existsSync(decoyMark), `${sendDetail(r)} decoy=${fs.existsSync(decoyMark)}`];
});

// ---- コンテナの中のレビュー（-Container。#99）。docker は偽物（本物の Docker も健さんも呼ばない） ----
// 偽物の docker は、テストの一時ディレクトリに作る入口（container-entry.mjs）がラッパーを import して、run() に渡す。
// 受け取った引数を FAKE_DOCKER_LOG に、docker cp でコンテナに写したものを FAKE_DOCKER_CP の下に残す。
// 動きは FAKE_DOCKER_* で変える（テストの入口だけが読む。ラッパーは読まない）
const containerEntry = path.join(root, 'container-entry.mjs');
fs.writeFileSync(containerEntry, `
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { run } from ${JSON.stringify(pathToFileURL(wrapper).href)};
const env = process.env;
const calls = [];
const created = {};
let n = 0;
const ok = (s = '') => ({ status: 0, stdout: Buffer.from(s) });
const fail = () => ({ status: 1, stdout: Buffer.alloc(0) });
function fake(args, opts = {}) {
	calls.push(args);
	fs.writeFileSync(env.FAKE_DOCKER_LOG, JSON.stringify(calls));
	const a = args[0] === '--context' ? args.slice(2) : args;
	if (opts.stdio && typeof opts.stdio[1] === 'number') fs.writeSync(opts.stdio[1], 'progress\\n');
	switch (a[0]) {
		case 'context':
			return a[1] === 'show' ? ok('desktop-linux\\n') : ok((env.FAKE_DOCKER_ENDPOINT || 'npipe:////./pipe/fake') + '\\n');
		case 'info':
			if (env.FAKE_ON_INFO) {
				fs.writeFileSync(path.join(process.cwd(), '.dev.vars'), 'S=1\\n');
				spawnSync('git', ['add', '.dev.vars'], { cwd: process.cwd() });
			}
			return env.FAKE_DOCKER_INFO_FAIL ? fail() : ok('27.0\\n');
		case 'image':
			if (a[1] === 'inspect') return env.FAKE_DOCKER_NO_IMAGE ? fail() : ok('[]');
			if (a[1] === 'ls') return ok('ai-team-codex:0.0.1\\nai-team-codex:0.0.0\\n');
			return ok();
		case 'build':
			return ok();
		case 'run':
			return env.FAKE_DOCKER_NO_LOGIN ? fail() : ok('Logged in\\n');
		case 'volume':
			return a[1] === 'rm' && env.FAKE_DOCKER_RM_FAIL ? fail() : ok(a[a.length - 1] + '\\n');
		case 'create':
			n++;
			created['c' + n] = a;
			return ok('c' + n + '\\n');
		case 'cp': {
			const [src, dst] = a.slice(1);
			if (/^c\\d+:/.test(src)) {
				if (env.FAKE_DOCKER_NO_REPLY) return fail();
				fs.writeFileSync(dst, env.FAKE_CODEX_REPLY || 'fake container reply');
				return ok();
			}
			// FAKE_DOCKER_CP_FAIL=prep（準備のコンテナへ）・ken（健さんのコンテナへ）で、写すのを失敗させる
			const toKen = created[dst.split(':')[0]].includes('seccomp=unconfined');
			if (env.FAKE_DOCKER_CP_FAIL === (toKen ? 'ken' : 'prep')) return fail();
			const target = path.join(env.FAKE_DOCKER_CP, dst.replace(/[:/]/g, '_'));
			fs.cpSync(src.replace(/[\\\\/]\\.$/, ''), target, { recursive: true });
			return ok();
		}
		case 'container':
			// 健さんのコンテナ（--rm なし）はまだある。準備のコンテナ（--rm）は終わって消えている
			return created[a[a.length - 1]] && !created[a[a.length - 1]].includes('--rm') ? ok('[]') : fail();
		case 'start': {
			const isKen = created[a[a.length - 1]].includes('seccomp=unconfined');
			if (!isKen) return env.FAKE_DOCKER_SETUP_FAIL ? fail() : ok();
			return env.FAKE_DOCKER_START_CODE ? { status: Number(env.FAKE_DOCKER_START_CODE), stdout: Buffer.alloc(0) } : ok();
		}
		case 'rm':
			return env.FAKE_DOCKER_RM_FAIL ? fail() : ok();
	}
	return fail();
}
run(process.argv.slice(2), { docker: fake });
`);

// 健さんの決まり（AGENTS.md）。印の行あり・なしの2つ
const codexHomeOk = path.join(root, 'codex-home-ok');
const codexHomeOld = path.join(root, 'codex-home-old');
fs.mkdirSync(codexHomeOk);
fs.mkdirSync(codexHomeOld);
fs.writeFileSync(path.join(codexHomeOk, 'AGENTS.md'), '# 健さん\n\n<!-- ai-team: container-review v1 -->\n## コンテナの中のレビュー\n');
fs.writeFileSync(path.join(codexHomeOld, 'AGENTS.md'), '# 健さん\n');
const containerConfig = j({ secretPatterns: [], container: { setup: 'npm ci', test: 'npm test' } });

function makeContainerRepo() {
	const ctx = makeRepo();
	ctx.write('.claude/ai-team.json', containerConfig);
	ctx.write('package.json', '{"name":"x"}\n');
	commitAll(ctx.git, 'init');
	return ctx;
}

// -Container で呼ぶ。返り値は終了コード・出力・偽物の docker が受けた引数（calls）・写したもの（cpDir）
function runContainer(ctx, { args = ['-Mode', 'review', '-Container'], extraEnv = {}, workDir = ctx.repo } = {}) {
	const cpDir = path.join(root, `cp-${caseNo}`);
	const log = path.join(root, `docker-${caseNo}.json`);
	fs.mkdirSync(cpDir, { recursive: true });
	// 利用者の DOCKER_HOST・DOCKER_CONTEXT は引き継がない（渡したいときは extraEnv で渡す）
	const env = { ...ctx.env };
	delete env.DOCKER_HOST;
	delete env.DOCKER_CONTEXT;
	Object.assign(env, { CODEX_HOME: codexHomeOk, FAKE_DOCKER_LOG: log, FAKE_DOCKER_CP: cpDir, ...extraEnv });
	const r = spawnSync(process.execPath, [containerEntry, ...args, '-WorkingDirectory', workDir], { cwd: ctx.repo, env, encoding: 'utf8' });
	const calls = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : [];
	return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', calls, cpDir, called: fs.existsSync(ctx.mark) };
}
// 写したファイルの一覧（cpDir の下の相対パス）
function listCopied(cpDir) {
	const out = [];
	const walk = (d, rel) => {
		for (const e of fs.readdirSync(d, { withFileTypes: true })) {
			const r = rel === '' ? e.name : `${rel}/${e.name}`;
			if (e.isDirectory()) walk(path.join(d, e.name), r);
			else out.push(r);
		}
	};
	if (fs.existsSync(cpDir)) walk(cpDir, '');
	return out.sort();
}
const verb = (calls, v) => calls.filter((c) => (c[0] === '--context' ? c[2] : c[0]) === v);
const detail = (r) => `(code=${r.code} stderr=${r.stderr.trim().slice(0, 300)} calls=${JSON.stringify(r.calls.map((c) => c.slice(0, 4))).slice(0, 300)})`;

function containerCase(name, fn) {
	try {
		const [ok, info] = fn();
		report(`コンテナ: ${name}`, ok, info);
	} catch (e) {
		report(`コンテナ: ${name}`, false, String(e.message));
	}
}

containerCase('通る：準備と健さんのコンテナの形・写したもの・差分・頼みの文・返事・後始末', () => {
	const ctx = makeContainerRepo();
	ctx.write('gone.txt', 'gone\n');
	ctx.write('.gitignore', 'ignored.log\n');
	commitAll(ctx.git, 'more');
	ctx.write('README.md', 'changed\n');
	ctx.write('docs/新しい ファイル.md', 'new\n');
	ctx.write('ignored.log', 'ignored\n');
	fs.rmSync(path.join(ctx.repo, 'gone.txt'));
	const tempBefore = listTemp();
	const r = runContainer(ctx);
	const creates = verb(r.calls, 'create');
	// -v の値は、名前付きボリュームだけ（この PC のパスを bind mount しない）
	const mounts = creates.flatMap((c) => c.flatMap((x, i) => (c[i - 1] === '-v' ? [x.split(':')[0]] : [])));
	const prep = creates[0] || [];
	const ken = creates[1] || [];
	const copied = listCopied(r.cpDir);
	const diffFile = copied.find((p) => p.endsWith('/review.diff'));
	const promptFile2 = copied.find((p) => p.endsWith('/prompt.md'));
	const diffText = diffFile ? fs.readFileSync(path.join(r.cpDir, diffFile), 'utf8') : '';
	const promptText = promptFile2 ? fs.readFileSync(path.join(r.cpDir, promptFile2), 'utf8') : '';
	const afterInfo = r.calls.slice(r.calls.findIndex((c) => c.includes('info')));
	const ok = r.code === 0
		&& /^fake container reply\s*$/m.test(r.stdout)
		&& !r.called
		&& prep.includes('--rm') && prep.includes('-w') && prep.includes('/work/repo') && !prep.some((x) => String(x).includes('ai-team-codex-home'))
		&& ken.includes('seccomp=unconfined') && ken.includes('/work/repo') && ken.some((x) => String(x) === 'ai-team-codex-home:/root/.codex') && !ken.includes('--rm')
		&& [...prep, ...ken].filter((x) => x === 'ai-team-codex=1').length === 2
		&& ![...prep, ...ken].some((x) => String(x).includes(ctx.repo))
		&& mounts.length === 3 && mounts.every((m) => /^ai-team-codex-[a-z0-9-]+$/.test(m))
		&& copied.includes('c1__work_repo/package.json') && copied.includes('c1__work_repo/docs/新しい ファイル.md') && copied.includes('c1__work_repo/.claude/ai-team.json')
		&& !copied.some((p) => p.endsWith('/ignored.log') || p.endsWith('/gone.txt'))
		&& diffText.startsWith('diff --git a/README.md b/README.md') && diffText.includes('+changed')
		&& promptText.startsWith('ガネーシャから（コンテナの中のレビュー）') && promptText.includes('`npm test`') && promptText.includes('- docs/新しい ファイル.md')
		&& afterInfo.every((c) => c[0] === '--context')
		&& verb(r.calls, 'rm').some((c) => c.includes('c2')) && verb(r.calls, 'volume').some((c) => c.includes('rm'))
		&& listTemp() === tempBefore;
	return [ok, `${detail(r)} copied=${copied.join(',').slice(0, 300)}`];
});

for (const [name, setup, word, extraEnv] of [
	// 書き換えた秘密情報は、1 の確かめ（今の review と同じ）で止まる。D13 の差分の判定は、その後ろの二重の守り
	['変更に秘密情報（追跡している wp-config.php を書き換えた。1 の確かめで止まる）',(c) => { c.write('wp-config.php', '<?php // a\n'); commitAll(c.git, 'wp'); c.write('wp-config.php', '<?php // b\n'); }, '秘密情報'],
	['サブモジュール（gitlink）', (c) => { c.git('update-index', '--add', '--cacheinfo', `160000,${c.git('rev-parse', 'HEAD').trim()},sub`); }, 'サブモジュール'],
	['未追跡の入れ子のリポジトリ', (c) => { c.write('nested/a.txt', 'a\n'); gitIn(path.join(c.repo, 'nested'), c.env, 'init', '-q'); }, '入れ子'],
	['container の設定が無い', (c) => { c.write('.claude/ai-team.json', j({ secretPatterns: [] })); commitAll(c.git, 'no container'); }, 'container'],
	['AGENTS.md に印の行が無い', () => {}, 'コンテナの中のレビューの節', { CODEX_HOME: codexHomeOld }],
	['DOCKER_CONTEXT がある', () => {}, 'DOCKER_CONTEXT', { DOCKER_CONTEXT: 'remote' }],
	['DOCKER_HOST がこの PC でない', () => {}, 'DOCKER_HOST', { DOCKER_HOST: 'tcp://10.0.0.1:2375' }],
]) {
	containerCase(`止まる（docker を呼ばない）：${name}`, () => {
		const ctx = makeContainerRepo();
		setup(ctx);
		const r = runContainer(ctx, { extraEnv });
		return [r.code !== 0 && r.stderr.includes(word) && r.calls.length === 0 && listCopied(r.cpDir).length === 0, detail(r)];
	});
}

if (!isWindows) {
	containerCase('止まる（docker を呼ばない）：名前に改行を含むファイル', () => {
		const ctx = makeContainerRepo();
		ctx.write('a\nb.txt', 'x\n');
		const r = runContainer(ctx);
		return [r.code !== 0 && r.stderr.includes('制御文字') && r.calls.length === 0, detail(r)];
	});
	containerCase('止まる（docker を呼ばない）：壊れたシンボリックリンク', () => {
		const ctx = makeContainerRepo();
		fs.symlinkSync(path.join(root, 'no-such-target'), path.join(ctx.repo, 'broken'));
		const r = runContainer(ctx);
		return [r.code !== 0 && r.stderr.includes('リンク') && r.calls.length === 0, detail(r)];
	});
}

containerCase('通る：変更していない秘密情報（wp-config.php・.env.example・secretPatterns）は止めずに写さず、名前も頼みの文に入れない（D13）', () => {
	const ctx = makeContainerRepo();
	ctx.write('.claude/ai-team.json', j({ secretPatterns: ['private/**'], container: { setup: 'npm ci', test: 'npm test' } }));
	ctx.write('wp-config.php', '<?php\n');
	ctx.write('.env.example', 'KEY=\n');
	ctx.write('private/token.json', '{}\n');
	commitAll(ctx.git, 'secrets');
	ctx.write('README.md', 'changed\n');
	const r = runContainer(ctx);
	const copied = listCopied(r.cpDir);
	const promptFile2 = copied.find((p) => p.endsWith('/prompt.md'));
	const promptText = promptFile2 ? fs.readFileSync(path.join(r.cpDir, promptFile2), 'utf8') : '';
	const ok = r.code === 0
		&& copied.includes('c1__work_repo/package.json')
		&& !copied.some((p) => p.endsWith('/wp-config.php') || p.endsWith('/.env.example') || p.includes('/private/'))
		// 頼みの文には決まりとして wp-config.php の名前が入るので、このリポジトリだけにある名前で見る
		&& promptText.includes('ガネーシャから') && !/\.env\.example|private\/token\.json/.test(promptText);
	return [ok, `${detail(r)} copied=${copied.join(',').slice(0, 300)}`];
});

containerCase('通る：名前が U+FEFF で始まる秘密情報も、写さない（共有モジュールの出力の1行目でも照合が外れない）', () => {
	const ctx = makeContainerRepo();
	ctx.write('.claude/ai-team.json', j({ secretPatterns: ['**/token.json'], container: { setup: 'npm ci', test: 'npm test' } }));
	ctx.write(String.fromCharCode(0xfeff) + 'k/token.json', '{}\n');
	commitAll(ctx.git, 'bom');
	const r = runContainer(ctx);
	const copied = listCopied(r.cpDir);
	return [r.code === 0 && copied.includes('c1__work_repo/package.json') && !copied.some((p) => p.endsWith('/token.json')), `${detail(r)} copied=${copied.join(',').slice(0, 300)}`];
});

containerCase('通る：追跡しているファイルがフォルダに置き換わっていても（foo を消して foo/index.js を作った）、止まらずに中身を写す', () => {
	const ctx = makeContainerRepo();
	ctx.write('foo', 'file\n');
	commitAll(ctx.git, 'foo');
	fs.rmSync(path.join(ctx.repo, 'foo'));
	ctx.write('foo/index.js', 'dir\n');
	const r = runContainer(ctx);
	const copied = listCopied(r.cpDir);
	return [r.code === 0 && copied.includes('c1__work_repo/foo/index.js'), `${detail(r)} copied=${copied.join(',').slice(0, 300)}`];
});

containerCase('通る：最初のコミットの前（HEAD が無い）でも、空のツリーと比べて差分を作る', () => {
	const ctx = makeRepo();
	ctx.write('.claude/ai-team.json', containerConfig);
	ctx.write('package.json', '{"name":"x"}\n');
	ctx.git('add', 'package.json', '.claude/ai-team.json');
	ctx.write('untracked.txt', 'u\n');
	const r = runContainer(ctx);
	const copied = listCopied(r.cpDir);
	const diffFile = copied.find((p) => p.endsWith('/review.diff'));
	const diffText = diffFile ? fs.readFileSync(path.join(r.cpDir, diffFile), 'utf8') : '';
	return [r.code === 0 && diffText.includes('diff --git a/package.json b/package.json') && copied.includes('c1__work_repo/untracked.txt'), detail(r)];
});

containerCase('通る：DOCKER_HOST がこの PC（unix:// か npipe://）なら止まらず、--context を付けない', () => {
	const ctx = makeContainerRepo();
	const r = runContainer(ctx, { extraEnv: { DOCKER_HOST: isWindows ? 'npipe:////./pipe/fake' : 'unix:///run/user/1000/docker.sock' } });
	return [r.code === 0 && r.calls.length > 0 && r.calls.every((c) => c[0] !== '--context' && c[0] !== 'context'), detail(r)];
});

containerCase('通る：-Base の差分に、未コミットの変更も入る', () => {
	const ctx = makeContainerRepo();
	ctx.git('checkout', '-q', '-b', 'feature');
	ctx.write('feature.txt', 'feat\n');
	commitAll(ctx.git, 'feat');
	ctx.write('README.md', 'uncommitted\n');
	const r = runContainer(ctx, { args: ['-Mode', 'review', '-Base', 'main', '-Container'] });
	const diffFile = listCopied(r.cpDir).find((p) => p.endsWith('/review.diff'));
	const diffText = diffFile ? fs.readFileSync(path.join(r.cpDir, diffFile), 'utf8') : '';
	return [r.code === 0 && diffText.includes('diff --git a/feature.txt b/feature.txt') && diffText.includes('+uncommitted'), detail(r)];
});

containerCase('止まる（docker を呼ばない）：根より下のリンク（Windows はジャンクション）', () => {
	const ctx = makeContainerRepo();
	const outside = path.join(root, `outside-${caseNo}`);
	fs.mkdirSync(outside);
	fs.writeFileSync(path.join(outside, 'x.txt'), 'outside\n');
	fs.symlinkSync(outside, path.join(ctx.repo, 'linked'), isWindows ? 'junction' : 'dir');
	const r = runContainer(ctx);
	return [r.code !== 0 && r.stderr.includes('リンク') && r.calls.length === 0, detail(r)];
});

containerCase('通る：根より上のリンク（リンク経由の -WorkingDirectory）とサブディレクトリの -WorkingDirectory', () => {
	const ctx = makeContainerRepo();
	ctx.write('sub/a.txt', 'a\n');
	const viaLink = path.join(root, `via-link-${caseNo}`);
	fs.symlinkSync(ctx.repo, viaLink, isWindows ? 'junction' : 'dir');
	const r1 = runContainer(ctx, { workDir: viaLink });
	const r2 = runContainer(ctx, { workDir: path.join(ctx.repo, 'sub') });
	const copied2 = listCopied(r2.cpDir);
	return [r1.code === 0 && r2.code === 0 && copied2.includes('c1__work_repo/package.json'), `${detail(r1)} ${detail(r2)}`];
});

containerCase('止まる（docker を呼ばない）：-WorkingDirectory はホームの中の普通の場所だが、リポジトリの根（置き換えた後）がホームそのもの', () => {
	const ctx = makeContainerRepo();
	ctx.write('proj/a.txt', 'a\n');
	commitAll(ctx.git, 'proj');
	const r = runContainer(ctx, { workDir: path.join(ctx.repo, 'proj'), extraEnv: { HOME: ctx.repo, USERPROFILE: ctx.repo } });
	return [r.code !== 0 && r.stderr.includes('ホームそのもの') && r.calls.length === 0, detail(r)];
});

containerCase('通る：名前の確かめの後（docker info の中）で .dev.vars を足しても、写すものと差分に入らない', () => {
	const ctx = makeContainerRepo();
	ctx.write('README.md', 'changed\n');
	const r = runContainer(ctx, { extraEnv: { FAKE_ON_INFO: '1' } });
	const copied = listCopied(r.cpDir);
	const diffFile = copied.find((p) => p.endsWith('/review.diff'));
	const diffText = diffFile ? fs.readFileSync(path.join(r.cpDir, diffFile), 'utf8') : '';
	return [r.code === 0 && !copied.some((p) => p.includes('.dev.vars')) && !diffText.includes('.dev.vars'), `${detail(r)} copied=${copied.join(',')}`];
});

containerCase('通る：-Base の差分に、基準ブランチの後のコミットが入る', () => {
	const ctx = makeContainerRepo();
	ctx.git('checkout', '-q', '-b', 'feature');
	ctx.write('feature.txt', 'feat\n');
	commitAll(ctx.git, 'feat');
	const r = runContainer(ctx, { args: ['-Mode', 'review', '-Base', 'main', '-Container'] });
	const diffFile = listCopied(r.cpDir).find((p) => p.endsWith('/review.diff'));
	const diffText = diffFile ? fs.readFileSync(path.join(r.cpDir, diffFile), 'utf8') : '';
	return [r.code === 0 && diffText.includes('diff --git a/feature.txt b/feature.txt'), detail(r)];
});

containerCase('通る：この PC の git の設定（diff.external・color.ui・diff.noprefix・fsmonitor）で差分の形が変わらず、fsmonitor のフックも動かない', () => {
	const ctx = makeContainerRepo();
	ctx.write('README.md', 'changed\n');
	const marker = path.join(root, `fsmonitor-${caseNo}.txt`);
	const hook = path.join(root, `fsmonitor-${caseNo}.sh`);
	fs.writeFileSync(hook, `#!/bin/sh\necho called > "${marker.replace(/\\/g, '/')}"\n`);
	fs.chmodSync(hook, 0o755);
	ctx.git('config', 'diff.external', 'false');
	ctx.git('config', 'color.ui', 'always');
	ctx.git('config', 'diff.noprefix', 'true');
	ctx.git('config', 'core.fsmonitor', hook.replace(/\\/g, '/'));
	// Windows の git はフックを sh で起動する。テストの PATH（git の cmd のフォルダだけ）には sh が無いので、Git の sh のフォルダを足す
	// （git の場所は Git\cmd・Git\mingw64\bin・Git\ucrt64\bin などがあるので、上へたどって usr\bin\sh.exe を探す）
	if (isWindows) {
		let shDir = null;
		for (let d = gitDir, i = 0; i < 4 && shDir === null; d = path.dirname(d), i++) {
			if (fs.existsSync(path.join(d, 'usr', 'bin', 'sh.exe'))) shDir = path.join(d, 'usr', 'bin');
		}
		if (shDir !== null) ctx.env.PATH = `${ctx.env.PATH};${shDir}`;
	}
	// 対照：素の git status ならフックが動く（動かなければ、この確かめは空で通る）
	ctx.git('status', '--porcelain');
	const control = fs.existsSync(marker);
	fs.rmSync(marker, { force: true });
	const r = runContainer(ctx);
	const diffFile = listCopied(r.cpDir).find((p) => p.endsWith('/review.diff'));
	const diffText = diffFile ? fs.readFileSync(path.join(r.cpDir, diffFile), 'utf8') : '';
	return [control && r.code === 0 && diffText.startsWith('diff --git a/README.md b/README.md') && !diffText.includes('\u001b[') && !fs.existsSync(marker), `${detail(r)} control=${control} marker=${fs.existsSync(marker)}`];
});

containerCase('通る：イメージが無ければプラグインの container/ だけをコンテキストに作り、前の版を消す', () => {
	const ctx = makeContainerRepo();
	const r = runContainer(ctx, { extraEnv: { FAKE_DOCKER_NO_IMAGE: '1' } });
	const build = verb(r.calls, 'build')[0] || [];
	const context = build[build.length - 1] || '';
	return [r.code === 0 && path.basename(context) === 'container' && !context.startsWith(ctx.repo) && build.includes('CODEX_VERSION=0.0.1')
		&& r.calls.some((c) => c.includes('rm') && c.includes('ai-team-codex:0.0.0')) && !r.calls.some((c) => c.includes('rm') && c.includes('ai-team-codex:0.0.1')), detail(r)];
});

containerCase('通る：config.toml の model は sh -c の文字列に入らず、後ろの引数で渡る', () => {
	const ctx = makeContainerRepo();
	const home = path.join(root, `codex-home-model-${caseNo}`);
	fs.mkdirSync(home);
	fs.copyFileSync(path.join(codexHomeOk, 'AGENTS.md'), path.join(home, 'AGENTS.md'));
	fs.writeFileSync(path.join(home, 'config.toml'), "model = \"a'b\"\nmodel_reasoning_effort = \"high\"\n[profiles.x]\nmodel = \"ignored\"\n");
	const r = runContainer(ctx, { extraEnv: { CODEX_HOME: home } });
	const ken = verb(r.calls, 'create')[1] || [];
	const script = ken[ken.indexOf('-c') + 1] || '';
	const tail = ken.slice(ken.lastIndexOf('sh') + 1);
	return [r.code === 0 && !script.includes("a'b") && JSON.stringify(tail) === JSON.stringify(['-c', 'model="a\'b"', '-c', 'model_reasoning_effort="high"']), `${detail(r)} tail=${JSON.stringify(tail)}`];
});

for (const [name, extraEnv, word, wantCreate] of [
	['docker info が失敗する', { FAKE_DOCKER_INFO_FAIL: '1' }, 'docker info', false],
	['向き先がこの PC でない', { FAKE_DOCKER_ENDPOINT: 'ssh://user@remote' }, '向き先', false],
	['向き先が別の PC の名前付きパイプ（npipe:////host/pipe/…）', { FAKE_DOCKER_ENDPOINT: 'npipe:////build-host/pipe/docker_engine' }, '向き先', false],
	['DOCKER_HOST が別の PC の名前付きパイプ', { DOCKER_HOST: 'npipe:////build-host/pipe/docker_engine' }, 'DOCKER_HOST', false],
	['コンテナ用のログインが無い', { FAKE_DOCKER_NO_LOGIN: '1' }, 'ログイン', false],
	['準備のコマンドが失敗する', { FAKE_DOCKER_SETUP_FAIL: '1' }, 'container.setup', true],
	['準備が /work/repo をリンクにすり替えた（97）', { FAKE_DOCKER_START_CODE: '97' }, 'すり替え', true],
	['返事が取れない', { FAKE_DOCKER_NO_REPLY: '1' }, '返事', true],
	['準備のコンテナへ写せない', { FAKE_DOCKER_CP_FAIL: 'prep' }, '作業ツリーをコンテナに写せません', true],
	['健さんのコンテナへ写せない', { FAKE_DOCKER_CP_FAIL: 'ken' }, 'コンテナに写せません', true],
]) {
	containerCase(`止まる：${name}（作ったものは消す）`, () => {
		const ctx = makeContainerRepo();
		const tempBefore = listTemp();
		const r = runContainer(ctx, { extraEnv });
		const creates = verb(r.calls, 'create').length;
		const removedAll = verb(r.calls, 'volume').filter((c) => c.includes('create')).length === verb(r.calls, 'volume').filter((c) => c.includes('rm')).length;
		const ok = r.code !== 0 && r.stderr.includes(word) && (wantCreate ? creates > 0 : creates === 0) && removedAll && listTemp() === tempBefore
			// 作ったコンテナは、全部 rm -f を打っている
			&& verb(r.calls, 'create').every((_, i) => verb(r.calls, 'rm').some((c) => c.includes(`c${i + 1}`)));
		return [ok, detail(r)];
	});
}

containerCase('後始末に失敗したら、残ったものと消し方を出す（終了コードは変えない）', () => {
	const ctx = makeContainerRepo();
	const r = runContainer(ctx, { extraEnv: { FAKE_DOCKER_RM_FAIL: '1' } });
	return [r.code === 0 && r.stderr.includes('消せなかった') && r.stderr.includes('docker rm -f c2') && r.stderr.includes('docker volume rm'), detail(r)];
});

containerCase('check -Container はイメージとログインを確かめるだけ（コンテナを作らず、健さんも呼ばない）', () => {
	const ctx = makeContainerRepo();
	const r = runContainer(ctx, { args: ['-Container', '-Mode', 'check'] });
	return [r.code === 0 && r.stdout.includes('CHECK: ok') && verb(r.calls, 'create').length === 0 && verb(r.calls, 'run').length === 1 && !r.called, detail(r)];
});

containerCase('-Container は consult に付けられない', () => {
	const ctx = makeContainerRepo();
	const r = runContainer(ctx, { args: ['-Mode', 'consult', '-PromptFile', promptFile, '-Container'] });
	return [r.code !== 0 && r.stderr.includes('review と check だけ') && r.calls.length === 0, detail(r)];
});

containerCase('worktree から呼んでも、メインのチェックアウトから呼んでも、写すものと差分が同じ', () => {
	const ctx = makeContainerRepo();
	const wt = path.join(root, `wt-${caseNo}`);
	ctx.git('worktree', 'add', '-q', '-b', 'side', wt);
	for (const dir of [ctx.repo, wt]) {
		fs.writeFileSync(path.join(dir, 'README.md'), 'changed\n');
		fs.writeFileSync(path.join(dir, 'new.txt'), 'new\n');
	}
	const pick = (r) => {
		const copied = listCopied(r.cpDir);
		const diffFile = copied.find((p) => p.endsWith('/review.diff'));
		return JSON.stringify([copied, diffFile ? fs.readFileSync(path.join(r.cpDir, diffFile), 'utf8') : '']);
	};
	const main = runContainer(ctx);
	const mainPick = pick(main);
	caseNo++;
	const fromWt = runContainer({ ...ctx, repo: wt }, { workDir: wt });
	return [main.code === 0 && fromWt.code === 0 && mainPick === pick(fromWt), `${detail(main)} ${detail(fromWt)}`];
});

if (isWindows) {
	containerCase('中継の .ps1 から -Container を付けても、旗として届く（consult に付けると止まる。docker には届かない）', () => {
		const ctx = makeContainerRepo();
		const r = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', wrapperPs1, '-Mode', 'consult', '-Container', '-PromptFile', promptFile, '-WorkingDirectory', ctx.repo], { cwd: ctx.repo, env: ctx.env, encoding: 'utf8' });
		return [r.status !== 0 && (r.stderr || '').includes('review と check だけ') && !fs.existsSync(ctx.mark), `(code=${r.status} stderr=${(r.stderr || '').trim().slice(0, 200)})`];
	});
}

containerCase('-Container は前・間・後ろのどこに置いても、次の語を値として食わない', () => {
	const ctx = makeContainerRepo();
	ctx.git('checkout', '-q', '-b', 'feature');
	const codes = [['-Container', '-Mode', 'review', '-Base', 'main'], ['-Mode', 'review', '-Container', '-Base', 'main'], ['-Mode', 'review', '-Base', 'main', '-container']]
		.map((args) => runContainer(ctx, { args }).code);
	return [codes.every((c) => c === 0), `codes=${codes.join(',')}`];
});

// ---- Windows だけ：codex の探し方と、前の呼び方（invoke-codex.ps1）の中継（#100） ----
if (isWindows) {
	// pnpm・bun などで入れた形：シム（codex.cmd）はあるが、隣に node_modules/@openai/codex/bin/codex.js が無い。直し方を出して止まる
	{
		const name = '止まる: codex のシムの隣に codex.js が無い（pnpm などで入れた形）';
		try {
			const ctx = makeRepo();
			commitAll(ctx.git, 'init');
			const pnpmDir = path.join(root, 'pnpm-bin');
			fs.mkdirSync(pnpmDir, { recursive: true });
			fs.writeFileSync(path.join(pnpmDir, 'codex.cmd'), '@echo off\r\nexit /b 0\r\n');
			// 偽物だけでなく、codex のあるフォルダは全部外す（node のフォルダに本物の codex があると、ラッパーが後ろまで探して本物を呼ぶため）
			const hasCodex = (d) => ['codex.exe', 'codex.cmd', 'codex.ps1', 'codex'].some((n) => fs.existsSync(path.join(d, n)));
			const env = { ...ctx.env, PATH: [pnpmDir, ...ctx.env.PATH.split(';').filter((d) => d !== fakeDir && !hasCodex(d))].join(';') };
			const r = runNode(wrapper, ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', ctx.repo], { cwd: ctx.repo, env });
			const ok = r.status === 1 && !fs.existsSync(ctx.mark) && (r.stderr || '').includes('codex.js') && (r.stderr || '').includes('npm install -g @openai/codex');
			report(name, ok, `(code=${r.status} stderr=${(r.stderr || '').trim().slice(0, 200)})`);
		} catch (e) {
			report(name, false, String(e.message));
		}
	}

	// PATH の前に codex.js の無いシム、後ろに npm で入れた codex がある：前のシムで止まらず、後ろの codex を呼ぶ
	{
		const name = '止まらない: codex.js の無いシムが PATH の前にあっても、後ろの npm の codex を呼ぶ';
		try {
			const ctx = makeRepo();
			commitAll(ctx.git, 'init');
			const pnpmDir = path.join(root, 'pnpm-bin-front');
			fs.mkdirSync(pnpmDir, { recursive: true });
			fs.writeFileSync(path.join(pnpmDir, 'codex.cmd'), '@echo off\r\nexit /b 0\r\n');
			const env = { ...ctx.env, PATH: [pnpmDir, ...ctx.env.PATH.split(';')].join(';') };
			const r = runNode(wrapper, ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', ctx.repo], { cwd: ctx.repo, env });
			report(name, r.status === 0 && fs.existsSync(ctx.mark), `(code=${r.status} stderr=${(r.stderr || '').trim().slice(0, 200)})`);
		} catch (e) {
			report(name, false, String(e.message));
		}
	}

	// 中継：.mjs を直接呼んだときと同じ引数が偽物に届き、終了コードと日本語の返事がそのまま返る
	const runPs1 = (args, opts) => spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', wrapperPs1, ...args], { encoding: 'utf8', ...opts });
	// 一時ディレクトリの名前（-o の値）は呼ぶたびに違うので、比べる前にそろえる（配列で比べるので、TEMP のパスに空白があってもずれない）
	const normalize = (s) => {
		try {
			const a = JSON.parse(s);
			const i = a.indexOf('-o');
			if (i >= 0 && i + 1 < a.length) a[i + 1] = '<返事のファイル>';
			return JSON.stringify(a);
		} catch {
			return '';
		}
	};
	const readArgs = (mark) => (fs.existsSync(`${mark}.json`) ? fs.readFileSync(`${mark}.json`, 'utf8') : '');
	const clearMarks = (mark) => {
		fs.rmSync(mark, { force: true });
		fs.rmSync(`${mark}.json`, { force: true });
	};
	{
		const name = '中継: .ps1 から呼んでも .mjs と同じ引数が届き、日本語の返事が化けずに返る（consult）';
		try {
			const ctx = makeRepo();
			commitAll(ctx.git, 'init');
			const reply = '健さんの返事：日本語のテスト';
			const args = ['-Mode', 'consult', '-PromptFile', promptFile, '-WorkingDirectory', ctx.repo];
			const direct = runNode(wrapper, args, { cwd: ctx.repo, env: { ...ctx.env, FAKE_CODEX_REPLY: reply } });
			const directArgs = readArgs(ctx.mark);
			clearMarks(ctx.mark);
			const viaPs1 = runPs1(args, { cwd: ctx.repo, env: { ...ctx.env, FAKE_CODEX_REPLY: reply } });
			const ps1Args = readArgs(ctx.mark);
			const ok = direct.status === 0 && viaPs1.status === 0
				&& directArgs !== '' && normalize(directArgs) === normalize(ps1Args)
				&& (direct.stdout || '').includes(reply) && (viaPs1.stdout || '').includes(reply);
			report(name, ok, `(code=${direct.status}/${viaPs1.status} args=${normalize(ps1Args).slice(0, 160)} stdout=${(viaPs1.stdout || '').trim().slice(0, 80)} stderr=${(viaPs1.stderr || '').trim().slice(0, 160)})`);
		} catch (e) {
			report(name, false, String(e.message));
		}
	}
	{
		const name = '中継: 空白を含み末尾が \\ の値（-WorkingDirectory "…\\"）でも、後ろの引数が崩れずに届く';
		try {
			const ctx = makeRepo('repo with space');
			commitAll(ctx.git, 'init');
			const args = ['-WorkingDirectory', `${ctx.repo}\\`, '-Mode', 'consult', '-PromptFile', promptFile];
			const direct = runNode(wrapper, args, { cwd: ctx.repo, env: ctx.env });
			const directArgs = readArgs(ctx.mark);
			clearMarks(ctx.mark);
			const viaPs1 = runPs1(args, { cwd: ctx.repo, env: ctx.env });
			const ps1Args = readArgs(ctx.mark);
			const ok = direct.status === 0 && viaPs1.status === 0 && directArgs !== '' && normalize(directArgs) === normalize(ps1Args);
			report(name, ok, `(code=${direct.status}/${viaPs1.status} args=${normalize(ps1Args).slice(0, 160)} stderr=${(viaPs1.stderr || '').trim().slice(0, 200)})`);
		} catch (e) {
			report(name, false, String(e.message));
		}
	}
	{
		const name = '中継: 空の値（-Base ""）でも落とさずに渡し、後ろの引数がずれない（review）';
		try {
			const ctx = makeRepo();
			commitAll(ctx.git, 'init');
			const args = ['-Base', '', '-Mode', 'review', '-WorkingDirectory', ctx.repo];
			const direct = runNode(wrapper, args, { cwd: ctx.repo, env: ctx.env });
			const directArgs = readArgs(ctx.mark);
			clearMarks(ctx.mark);
			const viaPs1 = runPs1(args, { cwd: ctx.repo, env: ctx.env });
			const ps1Args = readArgs(ctx.mark);
			const ok = direct.status === 0 && viaPs1.status === 0 && directArgs.includes('--uncommitted') && normalize(directArgs) === normalize(ps1Args);
			report(name, ok, `(code=${direct.status}/${viaPs1.status} args=${normalize(ps1Args).slice(0, 160)} stderr=${(viaPs1.stderr || '').trim().slice(0, 200)})`);
		} catch (e) {
			report(name, false, String(e.message));
		}
	}
	{
		const name = '中継: .ps1 から呼んでも、秘密情報で止まる終了コード 1 と止めた文がそのまま返る（review）';
		try {
			const ctx = makeRepo();
			commitAll(ctx.git, 'init');
			ctx.write('.dev.vars', 'S=1\n');
			const r = runPs1(['-Mode', 'review', '-WorkingDirectory', ctx.repo], { cwd: ctx.repo, env: ctx.env });
			const ok = r.status === 1 && !fs.existsSync(ctx.mark) && (r.stderr || '').includes('秘密情報') && (r.stderr || '').includes('.dev.vars');
			report(name, ok, `(code=${r.status} stderr=${(r.stderr || '').trim().slice(0, 200)})`);
		} catch (e) {
			report(name, false, String(e.message));
		}
	}
	{
		const name = '中継: .ps1 から呼んでも、image の終了コード 2 がそのまま返る';
		try {
			const dir = path.join(root, 'nogit-ps1-image');
			fs.mkdirSync(dir, { recursive: true });
			const prompt = path.join(root, 'prompt-image-ps1.md');
			fs.writeFileSync(prompt, 'メジェドから\n画像を作って\n');
			const img = path.join(root, 'ref-image-ps1.png');
			fs.writeFileSync(img, 'x');
			const mark = path.join(root, 'mark-ps1-image.txt');
			const r = runPs1(['-Mode', 'image', '-PromptFile', prompt, '-WorkingDirectory', dir, '-Image', img], { cwd: dir, env: buildEnv(mark) });
			const ok = r.status === 2 && fs.existsSync(mark) && (r.stderr || '').includes('IMAGE_PATH');
			report(name, ok, `(code=${r.status} stderr=${(r.stderr || '').trim().slice(0, 200)})`);
		} catch (e) {
			report(name, false, String(e.message));
		}
	}
} else {
	console.log('skip codex のシムの隣に codex.js が無いときの確かめ 2 つ（Windows だけ）');
	console.log('skip 中継（invoke-codex.ps1）の確かめ 5 つ（Windows だけ）');

	// Mac・Linux：ラッパーの一時ディレクトリは持ち主だけが読み書きできる（Linux の /tmp は共有のため）
	{
		const name = '一時ディレクトリ: Mac・Linux では持ち主だけ（700）で作る';
		try {
			const ctx = makeRepo();
			commitAll(ctx.git, 'init');
			const r = runWrapper(ctx, '', 'consult');
			const mode = fs.existsSync(`${ctx.mark}.dirmode`) ? fs.readFileSync(`${ctx.mark}.dirmode`, 'utf8') : '';
			report(name, r.code === 0 && mode === '700', `(code=${r.code} mode=${mode})`);
		} catch (e) {
			report(name, false, String(e.message));
		}
	}
}

// ---- 健さんの決まり（AGENTS.md）の版のお知らせ（#137） ----
// 新しい確かめは、それぞれ自分の一時フォルダを CODEX_HOME にして、そこに置いた AGENTS.md で確かめる（本物の ~/.codex/AGENTS.md に左右されない）。
// 今の版は、本物の template-versions.json から読む（決め打ちしない）
{
	const versionsPath = path.join(here, '..', '..', '..', 'template-versions.json');
	const current = JSON.parse(fs.readFileSync(versionsPath, 'utf8'))['codex-agents'].version;
	const markLine = (v) => `<!-- ai-team: codex-agents v${v} -->`;
	const NOTICE = 'invoke-codex: お知らせ（止めていません）：';
	const agentsBody = '# Global Rules（健さん）\n\n本文\n';

	// versionsText：仮のラッパーの置き場所（template-versions.json を差し替えられる）で呼ぶときの中身。null なら json を置かない。undefined なら本物の置き場所で呼ぶ
	function runNotice(mode, agentsText, { versionsText = undefined, container = false } = {}) {
		const ctx = makeRepo();
		commitAll(ctx.git, 'init');
		const home = path.join(root, `codex-home-notice-${caseNo}`);
		fs.mkdirSync(home);
		if (agentsText !== null) fs.writeFileSync(path.join(home, 'AGENTS.md'), agentsText);
		let wrapperPath = wrapper;
		if (versionsText !== undefined) {
			try {
				wrapperPath = makeWrapperTree('junction');
			} catch {
				throw Object.assign(new Error('ジャンクションを作れない環境'), { skip: true });
			}
			// ラッパーが読むのは、ファイルの親（scripts）から3階層上（仮のプラグインの根）
			const treeVersions = path.join(path.resolve(path.dirname(wrapperPath), '..', '..', '..'), 'template-versions.json');
			if (versionsText !== null) fs.writeFileSync(treeVersions, versionsText);
		}
		const args = ['-Mode', mode, '-WorkingDirectory', ctx.repo];
		if (mode === 'consult') args.push('-PromptFile', promptFile);
		if (mode === 'image') {
			ctx.write('ok.png', 'x');
			args.push('-PromptFile', promptFile, '-Image', 'ok.png');
		}
		if (container) args.push('-Container');
		const r = runNode(wrapperPath, args, { cwd: ctx.repo, env: { ...ctx.env, CODEX_HOME: home } });
		const stderr = r.stderr || '';
		return { code: r.status, stdout: r.stdout || '', stderr, called: fs.existsSync(ctx.mark), notices: stderr.split(/\r?\n/).filter((l) => l.includes(NOTICE)) };
	}

	function noticeCase(name, fn) {
		try {
			const [ok, info] = fn();
			report(`お知らせ: ${name}`, ok, info);
		} catch (e) {
			if (e && e.skip) {
				console.log(`skip お知らせ: ${name}（ジャンクションを作れない環境）`);
				return;
			}
			report(`お知らせ: ${name}`, false, String(e.message));
		}
	}
	const nd = (r) => `(code=${r.code} called=${r.called} stderr=${r.stderr.trim().slice(0, 300)})`;
	const same = (r) => r.code === 0 && r.called && /^fake reply\s*$/m.test(r.stdout);

	noticeCase('今の版なら、出ない（終了コードと返事は今までどおり）', () => {
		const r = runNotice('consult', `${markLine(current)}\n${agentsBody}`);
		return [r.notices.length === 0 && same(r), nd(r)];
	});

	if (current >= 1) {
		noticeCase('古い版なら、1行出る（古い版・今の版・写し直す元が分かる）。終了コードと返事は今までどおり', () => {
			const r = runNotice('consult', `${markLine(current - 1)}\n${agentsBody}`);
			const line = r.notices[0] || '';
			const ok = r.notices.length === 1 && line.includes(`この写し：v${current - 1}`) && line.includes(`今の版：v${current}`) && line.includes('repo-files/codex/AGENTS.md') && line.includes('AGENTS.md）が、テンプレートの古い版です') && line.includes('まーちゅうに伝えてください') && same(r);
			return [ok, nd(r)];
		});
	}

	noticeCase('印が無ければ「印なし」と出る（review でも出る）', () => {
		const r = runNotice('review', agentsBody);
		return [r.notices.length === 1 && r.notices[0].includes('この写し：印なし') && r.code === 0 && r.called, nd(r)];
	});

	noticeCase('check でも、古ければ出る。終了コード 0 で CHECK: ok は今までどおり', () => {
		const r = runNotice('check', agentsBody);
		return [r.notices.length === 1 && r.code === 0 && !r.called && /^CHECK: ok/m.test(r.stdout), nd(r)];
	});

	noticeCase('コンテナの節の印だけの写しは「印なし」と扱う', () => {
		const r = runNotice('consult', `<!-- ai-team: container-review v${current} -->\n${agentsBody}`);
		return [r.notices.length === 1 && r.notices[0].includes('この写し：印なし') && same(r), nd(r)];
	});

	noticeCase('ファイルが無いとき、check では出ない', () => {
		const r = runNotice('check', null);
		return [r.notices.length === 0 && r.code === 0 && /^CHECK: ok/m.test(r.stdout), nd(r)];
	});

	noticeCase('ファイルが無いとき、consult では「ありません」と出る。終了コードと返事は今までどおり', () => {
		const r = runNotice('consult', null);
		return [r.notices.length === 1 && r.notices[0].includes('がありません') && r.notices[0].includes('「導入」の「PC ごとに1回」の3') && same(r), nd(r)];
	});

	noticeCase('古い写しなら、image でも1行出る（image は IMAGE_PATH が無いので終了コード 2 で止まる）', () => {
		const r = runNotice('image', agentsBody);
		return [r.notices.length === 1 && r.notices[0].includes('この写し：印なし') && r.code === 2 && r.called, nd(r)];
	});

	noticeCase('-Container で AGENTS.md が無いとき、お知らせの行は出ない（止まってよい）', () => {
		const r = runNotice('review', null, { container: true });
		return [r.notices.length === 0, nd(r)];
	});

	noticeCase('古い写しのお知らせに、健さんを使わないなら気にしなくてよいと書いてある', () => {
		const r = runNotice('consult', agentsBody);
		return [r.notices.length === 1 && r.notices[0].includes('気にしなくてよい') && same(r), nd(r)];
	});

	noticeCase('UTF-16LE（BOM 付き）の今の版の印を読む（出ない）', () => {
		const r = runNotice('consult', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${markLine(current)}\r\n${agentsBody}`, 'utf16le')]));
		return [r.notices.length === 0 && same(r), nd(r)];
	});

	noticeCase('新しい版（プラグインが古い）なら、出ない', () => {
		const r = runNotice('consult', `${markLine(current + 1)}\n${agentsBody}`);
		return [r.notices.length === 0 && same(r), nd(r)];
	});

	if (current >= 1) {
		noticeCase('同じ名前の印が2つあれば、小さい版を採る（古い扱いで出る）', () => {
			const r = runNotice('consult', `${markLine(current)}\n${agentsBody}\n${markLine(current - 1)}\n`);
			return [r.notices.length === 1 && r.notices[0].includes(`この写し：v${current - 1}`), nd(r)];
		});
	}

	noticeCase('BOM と CRLF でも、印を読む（今の版なら出ない）', () => {
		const r = runNotice('consult', `\uFEFF${markLine(current)}\r\n# Global Rules（健さん）\r\n`);
		return [r.notices.length === 0 && same(r), nd(r)];
	});

	noticeCase('印は1行目でなくても読む', () => {
		const r = runNotice('consult', `# 自分用の見出し\n${markLine(current)}\n${agentsBody}`);
		return [r.notices.length === 0 && same(r), nd(r)];
	});

	// 仮の置き場所に置いた json を、ラッパーが本当に読んでいるか（下の「出さない」の確かめが、置き場所の取り違えで通らないように）
	noticeCase('仮の置き場所の template-versions.json を読む（印なしなら出す）', () => {
		const r = runNotice('consult', agentsBody, { versionsText: j({ 'codex-agents': { version: current, sha256: '' } }) });
		return [r.notices.length === 1 && same(r), nd(r)];
	});

	for (const [label, text] of [
		['無い', null],
		['JSON として壊れている', '{ not json'],
		['形が違う（version が文字列）', j({ 'codex-agents': { version: '1' } })],
		['形が違う（version が負）', j({ 'codex-agents': { version: -1 } })],
		['形が違う（codex-agents が無い）', j({ ganesha: { version: 1 } })],
	]) {
		noticeCase(`template-versions.json が${label}なら、出さず、止まらない`, () => {
			const r = runNotice('consult', agentsBody, { versionsText: text });
			return [r.notices.length === 0 && same(r), nd(r)];
		});
	}
}

finish();
