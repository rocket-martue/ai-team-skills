#!/usr/bin/env node
// invoke-codex.mjs
// Claude Code（ガネーシャ・メジェド）から Codex CLI（健さん）を呼ぶラッパー。Windows・Mac・Linux で動く（#100）。
// モードは consult（読むだけの相談）・review（読むだけのレビュー）・image（画像の生成）の3つだけ。
// と、codex を呼ばない check（秘密情報と設定ファイルの確かめだけ。allow が効くかを、Codex の枠を使わずに確かめるため）。
// 実装（ファイルの書き換え）は頼まない。返事は標準出力に出すだけで、保存しない。
// この PC で動く健さんの sandbox は常に read-only。review・check に -Container を付けると、Docker のコンテナの中で動かし、
// 健さんにテストも打たせる（コンテナの中だけ workspace-write。#99。流れは docs/tasks/archive/codex-container/plan.md）。
//
// 呼び方（リポジトリの根から、Bash ツールで）:
//   node "${CLAUDE_PLUGIN_ROOT}/skills/codex/scripts/invoke-codex.mjs" -Mode consult -PromptFile <一時ファイル>
//
// 引数の名前は、前の invoke-codex.ps1 と同じ（-Mode・-PromptFile・-WorkingDirectory・-Image・-Base・-Task）と、値を取らない -Container。
// 大文字小文字の違いは受ける。略した形（-M など）は受けない。
//
// 終了コード: 0 = 成功 / 1 = 呼ぶ前の確認で止めた / 2 = image で画像のパスが取れなかった / それ以外 = codex の終了コード

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const isWindows = process.platform === 'win32';

// 止めるときに投げる。一番外で受けて、後始末（finally）を通してから終了コードを決める
// （process.exit を途中で呼ぶと、finally の後始末も、標準出力の書き出しも済まないことがあるため）
class Stop extends Error {
	constructor(message, code = 1) {
		super(message);
		this.code = code;
	}
}

function stopWrapper(message, code = 1) {
	throw new Stop(message, code);
}

// パスの比べ方は2つある。共有モジュール（hooks/ai-team-config.mjs）の2つのそろえ方と対になっている
// （ここでは共有モジュールを import しない。確かめは子プロセスの CLI で行うため）。
//
// - sameCaseFolded：Windows と Mac（既定の APFS）で大文字小文字をそろえて比べる。共有モジュールの forMatch と同じ。
//   取り違えると止める側に倒れる比べ方（参照画像と出力が同じか）に使う
// - sameLocation・isUnderLocation：Windows だけそろえる。共有モジュールの forPath と同じ。場所の判定に使う
//   （設定を読む根を重ねないため・生成画像の保存先の下か）。Mac には大文字小文字を区別する APFS もあり、
//   別の場所の Repo と repo を同じと見ると、設定を読み落としたり、保存先の外の画像を受け入れたりするため（#100）
const foldsForMatch = isWindows || process.platform === 'darwin';
function sameCaseFolded(a, b) {
	return foldsForMatch ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function sameLocation(a, b) {
	return isWindows ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function isUnderLocation(child, parentWithSep) {
	return isWindows ? child.toLowerCase().startsWith(parentWithSep.toLowerCase()) : child.startsWith(parentWithSep);
}

// 一時ディレクトリを、持ち主だけが読み書きできる形で作る（Linux の /tmp は共有なので、
// codex の進み具合（読んだコードや差分が入る）をほかのユーザーに読ませないため）。
// Windows は前と同じく %TEMP%\claude\ の下（%TEMP% はユーザーごと）。Mac・Linux は共有の名前のフォルダ（/tmp/claude）を挟まず、
// 一時ディレクトリの直下に作る（先にほかのユーザーが /tmp/claude を作っていると、その下に作れないため）
function makePrivateTempDir(prefix) {
	if (isWindows) {
		const parent = path.join(os.tmpdir(), 'claude');
		fs.mkdirSync(parent, { recursive: true });
		return fs.mkdtempSync(path.join(parent, prefix));
	}
	return fs.mkdtempSync(path.join(os.tmpdir(), `claude-${prefix}`));
}

// ---- 引数 ----

const OPTIONS = ['Mode', 'PromptFile', 'WorkingDirectory', 'Image', 'Base', 'Task'];
// 値を取らない旗（前・間・後ろのどこに置いても、次の語を値として食わない）
const FLAGS = ['Container'];
const MODES = ['consult', 'review', 'image', 'check'];

function parseArgs(argv) {
	const opts = { Mode: '', PromptFile: '', WorkingDirectory: '', Image: '', Base: '', Task: '', Container: false };
	for (let i = 0; i < argv.length; i++) {
		const token = argv[i];
		const flag = token.startsWith('-') ? FLAGS.find((f) => `-${f}`.toLowerCase() === token.toLowerCase()) : undefined;
		if (flag !== undefined) {
			opts[flag] = true;
			continue;
		}
		const name = token.startsWith('-') ? OPTIONS.find((o) => `-${o}`.toLowerCase() === token.toLowerCase()) : undefined;
		if (name === undefined) stopWrapper(`知らない引数です: ${token}（使えるのは ${[...OPTIONS, ...FLAGS].map((o) => `-${o}`).join('・')}）`);
		if (i + 1 >= argv.length) stopWrapper(`${token} の値がありません。`);
		opts[name] = argv[++i];
	}
	const mode = MODES.find((m) => m === opts.Mode.toLowerCase());
	if (mode === undefined) stopWrapper(`-Mode は ${MODES.join('・')} のどれかにしてください: ${opts.Mode}`);
	opts.Mode = mode;
	if (opts.Container && mode !== 'review' && mode !== 'check') stopWrapper('-Container を付けられるのは review と check だけです。');
	// 基準ブランチの名前は git・codex の引数としてそのまま渡る。- で始まると、オプション（--output=x など）として読まれるため止める
	if (opts.Base.trim().startsWith('-')) stopWrapper(`基準ブランチの名前が - で始まっています: ${opts.Base}`);
	// -Task は使わない（返事を保存していたころのタスク名）。古い呼び方（gh-skills の gh-pr など）で渡されても止めないよう、受け取って捨てる
	return opts;
}

// ---- codex の探し方 ----
// Windows：PATH から codex を探し、.exe ならそのまま起動する。npm のシム（.cmd・.ps1）なら、隣の
// node_modules/@openai/codex/bin/codex.js を今の node で直接起動する（シェルを通さない。実行ポリシーで止まらず、
// .cmd を通したときの引数の引用の崩れも無い）。隣に無いシム（pnpm・bun などで入れた）は飛ばして PATH の後ろも探し、
// 最後まで使えるものが無ければ、見つけたシムと直し方を出して止める。
// Mac・Linux：PATH の codex をそのまま起動する。
// どちらも、PATH の相対の項目（. など）は飛ばす（今いるフォルダに置かれた codex を拾って起動しないため。findDocker と同じ）。
function findCodex() {
	const dirs = (process.env.PATH || '').split(path.delimiter).filter((d) => d.trim() !== '' && path.isAbsolute(d));
	let skippedShim = null;
	for (const dir of dirs) {
		if (isWindows) {
			const exe = path.join(dir, 'codex.exe');
			if (isFile(exe)) return { command: exe, prefix: [] };
			const shim = ['codex.cmd', 'codex.ps1', 'codex'].map((n) => path.join(dir, n)).find(isFile);
			if (shim !== undefined) {
				const js = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
				if (isFile(js)) return { command: process.execPath, prefix: [js] };
				if (skippedShim === null) skippedShim = shim;
			}
		} else {
			const bin = path.join(dir, 'codex');
			if (isExecutable(bin)) return { command: bin, prefix: [] };
		}
	}
	if (skippedShim !== null) {
		stopWrapper(`codex のシム（${skippedShim}）の隣に node_modules/@openai/codex/bin/codex.js がありません（pnpm・bun などで入れたときの形）。npm install -g @openai/codex で入れ直すか、codex.exe を PATH に置いてください。`);
	}
	return null;
}

function isFile(p) {
	try {
		return fs.statSync(p).isFile();
	} catch {
		return false;
	}
}

function isExecutable(p) {
	try {
		fs.accessSync(p, fs.constants.X_OK);
		return fs.statSync(p).isFile();
	} catch {
		return false;
	}
}

// git の頭に付ける引数。-Container のときは、fsmonitor のフックを動かさず、索引も書き戻さない（D12。#99）
let gitPrefix = [];

// git を呼ぶ（失敗しても例外にせず、終了コードと出力を返す）
// env を渡すと、今の環境に重ねる（エラーの文を英語で読むため）
function git(args, cwd, env) {
	const r = gitRaw(args, cwd, env);
	return { code: r.code, stdout: r.stdout.toString('utf8'), stderr: r.stderr.toString('utf8') };
}

// 出力をバイト列のまま返す（差分は、元のファイルのバイトのまま渡すため）
function gitRaw(args, cwd, env) {
	const r = spawnSync('git', [...gitPrefix, ...args], { cwd, maxBuffer: 1024 * 1024 * 1024, ...(env ? { env: { ...process.env, ...env } } : {}) });
	return { code: r.status === null ? 1 : r.status, stdout: r.stdout || Buffer.alloc(0), stderr: r.stderr || Buffer.alloc(0) };
}

// メインのチェックアウト（worktree list の1件目）の根。worktree から呼ばれても、そこの設定ファイルも読むため。
// -z で読む（名前に改行・末尾の空白があっても崩れないように）。求められなければ、作業の根に黙って戻らず止める
// （メインの根の設定ファイルを読み落とすため）。ただし Git のリポジトリでないフォルダ（consult は通す。#97）は、作業の根だけで進める
function getMainRoot(repoRoot) {
	// エラーの文で見分けるので、git の文を英語にそろえる
	const english = { LC_ALL: 'C', LANGUAGE: 'C' };
	const r = git(['-C', repoRoot, 'worktree', 'list', '--porcelain', '-z'], repoRoot, english);
	if (r.code !== 0) {
		// -z は Git 2.36 から。古い git は知らない（-z 無しで読み直す仕組みは作らない）
		if (/unknown (switch|option)/i.test(r.stderr)) stopWrapper('Git 2.36 以降が要ります（git worktree list の -z を使います）。');
		const inside = git(['-C', repoRoot, 'rev-parse', '--is-inside-work-tree'], repoRoot, english);
		if (inside.code !== 0) {
			// リポジトリでないと分かるのは、この文があるときだけ（safe.directory・git が無い、などは止める）
			if (/not a git repository/i.test(inside.stderr)) return repoRoot;
			stopWrapper(`git でリポジトリかを確かめられません（safe.directory の設定や git の入れ方を見てください）: ${repoRoot} ${inside.stderr.trim()}`);
		}
		stopWrapper(`メインのチェックアウトの場所を求められません（git worktree list が失敗しました）: ${repoRoot}`);
	}
	const first = r.stdout.split('\0').find((f) => f.startsWith('worktree '));
	if (first === undefined) stopWrapper(`メインのチェックアウトの場所を求められません（git worktree list の出力を読めませんでした）: ${repoRoot}`);
	const main = path.resolve(first.slice('worktree '.length));
	if (!isDirectory(main)) stopWrapper(`メインのチェックアウトの場所がディレクトリではありません: ${main}`);
	return main;
}

function isDirectory(p) {
	try {
		return fs.statSync(p).isDirectory();
	} catch {
		return false;
	}
}

// 健さんが -WorkingDirectory の下を読めるので、認証情報や設定が入るホームの下の場所は指させない（そのもの・中のどちらも）。
// 見たままのパスと、リンクをたどった実体のパスの両方を、守る場所（見たままと実体の両方）と比べる。
// 実体は fs.realpathSync.native で取る（Windows の 8.3 の短い名前（CODEX~1）は、JS 版の realpathSync では展開されないため）。
// 大文字小文字は Windows・Mac でそろえる（sameCaseFolded。取り違えると止める側に倒れる）。CODEX_HOME を別の場所にしていれば、そこも守る
const SENSITIVE_HOME_DIRS = ['.codex', '.ssh', '.aws', '.gnupg', '.config/gh', '.claude'];

function realNative(p) {
	try {
		return fs.realpathSync.native(p);
	} catch {
		return null;
	}
}

function withSep(p) {
	return p.endsWith(path.sep) ? p : p + path.sep;
}

function isUnderFolded(child, parent, fold = foldsForMatch) {
	const a = withSep(child);
	const b = withSep(parent);
	return fold ? a.toLowerCase().startsWith(b.toLowerCase()) : a.startsWith(b);
}

// 見たままのパスと実体（取れれば）
function pathVariants(p) {
	const out = [path.resolve(p)];
	const real = realNative(p);
	if (real !== null) out.push(real);
	return out;
}

function homeVariants() {
	return pathVariants(os.homedir());
}

// 守る場所：[{ label, loc }]。守る場所そのものがリンクなら、リンク先も入れる（リンク先を直接渡すとすり抜けるため）
function protectedLocations() {
	const out = [];
	// codex：Codex の場所（ホームの .codex・CODEX_HOME）か。生成画像の例外で外すのは、この場所の守りだけ
	const add = (label, loc, codex = false) => {
		for (const v of pathVariants(loc)) out.push({ label, loc: v, codex });
	};
	for (const h of homeVariants()) {
		for (const name of SENSITIVE_HOME_DIRS) add(`ホームの ${name}`, path.join(h, ...name.split('/')), name === '.codex');
	}
	if ((process.env.CODEX_HOME || '').trim() !== '') add('CODEX_HOME の場所', path.resolve(process.env.CODEX_HOME), true);
	return out;
}

// p（そのもの・中）が守る場所に当たれば、その名前を返す（無ければ null）。skipCodex なら、Codex の場所の守りだけ外す
function sensitiveLocation(p, skipCodex = false) {
	const candidates = pathVariants(p);
	for (const { label, loc, codex } of protectedLocations()) {
		if (skipCodex && codex) continue;
		if (candidates.some((c) => sameCaseFolded(c, loc) || isUnderFolded(c, loc))) return label;
	}
	return null;
}

// -WorkingDirectory が、ホームそのもの・その祖先（C:\Users・ドライブの根）なら true。下に認証情報の場所を全部含むため
function isHomeOrAncestor(dir) {
	const candidates = pathVariants(dir);
	return homeVariants().some((h) => candidates.some((c) => sameCaseFolded(c, h) || isUnderFolded(h, c)));
}

function checkWorkingDirectory(dir) {
	const sensitive = sensitiveLocation(dir);
	if (sensitive !== null) stopWrapper(`作業の根が${sensitive}の中を指しています（認証情報や設定が入る場所を、健さんに読ませません）: ${dir}`);
	if (isHomeOrAncestor(dir)) stopWrapper(`作業の根がホームそのもの（かその上のフォルダ）を指しています（下に認証情報や設定が入る場所を全部含むため、健さんに読ませません）: ${dir}`);
}

// 共有モジュールの check に渡すパス（リポジトリの根からの相対。区切りは /）。根の中なら相対パス、外なら絶対パス
// 根の中かは、Windows・Mac で大文字小文字をそろえて見る（sameCaseFolded と同じ。Mac の既定の APFS で根の綴りが違っても相対にする。当たりやすくなる側）
// 区切りの `\` を `/` にするのは Windows だけ（Linux・Mac の `\` は名前の文字。共有モジュールの toSlash と同じ。#107）。windows は確かめのために差し替えられる
export function relOrAbs(p, base, fold = foldsForMatch, windows = isWindows) {
	const rel = isUnderFolded(p, base, fold) ? p.slice(withSep(base).length) : p;
	return windows ? rel.replace(/\\/g, '/') : rel;
}

// 健さんに送るファイル（頼みの文・参照画像）を照らすパス。見たままのパスと、リンクをたどった実体のパスの両方を、
// 照らす根（作業の根・メインの根。見たままと実体）からの相対パス（と、根の外なら絶対パス）にしたもの。
// 設定の private/** のような先頭からのグロブは、そのファイルが入っているチェックアウトの根からの相対でないと当たらないため
// real は、入力（.. を畳む前）に fs.realpathSync.native をかけたもの。送るのも読むのもこの実体なので、照らすファイルと送るファイルがずれない
function secretCandidates(file, checkRoots) {
	const bases = [];
	for (const r of checkRoots) bases.push(r, realNative(r));
	const seen = path.resolve(file.seen);
	const out = new Set();
	for (const base of bases.filter((b) => b !== null)) {
		out.add(relOrAbs(seen, base));
		out.add(relOrAbs(file.real, base));
	}
	return [...out];
}

// 健さんが作った画像（<CODEX_HOME>/generated_images/ の下。実体で比べる）か。-Image に限り、守る場所の照らしから外す。
// 通す側の判定なので、場所の判定（Windows だけそろえる）で比べる（Mac の大文字小文字を区別する APFS で、
// GENERATED_IMAGES のような別のフォルダを同じと見て通さないため）
function isGeneratedImage(real) {
	const dir = path.resolve(codexHome(), 'generated_images');
	const dirs = [dir, realNative(dir)].filter((d) => d !== null);
	return dirs.some((d) => isUnderLocation(real, d.endsWith(path.sep) ? d : d + path.sep) && !sameLocation(real, d));
}

// 送るファイルを決める：入力のまま実体を取る（path.resolve で .. を畳むと、リンクの先の親ではなく見たままの親になりずれるため）
function resolveSendFile(input, what) {
	const real = realNative(input);
	if (real === null || !isFile(real)) stopWrapper(`${what}が見つかりません: ${input}`);
	return { seen: input, real };
}

// 頼みの文の頭（最初の空でない行）は、呼んだ人の名前で始める決まり（SKILL.md）。健さんの AGENTS.md は、この頭が無いと
// 「まーちゅうが直接使うとき」として、範囲の制限と「秘密情報を開かない」を外す。呼び名（names）を変えていても、頭は既定の名前
const PROMPT_SENDERS = ['ガネーシャから', 'メジェドから'];
function checkPromptHeader(prompt) {
	const first = prompt.split(/\r?\n/).find((l) => l.trim() !== '');
	// 前後の空白を外してから見る（行頭の空白・全角空白があっても通す）
	if (first === undefined || !PROMPT_SENDERS.some((s) => first.trim().startsWith(s))) {
		stopWrapper(`頼みの文の頭（最初の空でない行）が「${PROMPT_SENDERS.join('」か「')}」で始まっていません。この頭が無いと、健さんの決まりのうち範囲の制限と「秘密情報を開かない」が外れるため、呼びません。`);
	}
}

// UTF-8 で読む（頭の BOM は外す。前の .ps1 の ReadAllText と同じ）
function readUtf8(p) {
	return fs.readFileSync(p, 'utf8').replace(/^﻿/, '');
}

// codex を呼ぶ。進み具合の出力はメモリに溜めず一時ファイルに流し（出力の上限で途中で止めないため）、
// 失敗したときだけ末尾 20 行を出す
function invokeCodex(codex, args, { stdin = null, cwd, workDir }) {
	const logFile = path.join(workDir, 'codex-output.log');
	const fd = fs.openSync(logFile, 'w', 0o600);
	let r;
	try {
		r = spawnSync(codex.command, [...codex.prefix, ...args], {
			cwd,
			input: stdin === null ? undefined : Buffer.from(stdin, 'utf8'),
			stdio: [stdin === null ? 'ignore' : 'pipe', fd, fd],
		});
	} finally {
		fs.closeSync(fd);
	}
	const code = r.status === null ? 1 : r.status;
	if (code !== 0) {
		process.stderr.write(`invoke-codex: codex が終了コード ${code} で終わりました。最後の出力:\n`);
		if (r.error) process.stderr.write(`  ${r.error.message}\n`);
		const log = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter((l, i, all) => !(i === all.length - 1 && l === ''));
		for (const line of log.slice(-20)) process.stderr.write(`  ${line}\n`);
	}
	return code;
}

// 共有モジュールの check を呼ぶ。paths は照らすパスの一覧（リポジトリの根からの相対）。
// 返り値の code は共有モジュールの終了コード（0・1・2・3）、out は --out に書かれたもの
function runConfigCheck(configModule, checkRoots, paths) {
	const checkDir = makePrivateTempDir('codex-check-');
	try {
		const checkPathsFile = path.join(checkDir, 'paths.bin');
		const checkOutFile = path.join(checkDir, 'out.txt');
		// NUL 区切りの UTF-8（BOM なし）。標準入出力を通さず、ファイルで渡す
		fs.writeFileSync(checkPathsFile, Buffer.from(paths.join('\0'), 'utf8'));
		const nodeArgs = [configModule, 'check'];
		for (const root of checkRoots) nodeArgs.push('--root', root);
		nodeArgs.push('--paths-file', checkPathsFile, '--out', checkOutFile);
		const r = spawnSync(process.execPath, nodeArgs, { stdio: ['ignore', 'inherit', 'inherit'] });
		// 頭の U+FEFF は外さずに読む（1行目は当たったパスのことがあり、パスが U+FEFF で始まると照合が外れるため）
		return { code: r.status === null ? 1 : r.status, out: isFile(checkOutFile) ? fs.readFileSync(checkOutFile, 'utf8') : '' };
	} finally {
		fs.rmSync(checkDir, { recursive: true, force: true });
	}
}

// ---- コンテナの中のレビュー（-Container。#99） ----
// 流れと、その理由は docs/tasks/archive/codex-container/plan.md。番号は計画の「流れ」の番号。

const IMAGE_NAME = 'ai-team-codex';
const LOGIN_VOLUME = 'ai-team-codex-home';
const LABEL = 'ai-team-codex=1';
// 健さんの AGENTS.md に、コンテナのレビューの決まりが入っているかの印（repo-files/codex/AGENTS.md の節の頭）
const AGENTS_MARK = '<!-- ai-team: container-review v1 -->';
// 健さんのコンテナで打つ、決まった文字列のコマンド。リポジトリから来るものは入れない（config.toml の値は "$@" で渡す）。
// 頭で、準備のコンテナが /work/repo をリンクにすり替えていないかを確かめ、すり替えていれば 97 で終わる
const REVIEW_SCRIPT = '[ -d /work/repo ] && [ ! -L /work/repo ] || exit 97; exec codex exec --ephemeral --color never --skip-git-repo-check -s workspace-write -C /work/repo -o /review/out/last-message.md "$@" - < /review/prompt.md';
const SWAPPED_REPO = 97;
// 名前に入っていたら止める文字（制御文字・U+2028・U+2029）
const BAD_NAME = /[\u0000-\u001f\u007f\u2028\u2029]/;

// docker を PATH から探し、見つけた場所を確かめて、その絶対パスで起動する（名前だけで起動すると、どこの docker かを確かめられないため。
// PATH の相対の項目は飛ばす）。無ければ null
function findDocker() {
	const name = isWindows ? 'docker.exe' : 'docker';
	for (const dir of (process.env.PATH || '').split(path.delimiter).filter((d) => d.trim() !== '' && path.isAbsolute(d))) {
		const bin = path.join(dir, name);
		if (isWindows ? isFile(bin) : isExecutable(bin)) return bin;
	}
	return null;
}

// docker の呼び方。テストは run() の deps.docker で偽物に差し替える（環境変数などの、リポジトリの設定から差し込める口は作らない）
function realDocker(args, opts = {}) {
	const bin = findDocker();
	if (bin === null) stopWrapper('docker が見つかりません。Docker Desktop（か Docker Engine）を入れて起動してください（devcontainer の中では、Docker が使えなければ -Container は使えません）。');
	return spawnSync(bin, args, { maxBuffer: 64 * 1024 * 1024, ...opts });
}

function codexHome() {
	return (process.env.CODEX_HOME || '').trim() === '' ? path.join(os.homedir(), '.codex') : process.env.CODEX_HOME;
}

// config.toml の最上位（最初の [表] より前）の model・model_reasoning_effort を、-c の値として返す
function modelOverrides() {
	const file = path.join(codexHome(), 'config.toml');
	if (!isFile(file)) return [];
	const out = [];
	for (const line of readUtf8(file).split(/\r?\n/)) {
		if (/^\s*\[/.test(line)) break;
		const m = line.match(/^\s*(model|model_reasoning_effort)\s*=\s*"([^"\\]*)"\s*(#.*)?$/);
		if (m) out.push('-c', `${m[1]}=${JSON.stringify(m[2])}`);
	}
	return out;
}

// docker を包む。向き先（--context）を固定し、見つからないときは止める
function makeDocker(deps) {
	const call = deps.docker || realDocker;
	let ctxArgs = [];
	const run = (args, opts = {}) => {
		const r = call([...ctxArgs, ...args], opts);
		if (r.error && r.error.code === 'ENOENT') stopWrapper('docker が見つかりません。Docker Desktop（か Docker Engine）を入れて起動してください（devcontainer の中では、Docker が使えなければ -Container は使えません）。');
		return { code: r.status === null ? 1 : r.status, stdout: r.stdout ? r.stdout.toString('utf8') : '' };
	};
	return {
		run,
		setContext(args) {
			ctxArgs = args;
		},
		// 出力を一時ファイルに流し、失敗したときだけ末尾 20 行を出す（codex の進み具合や npm ci の出力を溜めないため）
		logged(args, logFile, label) {
			const fd = fs.openSync(logFile, 'w', 0o600);
			let r;
			try {
				r = run(args, { stdio: ['ignore', fd, fd] });
			} finally {
				fs.closeSync(fd);
			}
			if (r.code !== 0 && r.code !== SWAPPED_REPO) {
				process.stderr.write(`invoke-codex: ${label}が終了コード ${r.code} で終わりました。最後の出力:\n`);
				const log = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter((l, i, all) => !(i === all.length - 1 && l === ''));
				for (const line of log.slice(-20)) process.stderr.write(`  ${line}\n`);
			}
			return r.code;
		},
	};
}

// 2. この PC の codex の版と、AGENTS.md（印の行）を確かめる
function checkCodexForContainer(codex) {
	const v = spawnSync(codex.command, [...codex.prefix, '--version'], { encoding: 'utf8' });
	const m = (v.stdout || '').match(/(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/);
	if (v.status !== 0 || !m) stopWrapper('codex の版が分かりません（codex --version が失敗しました）。');
	// イメージのタグに使えない文字（+ など）を含む版は扱わない
	if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(m[1])) stopWrapper(`codex の版（${m[1]}）は、イメージのタグに使えない文字を含むので、-Container を使いません。`);
	const agents = path.join(codexHome(), 'AGENTS.md');
	if (!isFile(agents)) stopWrapper(`健さんの決まり（${agents}）がありません。README の「PC ごとに1回」のとおりに置いてください。`);
	if (!readUtf8(agents).includes(AGENTS_MARK)) {
		stopWrapper(`健さんの決まり（${agents}）に、コンテナの中のレビューの節（${AGENTS_MARK} の行で始まる節）がありません。README のとおりに、テンプレートからその節を写してください。`);
	}
	return { version: m[1], agents };
}

// 7〜9. docker の向き先・イメージ・ログインを確かめる。返り値はイメージの名前
function prepareDocker(docker, version, workDir) {
	if ((process.env.DOCKER_CONTEXT || '') !== '') stopWrapper('DOCKER_CONTEXT があるときは -Container を使いません（向き先の決まり方が分かれるため）。消してから呼んでください。');
	// この PC を指す形だけ。unix:// はソケットのファイル。npipe はホストが「.」のときだけ（npipe:////<別の PC>/pipe/… は別の PC を指すため）
	const local = (h) => /^unix:\/\//.test(h) || /^npipe:(\/\/|\\\\)[\\/]{2}\.[\\/]pipe[\\/]/i.test(h);
	const host = process.env.DOCKER_HOST || '';
	if (host !== '') {
		if (!local(host)) stopWrapper(`DOCKER_HOST（${host}）がこの PC を指していません。作業ツリーとログインを別のマシンに送らないよう、-Container を使いません。`);
	} else {
		const show = docker.run(['context', 'show']);
		const name = show.stdout.trim();
		if (show.code !== 0 || name === '') stopWrapper('docker の context が分かりません（docker context show が失敗しました）。');
		const inspect = docker.run(['context', 'inspect', name, '--format', '{{.Endpoints.docker.Host}}']);
		if (inspect.code !== 0 || !local(inspect.stdout.trim())) {
			stopWrapper(`docker の向き先（context ${name}: ${inspect.stdout.trim()}）がこの PC ではありません。作業ツリーとログインを別のマシンに送らないよう、-Container を使いません。`);
		}
		// 以後の docker は全部この context に固定する（途中で既定の context が変わっても、向き先を変えない）
		docker.setContext(['--context', name]);
	}
	if (docker.run(['info', '--format', '{{.ServerVersion}}']).code !== 0) stopWrapper('Docker が動いていません（docker info が失敗しました）。Docker Desktop を起動してから呼んでください。');

	const image = `${IMAGE_NAME}:${version}`;
	if (docker.run(['image', 'inspect', image]).code !== 0) {
		// build のコンテキストは、プラグインの中のこのフォルダだけ（対象のリポジトリを渡さない）
		const context = path.resolve(here, '..', 'container');
		const code = docker.logged(['build', '-t', image, '--build-arg', `CODEX_VERSION=${version}`, context], path.join(workDir, 'docker-build.log'), 'イメージの作成（docker build）');
		if (code !== 0) stopWrapper(`イメージ ${image} を作れませんでした（npm に @openai/codex@${version} が無いかもしれません）。`);
		// ほかの版のイメージを消す。消せなければ（強制終了で残ったコンテナが使っているなど）、続けて知らせる
		const list = docker.run(['image', 'ls', IMAGE_NAME, '--format', '{{.Repository}}:{{.Tag}}']);
		for (const old of list.stdout.split(/\r?\n/).map((s) => s.trim()).filter((s) => s !== '' && s !== image)) {
			if (docker.run(['image', 'rm', old]).code !== 0) process.stderr.write(`invoke-codex: 前の版のイメージ ${old} を消せませんでした。残ったコンテナを消してから docker image rm ${old} で消してください。\n`);
		}
	}

	if (docker.run(['run', '--rm', '--label', LABEL, '-v', `${LOGIN_VOLUME}:/root/.codex`, image, 'codex', 'login', 'status']).code !== 0) {
		stopWrapper(`コンテナ用のログインがありません。README の「コンテナでのレビュー」のとおりに、ChatGPT の設定でデバイスコードのサインインを一時的にオンにしてから、次を打ってログインしてください:\n  docker run --rm -it -v ${LOGIN_VOLUME}:/root/.codex ${image} codex login --device-auth`);
	}
	return image;
}

// 4〜6. 送るものを決め、名前で確かめてから写す。返り値は未追跡のファイルの一覧
function makeSnapshot(top, compare, workDir, configModule, checkRoots) {
	// 4. 差分：パスの一覧（raw）と差分を、1回の git で一緒に作る
	const diff = gitRaw(['-c', 'core.quotePath=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false',
		'diff', '--patch-with-raw', '-z', '--no-ext-diff', '--no-color', '--no-textconv', '--no-renames', '--submodule=short',
		'--src-prefix=a/', '--dst-prefix=b/', compare, '--'], top);
	if (diff.code !== 0) stopWrapper(`git diff が失敗しました: ${top}`);
	const diffPaths = [];
	const buf = diff.stdout;
	let pos = 0;
	// 頭は「:<メタ>\0<パス>\0」の並び。尽きたところに空の項目（\0）が1つあり、その次からが差分
	while (pos < buf.length && buf[pos] === 0x3a) {
		const metaEnd = buf.indexOf(0, pos);
		const pathEnd = metaEnd < 0 ? -1 : buf.indexOf(0, metaEnd + 1);
		if (pathEnd < 0) stopWrapper('git diff の出力を読めませんでした。');
		diffPaths.push(buf.subarray(metaEnd + 1, pathEnd).toString('utf8'));
		pos = pathEnd + 1;
	}
	if (pos < buf.length && buf[pos] === 0) pos++;
	const patch = buf.subarray(pos);

	// 写す候補：追跡しているものと、無視されていない未追跡のもの
	const tracked = git(['ls-files', '-z', '-c'], top);
	const others = git(['ls-files', '-z', '-o', '--exclude-standard'], top);
	const staged = git(['ls-files', '-z', '-s'], top);
	if (tracked.code !== 0 || others.code !== 0 || staged.code !== 0) stopWrapper(`git ls-files が失敗しました: ${top}`);
	const untracked = others.stdout.split('\0').filter((p) => p !== '');
	const candidates = [...new Set([...tracked.stdout.split('\0'), ...untracked].filter((p) => p !== ''))].filter((rel) => {
		// 消したファイルは写さない（壊れたシンボリックリンクはディスクにあるので残し、下でリンクとして止める）。
		// 追跡しているファイルがふつうのフォルダに置き換わっていれば、その名前は写さない（中身は未追跡として別に出る）。
		// / で終わる項目（未追跡の入れ子のリポジトリ）は、下で止めるために残す
		try {
			const st = fs.lstatSync(path.join(top, rel));
			return !(st.isDirectory() && !rel.endsWith('/'));
		} catch {
			return false;
		}
	});

	// 5. 名前で確かめる（D10・D13。中身はまだ写していない）。どのパスかは手元にだけ出す
	const stop = (why, list) => stopWrapper(`${why}ので、-Container を使いません: ${list.slice(0, 10).join(', ')}${list.length > 10 ? ` ほか ${list.length - 10} 件` : ''}`);
	const badNames = [...candidates, ...diffPaths].filter((p) => BAD_NAME.test(p));
	if (badNames.length > 0) stop('名前に制御文字（改行など）を含むファイルがある', badNames.map((p) => JSON.stringify(p)));
	const gitlinks = staged.stdout.split('\0').filter((e) => e.startsWith('160000 ')).map((e) => e.slice(e.indexOf('\t') + 1));
	if (gitlinks.length > 0 || candidates.includes('.gitmodules')) stop('サブモジュールがある', gitlinks.length > 0 ? gitlinks : ['.gitmodules']);
	const nested = candidates.filter((p) => p.endsWith('/'));
	if (nested.length > 0) stop('未追跡の入れ子のリポジトリがある（中のファイルを照らせない）', nested);
	// 秘密情報：差分に入っていれば止める（中身が健さんに渡るため）。差分に入っていないもの（変更していない wp-config.php・.env.example など）は、
	// 写さないだけにする（D13）。当たったパスは共有モジュールが改行区切りで返す。名前に改行などを含むファイルは上で止めているので、割れない
	const check = runConfigCheck(configModule, checkRoots, [...candidates, ...diffPaths]);
	let secrets = new Set();
	if (check.code === 3) {
		secrets = new Set(check.out.split('\n').filter((s) => s !== ''));
		const inDiff = [...new Set(diffPaths.filter((p) => secrets.has(p)))];
		if (inDiff.length > 0) stop('差分（健さんに渡る変更）に秘密情報のファイルがある', inDiff);
	} else if (check.code === 2) {
		stopWrapper(`設定ファイル（.claude/ai-team.json）が壊れているので、健さんを呼びません: ${check.out}`);
	} else if (check.code !== 0 || check.out.split('\n')[0].trim() !== 'ai-team-config: ok') {
		stopWrapper('秘密情報の確かめが済んだか分からないので、健さんを呼びません。');
	}
	const toCopy = candidates.filter((p) => !secrets.has(p));
	// リンク：根の実体を基準に、候補の実体が「根の実体＋相対パス」と違えば止める（根より上のリンクと、根の綴りの大小は比べない）
	const realTop = fs.realpathSync.native(top);
	const links = toCopy.filter((rel) => {
		const full = path.join(top, rel);
		try {
			if (fs.lstatSync(full).isSymbolicLink()) return true;
			return !sameLocation(fs.realpathSync.native(full), path.join(realTop, rel));
		} catch {
			return true;
		}
	});
	if (links.length > 0) stop('リンク（シンボリックリンク・ジャンクション）か、綴りの大文字小文字が索引とディスクで違うファイルがある', links);

	// 6. 写す。写す直前にもう一度、リンクに変わっていないかを見る
	const repoDir = path.join(workDir, 'repo');
	fs.mkdirSync(repoDir);
	for (const rel of toCopy) {
		const full = path.join(top, rel);
		if (fs.lstatSync(full).isSymbolicLink()) stop('写す途中でリンクに変わったファイルがある', [rel]);
		const dest = path.join(repoDir, rel);
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		fs.copyFileSync(full, dest);
	}
	const reviewDir = path.join(workDir, 'review');
	fs.mkdirSync(path.join(reviewDir, 'out'), { recursive: true });
	fs.writeFileSync(path.join(reviewDir, 'review.diff'), patch);
	// 頼みの文に載せる未追跡のファイルも、写したものだけ（写さなかった秘密情報の名前は送らない）
	return untracked.filter((p) => toCopy.includes(p));
}

// 13. 頼みの文（ラッパーが組み立てる）
function buildContainerPrompt(container, untracked) {
	return [
		'ガネーシャから（コンテナの中のレビュー）',
		'',
		'次の変更をレビューしてください。',
		'',
		'- 見る差分：/review/review.diff',
		'- 作業ツリー：/work/repo（git のリポジトリではありません。秘密情報のファイルは写していないので、無いファイルがあっても探さないでください）',
		'- 写していないのは、秘密情報の決まりに当たるファイル（`.env*`・`.dev.vars`・`.kv/` の下・`wp-config.php` と、`.claude/ai-team.json` の `secretPatterns` に当たるもの）と、.gitignore で無視されている未追跡のファイルです。テストが秘密情報の決まりに当たるファイルを読もうとして落ちたときに限り、変更の不具合ではないので、指摘にせず、そう書き添えてください。ほかのファイルが無くて落ちたときは、ふつうに指摘してください',
		`- テスト：作業ツリーで \`${container.test}\` を打ち、その結果も根拠にしてください（準備のコマンド \`${container.setup}\` は打ってあります）`,
		'- 作業ツリーのファイルを書き換えないでください（テストが作るキャッシュや一時ファイルは除く）',
		'- 指摘は、/work/repo からの相対パスのファイル:行と、重要度（必須／推奨／表記）を付けて書いてください',
		'',
		untracked.length === 0 ? '未追跡のファイル（差分には入っていない新しいファイル）：なし' : `未追跡のファイル（差分には入っていない新しいファイル。中身は作業ツリーにあります）：\n${untracked.map((p) => `- ${p}`).join('\n')}`,
		'',
	].join('\n');
}

// 10〜14. コンテナで健さんを動かす。返り値は終了コード
function reviewInContainer({ docker, image, workDir, container, agents, state }) {
	// 10. 作業用のボリューム
	const volume = `${IMAGE_NAME}-work-${path.basename(workDir).replace(/[^A-Za-z0-9]/g, '').toLowerCase()}`;
	if (docker.run(['volume', 'create', '--label', LABEL, volume]).code !== 0) stopWrapper('作業用のボリュームを作れませんでした。');
	state.volumes.push(volume);

	// 11. 準備のコンテナ（ログインのボリュームは付けない。ネットワークあり）
	const prep = docker.run(['create', '--rm', '--label', LABEL, '-w', '/work/repo', '-v', `${volume}:/work`, image, 'sh', '-c', container.setup]);
	if (prep.code !== 0 || prep.stdout.trim() === '') stopWrapper('準備のコンテナを作れませんでした。');
	const prepId = prep.stdout.trim();
	state.containers.push(prepId);
	if (docker.run(['cp', `${path.join(workDir, 'repo')}${path.sep}.`, `${prepId}:/work/repo`]).code !== 0) stopWrapper('作業ツリーをコンテナに写せませんでした。');
	// --rm なので、終われば消えている。途中で切れたときのために、後始末の一覧には残す（消えていれば後始末は黙って飛ばす）
	const setupCode = docker.logged(['start', '-a', prepId], path.join(workDir, 'setup.log'), '準備のコマンド（container.setup）');
	if (setupCode !== 0) stopWrapper(`準備のコマンド（container.setup）が失敗しました（終了コード ${setupCode}）。`);

	// 12. 健さんのコンテナ
	const ken = docker.run(['create', '--label', LABEL, '--security-opt', 'seccomp=unconfined', '-w', '/work/repo', '-e', 'TMPDIR=/tmp',
		'-v', `${volume}:/work`, '-v', `${LOGIN_VOLUME}:/root/.codex`, image, 'sh', '-c', REVIEW_SCRIPT, 'sh', ...modelOverrides()]);
	if (ken.code !== 0 || ken.stdout.trim() === '') stopWrapper('健さんのコンテナを作れませんでした。');
	const kenId = ken.stdout.trim();
	state.containers.push(kenId);
	if (docker.run(['cp', agents, `${kenId}:/root/.codex/AGENTS.md`]).code !== 0) stopWrapper('健さんの決まりをコンテナに写せませんでした。');
	// /review は健さんのコンテナだけの場所（準備と共有するボリュームの外）
	if (docker.run(['cp', path.join(workDir, 'review'), `${kenId}:/review`]).code !== 0) stopWrapper('差分と頼みの文をコンテナに写せませんでした。');
	const code = docker.logged(['start', '-a', kenId], path.join(workDir, 'codex-output.log'), 'コンテナの中の codex');
	if (code === SWAPPED_REPO) stopWrapper('準備のコマンドが作業ツリー（/work/repo）をリンクにすり替えていたので、健さんを起こしませんでした。');

	// 14. 返事を取り出す
	const lastMessage = path.join(workDir, 'last-message.md');
	docker.run(['cp', `${kenId}:/review/out/last-message.md`, lastMessage]);
	// docker cp はリンクをリンクのまま写すので、ふつうのファイルのときだけ読む（リンク先のこの PC のファイルを読んで出さないため）
	let regular = false;
	try {
		regular = fs.lstatSync(lastMessage).isFile();
	} catch {
		regular = false;
	}
	if (!regular) stopWrapper(`健さんの返事が取れませんでした（終了コード ${code}）。`, code === 0 ? 1 : code);
	const reply = readUtf8(lastMessage);
	process.stdout.write(reply.endsWith('\n') ? reply : `${reply}\n`);
	return code;
}

// 15. 後始末：コンテナ → 作業用のボリューム → 一時ディレクトリの順。失敗しても続け、残ったものと消し方を出す（D11）
function cleanupContainer(docker, state, workDir) {
	const left = [];
	// docker が途中で見つからなくなっても（止める例外を投げる）、残りの後始末を続ける
	const tryRun = (args) => {
		try {
			return docker.run(args).code;
		} catch {
			return 1;
		}
	};
	for (const id of state.containers) {
		// 消せなくても、もう無ければ（--rm の準備のコンテナ）知らせない
		if (tryRun(['rm', '-f', id]) !== 0 && tryRun(['container', 'inspect', id]) === 0) left.push(`コンテナ ${id}（docker rm -f ${id}）`);
	}
	for (const v of state.volumes) {
		if (tryRun(['volume', 'rm', v]) !== 0) left.push(`ボリューム ${v}（docker volume rm ${v}）`);
	}
	try {
		fs.rmSync(workDir, { recursive: true, force: true });
	} catch {
		// 下で知らせる
	}
	if (fs.existsSync(workDir)) left.push(`一時ディレクトリ ${workDir}`);
	if (left.length > 0) process.stderr.write(`invoke-codex: 後始末で消せなかったものがあります。手で消してください:\n${left.map((l) => `  ${l}`).join('\n')}\n`);
}

// 最低要件：Node.js 22 以降（version は、テストが差し込める）
const MIN_NODE_MAJOR = 22;
export function checkNodeVersion(version = process.versions.node) {
	const major = Number.parseInt(String(version).split('.')[0], 10);
	if (!(major >= MIN_NODE_MAJOR)) stopWrapper(`Node.js ${MIN_NODE_MAJOR} 以降が要ります（今は ${version}）。`);
}

// ---- 健さんの決まり（AGENTS.md）の版のお知らせ（#137） ----
// 手で写す repo-files/codex/AGENTS.md の写しが古いときに、標準エラーに1行出す。止めない・終了コードも変えない。
// 今の版は plugins/ai-team/template-versions.json の codex-agents.version。印は <!-- ai-team: codex-agents vN --> の行（container-review の印は見ない）
const AGENTS_NAME = 'codex-agents';
const NOTICE_HEAD = 'invoke-codex: お知らせ（止めていません）：';
const NOTICE_TAIL = '呼んだ人は、まーちゅうに伝えてください';

// 印を読むファイルの読み込み。UTF-16 の BOM（LE・BE）で始まるものは UTF-16 として読む（ai-team-config.mjs の BOM の見分けと同じ）。それ以外は UTF-8
function readMarkText(p) {
	const bytes = fs.readFileSync(p);
	if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
		return bytes.subarray(2).toString('utf16le');
	}
	if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
		const body = Buffer.from(bytes.subarray(2, 2 + Math.floor((bytes.length - 2) / 2) * 2));
		return body.swap16().toString('utf16le');
	}
	return bytes.toString('utf8');
}

// 印の版。名前が同じ印が複数あれば一番小さい版。無ければ null
function readTemplateMark(text, name) {
	const re = new RegExp(`^\\s*<!--\\s*ai-team:\\s*${name}\\s+v(\\d+)\\s*-->\\s*$`);
	let found = null;
	for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
		const m = line.match(re);
		if (m === null) continue;
		const v = Number(m[1]);
		if (Number.isSafeInteger(v) && (found === null || v < found)) found = v;
	}
	return found;
}

// どんな失敗でもラッパーを止めない（呼ぶ側の try で包む）
function noticeAgentsVersion(mode, container) {
	try {
		const versions = JSON.parse(readUtf8(path.join(here, '..', '..', '..', 'template-versions.json')));
		const current = versions[AGENTS_NAME] && versions[AGENTS_NAME].version;
		if (!Number.isSafeInteger(current) || current < 0) return;
		const agents = path.join(codexHome(), 'AGENTS.md');
		let text;
		try {
			text = readMarkText(agents);
		} catch (e) {
			// ファイルが無いときは、健さんを本当に呼ぶモードでだけ知らせる（check では出さない。-Container は後で今の文で止まる）
			if (e && e.code === 'ENOENT' && mode !== 'check' && !container) {
				process.stderr.write(`${NOTICE_HEAD}健さんの決まり（${agents}）がありません。README の「導入」の「PC ごとに1回」の3のとおりに写してください。${NOTICE_TAIL}\n`);
			}
			return;
		}
		const mark = readTemplateMark(text, AGENTS_NAME);
		if (mark !== null && mark >= current) return;
		process.stderr.write(`${NOTICE_HEAD}健さんの決まり（${agents}）が、テンプレートの古い版です（この写し：${mark === null ? '印なし' : `v${mark}`}、今の版：v${current}）。マーケットプレイスの写しの repo-files/codex/AGENTS.md から写し直してください（自分用に書き換えた写しなら、変わった所を ai-team-skills の repo-files/codex/AGENTS.md の履歴で見て入れてから、印の版を上げてください）。健さんを使わない（Codex を自分用の決まりで使っている）なら、このお知らせは気にしなくてよいです。写し直すと自分用の AGENTS.md が上書きされます。${NOTICE_TAIL}\n`);
	} catch {
		// 何も出さない
	}
}

function main(cleanups, argv, deps) {
	checkNodeVersion();
	const opts = parseArgs(argv);
	const mode = opts.Mode;
	if (opts.Container) gitPrefix = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];

	// ---- 呼ぶ前の確認 ----

	let codex = null;
	if (mode !== 'check' || opts.Container) {
		codex = findCodex();
		if (codex === null) stopWrapper('codex が PATH にありません。npm install -g @openai/codex で入れて、codex login を打ってから呼んでください。');
	}

	const callerDirectory = process.cwd();
	const workingDirectory = opts.WorkingDirectory.trim() === '' ? callerDirectory : opts.WorkingDirectory;
	if (!isDirectory(workingDirectory)) stopWrapper(`作業の根が見つかりません: ${workingDirectory}`);
	checkWorkingDirectory(workingDirectory);
	let repoRoot = path.resolve(workingDirectory);
	if (opts.Container) {
		// 写しと差分は、-WorkingDirectory によらず、リポジトリの根から作る
		const top = git(['rev-parse', '--show-toplevel'], repoRoot);
		if (top.code !== 0 || top.stdout.trim() === '') stopWrapper(`-Container は Git のリポジトリでだけ使えます: ${repoRoot}`);
		repoRoot = path.resolve(top.stdout.trim());
		// 根を置き換えた後も、同じ照らしをする
		checkWorkingDirectory(repoRoot);
	}

	// 健さんに送るファイル（頼みの文・参照画像）。見つかるかをここで確かめ、中身は秘密情報の確認の後で読む
	// 各ファイルは { seen: 入力のまま, real: 実体 }。照らすのも読む・写すのも real
	let promptFileInfo = null;
	const imageFiles = [];
	if (mode !== 'review' && mode !== 'check') {
		if (opts.PromptFile.trim() === '') stopWrapper(`頼みの文のファイル（-PromptFile）が見つかりません: ${opts.PromptFile}`);
		promptFileInfo = resolveSendFile(opts.PromptFile, '頼みの文のファイル（-PromptFile）');
	}
	if (mode === 'image') {
		for (const raw of opts.Image.split('|')) {
			const src = raw.trim();
			if (src === '') continue;
			// path.join は .. を畳むので使わない（リンクの先の親を取り違えないため）
			const full = path.isAbsolute(src) ? src : `${callerDirectory.replace(/[\\/]+$/, '')}${path.sep}${src}`;
			imageFiles.push(resolveSendFile(full, `参照画像（${src}）`));
		}
		if (imageFiles.length === 0) stopWrapper('image には参照画像（-Image）を1枚以上渡してください。');
	}

	// ---- 設定ファイルと秘密情報の確認 ----
	// 判定は共有モジュール（hooks/ai-team-config.mjs）に任せる（ガードと同じ判定にするため）。
	// review は健さんに変更を渡す（--uncommitted: ステージ済み・未ステージ・未追跡 / --base: 基準ブランチとの差分と、見込みでは未コミットの変更）。
	// 渡る変更のすべてのパスを集めて、呼ぶ前に秘密情報のパターンと照らす。review でなければ、パスは空（設定ファイルの確かめだけをする）。
	const gitPaths = [];
	if (mode === 'review') {
		// git status の -uall: 未追跡のディレクトリを1行にまとめず、中のファイルまで出す。-z: 空白や日本語のパスを引用符で囲まない
		// --ignore-submodules=none: submodule.<名前>.ignore・diff.ignoreSubmodules の設定があっても、サブモジュールの変更を拾う。
		// 健さんに渡るものにサブモジュールが入るかは外から確かめられないので、照らす側は多めに拾う（#60）
		const status = git(['status', '--porcelain', '-z', '-uall', '--ignore-submodules=none'], repoRoot);
		let diff = { code: 0, stdout: '' };
		if (opts.Base.trim() !== '') {
			// --no-renames: 名前を変えたファイルを「元の名前の削除」と「新しい名前の追加」に分け、両方のパスを出させる
			diff = git(['diff', '--name-only', '--no-renames', '-z', '--ignore-submodules=none', `${opts.Base}...HEAD`, '--'], repoRoot);
		}
		if (status.code !== 0) stopWrapper(`git status が失敗しました（Git のリポジトリですか？）: ${repoRoot}`);
		if (diff.code !== 0) stopWrapper(`git diff が失敗しました（基準ブランチ ${opts.Base} はありますか？）: ${repoRoot}`);
		// 各項目は「XY <パス>」。X か Y が R・C（名前を変えた・写した）の項目は、次の項目に元のパスだけが続く
		const entries = status.stdout.split('\0');
		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i];
			if (entry === '' || entry.length < 4) continue;
			const xy = entry.slice(0, 2);
			gitPaths.push(entry.slice(3));
			if (xy.includes('R') || xy.includes('C')) {
				i++;
				if (i < entries.length && entries[i] !== '') gitPaths.push(entries[i]);
			}
		}
		for (const p of diff.stdout.split('\0')) {
			if (p !== '') gitPaths.push(p);
		}
	}

	const configModuleLink = path.join(here, '..', '..', '..', 'hooks', 'ai-team-config.mjs');
	if (!isFile(configModuleLink)) stopWrapper(`共有モジュールが見つかりません: ${configModuleLink}`);
	const configModule = path.resolve(configModuleLink);

	// 作業の根と、メインのチェックアウト（worktree list の1件目）の根の両方で、設定ファイルを読む
	const checkRoots = [repoRoot];
	const mainRoot = getMainRoot(repoRoot);
	if (!sameLocation(mainRoot, repoRoot)) checkRoots.push(mainRoot);

	const { code: checkCode, out: checkOut } = runConfigCheck(configModule, checkRoots, gitPaths);
	if (checkCode === 3) {
		const secrets = [...new Set(checkOut.split('\n').filter((s) => s !== ''))];
		stopWrapper(`健さんに渡る変更に秘密情報のファイルがあるので、review を呼びません（未追跡・ステージ済み・書き換え・名前の変更・基準ブランチとの差分のどれも Codex に送られるため）: ${secrets.join(', ')}`);
	}
	if (checkCode === 2) {
		stopWrapper(`設定ファイル（.claude/ai-team.json）が壊れているので、健さんを呼びません（黙って既定の一覧に戻ると、足した秘密情報が守られないため）: ${checkOut}`);
	}
	if (checkCode !== 0) {
		stopWrapper(`秘密情報と設定ファイルの確かめが失敗しました（node の終了コード ${checkCode}）。`);
	}
	// 終了コード 0 でも、共有モジュールが印を書いていなければ、確かめが済んだか分からない（リンク経由の起動で何もせずに終わった場合など）
	if (checkOut.split('\n')[0].trim() !== 'ai-team-config: ok') {
		stopWrapper('秘密情報と設定ファイルの確かめが済んだか分からないので、健さんを呼びません（共有モジュールが印を返しませんでした）。');
	}

	// 健さんに送るファイル（頼みの文・参照画像）も、送る前に同じ照らしに通す。見たままのパスと実体のパスのどちらかが秘密情報なら止める
	// （リンクで秘密情報を指させないため）。中身はまだ読んでいない
	const sendFiles = [promptFileInfo, ...imageFiles].filter((f) => f !== null);
	if (sendFiles.length > 0) {
		// 守る場所（~/.codex/auth.json・~/.aws/credentials など）の中のファイルも送らない
		for (const f of sendFiles) {
			// 健さんが作った画像は、-Image に限って Codex の場所の守りだけ外す（前に作った画像を次の参照に使えるように）。
			// ほかの守る場所（generated_images が ~/.ssh へのリンクのときなど）と、下の秘密情報の照らしは通す
			const skipCodex = imageFiles.includes(f) && isGeneratedImage(f.real);
			const where = sensitiveLocation(f.seen, skipCodex) ?? sensitiveLocation(f.real, skipCodex);
			if (where !== null) stopWrapper(`頼みの文のファイル（または参照画像）が${where}の中にあるので、健さんに送りません: ${f.seen}`);
		}
		const entries = sendFiles.map((f) => ({ file: f.seen, paths: secretCandidates(f, checkRoots) }));
		const sent = runConfigCheck(configModule, checkRoots, entries.flatMap((e) => e.paths));
		if (sent.code === 3) {
			const hits = new Set(sent.out.split('\n').filter((s) => s !== ''));
			const hitFiles = entries.filter((e) => e.paths.some((p) => hits.has(p))).map((e) => e.file);
			stopWrapper(`頼みの文のファイル（または参照画像）が秘密情報なので、健さんに送りません: ${(hitFiles.length > 0 ? hitFiles : sendFiles.map((f) => f.seen)).join(', ')}`);
		}
		if (sent.code !== 0 || sent.out.split('\n')[0].trim() !== 'ai-team-config: ok') {
			stopWrapper('頼みの文・参照画像の秘密情報の確かめが済んだか分からないので、健さんを呼びません。');
		}
	}

	// 健さんの決まり（AGENTS.md）が古い・無いときのお知らせ（止めない）
	noticeAgentsVersion(mode, opts.Container);

	let prompt = '';
	if (promptFileInfo !== null) {
		prompt = readUtf8(promptFileInfo.real);
		if (prompt.trim() === '') stopWrapper('頼みの文が空です。');
		checkPromptHeader(prompt);
	}

	// ---- -Container：コンテナの中で健さんを動かす（#99） ----
	if (opts.Container) {
		// 1. container の設定（共有モジュールが check の出力の2行目に書く）
		const line = checkOut.split('\n').find((l) => l.startsWith('container: '));
		if (line === undefined) stopWrapper('このリポジトリの .claude/ai-team.json に container（setup・test）がありません。README の「コンテナでのレビュー」のとおりに書いてください。');
		const container = JSON.parse(line.slice('container: '.length));
		// 2. この PC の codex の版と AGENTS.md
		const { version, agents } = checkCodexForContainer(codex);

		const workDir = makePrivateTempDir('codex-');
		const docker = makeDocker(deps);
		const state = { containers: [], volumes: [] };
		cleanups.push(() => cleanupContainer(docker, state, workDir));

		if (mode === 'check') {
			// 7〜9 だけ（イメージを作り、ログインを確かめる。健さんは呼ばない）
			const image = prepareDocker(docker, version, workDir);
			process.stdout.write(`CHECK: ok（設定ファイルを読めた。コンテナ：イメージ ${image}・ログインあり。健さんは呼んでいない）\n`);
			return 0;
		}

		// 4〜6. 送るものを決め、名前で確かめてから写す（docker はまだ呼ばない）
		let compare = 'HEAD';
		if (opts.Base.trim() === '' && git(['rev-parse', '--verify', '-q', 'HEAD'], repoRoot).code !== 0) {
			// 最初のコミットの前（HEAD が無い）は、空のツリーと比べる（リポジトリのハッシュの方式に合わせて git に作らせる）
			const empty = spawnSync('git', [...gitPrefix, 'hash-object', '-t', 'tree', '--stdin'], { cwd: repoRoot, input: '', encoding: 'utf8' });
			if (empty.status !== 0 || empty.stdout.trim() === '') stopWrapper('最初のコミットの前のリポジトリで、比べる先（空のツリー）を作れませんでした。');
			compare = empty.stdout.trim();
		} else if (opts.Base.trim() !== '') {
			const mb = git(['merge-base', opts.Base, 'HEAD'], repoRoot);
			if (mb.code !== 0 || mb.stdout.trim() === '') stopWrapper(`基準ブランチ ${opts.Base} との分かれ目が分かりません。`);
			compare = mb.stdout.trim();
		}
		const untracked = makeSnapshot(repoRoot, compare, workDir, configModule, checkRoots);
		fs.writeFileSync(path.join(workDir, 'review', 'prompt.md'), buildContainerPrompt(container, untracked));

		// 7〜14
		const image = prepareDocker(docker, version, workDir);
		return reviewInContainer({ docker, image, workDir, container, agents, state });
	}

	// ---- check：ここまでの確かめだけで終わる（codex は呼ばない） ----
	if (mode === 'check') {
		process.stdout.write('CHECK: ok（設定ファイルを読めた。健さんは呼んでいない）\n');
		return 0;
	}

	// 一時ディレクトリ（終わったら消す）
	const workDir = makePrivateTempDir('codex-');
	cleanups.push(() => fs.rmSync(workDir, { recursive: true, force: true }));
	const lastMessage = path.join(workDir, 'last-message.md');

	let exitCode = 0;
	const refOriginals = [];
	switch (mode) {
		case 'consult': {
			// --skip-git-repo-check: Git のリポジトリでないフォルダ（サーバーのフォルダを持ってきた案件など）でも相談できるようにする（#97）
			const args = ['exec', '--ephemeral', '--color', 'never', '--skip-git-repo-check', '-s', 'read-only', '-C', repoRoot, '-o', lastMessage];
			exitCode = invokeCodex(codex, args, { stdin: prompt, cwd: callerDirectory, workDir });
			break;
		}

		case 'review': {
			// 健さんに渡る変更の秘密情報の確認は、一時ディレクトリを作る前に済ませてある
			// review は対象の指定と頼みの文を同時に受け付けない。決まりは健さんの AGENTS.md で持たせる
			const args = ['exec', 'review'];
			if (opts.Base.trim() === '') args.push('--uncommitted');
			else args.push('--base', opts.Base);
			args.push('-c', 'sandbox_mode=read-only', '-o', lastMessage);
			exitCode = invokeCodex(codex, args, { cwd: repoRoot, workDir });
			break;
		}

		case 'image': {
			// 参照画像（imageFiles。見つかるかと秘密情報の確認は済んでいる）は安全な名前でコピーし、このディレクトリに移動してから名前だけを渡す
			// （Codex の -i は値をカンマで分けるので、元の名前や親のパスにカンマがあると割れる）
			const refs = [];
			let i = 0;
			for (const img of imageFiles) {
				// 元のファイルの場所（実体）を控える（前に作った画像を参照に渡したとき、それを今回の出力と取り違えないため）
				refOriginals.push(img.real, path.resolve(img.seen));
				i++;
				const name = `ref-${i}${path.extname(img.seen).toLowerCase()}`;
				fs.copyFileSync(img.real, path.join(workDir, name));
				refs.push(name);
			}
			if (refs.length === 0) stopWrapper('image には参照画像（-Image）を1枚以上渡してください。');

			const args = ['exec', '--ephemeral', '--color', 'never', '--skip-git-repo-check', '-s', 'read-only', '-C', '.', '-o', lastMessage];
			for (const r of refs) args.push('-i', r);
			exitCode = invokeCodex(codex, args, { stdin: prompt, cwd: workDir, workDir });
			break;
		}
	}

	if (!isFile(lastMessage)) {
		if (exitCode === 0) exitCode = 1;
		stopWrapper(`健さんの返事が取れませんでした（終了コード ${exitCode}）。`, exitCode);
	}

	const reply = readUtf8(lastMessage);
	process.stdout.write(reply.endsWith('\n') ? reply : `${reply}\n`);

	if (mode === 'image' && exitCode === 0) {
		// 画像のパスは、健さんの答えの「IMAGE_PATH: <絶対パス>」の行だけから取る
		// （文章から正規表現でパスを探すと、空白・UNC・アポストロフィなどで取りこぼす。時刻で探すと別の依頼の画像を取り違える）
		const codexHome = (process.env.CODEX_HOME || '').trim() === '' ? path.join(os.homedir(), '.codex') : process.env.CODEX_HOME;
		const generatedRoot = path.resolve(codexHome, 'generated_images') + path.sep;
		let declared = null;
		for (const line of reply.split(/\r?\n/)) {
			const m = line.match(/^\s*IMAGE_PATH:\s*(.+?)\s*$/);
			if (m) declared = m[1];
		}
		let found = null;
		let why = '答えに「IMAGE_PATH: <絶対パス>」の行がありませんでした';
		if (declared !== null) {
			// 行全体がバッククォートで囲まれていたら外す（パスの中の引用符には触らない）
			if (declared.length >= 2 && declared.startsWith('`') && declared.endsWith('`')) declared = declared.slice(1, -1);
			why = `IMAGE_PATH の画像が見つかりません: ${declared}`;
			if (isFile(declared)) {
				const resolved = path.resolve(declared);
				const under = isUnderLocation(resolved, generatedRoot);
				if (!under) {
					why = `IMAGE_PATH が生成画像の保存先（${generatedRoot}）の下にありません: ${resolved}`;
				} else if (refOriginals.some((o) => sameCaseFolded(o, resolved))) {
					why = `IMAGE_PATH が今回渡した参照画像と同じです: ${resolved}`;
				} else {
					found = resolved;
				}
			}
		}
		if (found === null) stopWrapper(`${why}。コピーせずに止めてください。`, 2);
		process.stdout.write(`\nIMAGE: ${found}\n`);
	}

	return exitCode;
}

// ラッパーを動かす。deps.docker は docker の呼び方で、テストが偽物に差し替えるためだけにある（#99）
export function run(argv, deps = {}) {
	const cleanups = [];
	try {
		process.exitCode = main(cleanups, argv, deps);
	} catch (e) {
		if (e instanceof Stop) {
			process.stderr.write(`invoke-codex: ${e.message}\n`);
			process.exitCode = e.code;
		} else {
			process.stderr.write(`invoke-codex: 思わぬ失敗です: ${e && e.stack ? e.stack : e}\n`);
			process.exitCode = 1;
		}
	} finally {
		for (const f of cleanups) {
			try {
				f();
			} catch {
				// 後始末の失敗では止めない
			}
		}
	}
}

// 直接起動されたときだけ動く（テストは import して run を呼ぶ）。リンク経由の起動でも合うよう、両方を実体にそろえて比べる
function realOrNull(p) {
	try {
		return fs.realpathSync(p);
	} catch {
		return null;
	}
}
const entry = process.argv[1] ? realOrNull(process.argv[1]) : null;
const self = realOrNull(fileURLToPath(import.meta.url));
if (entry !== null && self !== null && sameLocation(entry, self)) run(process.argv.slice(2));
