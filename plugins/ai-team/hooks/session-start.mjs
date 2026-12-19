#!/usr/bin/env node
// SessionStart フック：プラグイン ai-team のチーム共通の決まり（docs/team-rules.md）を、ガネーシャ（メインのエージェント）の文脈へ入れる。
// - 読めないとき、頭の行を足した後の全体が1万文字（additionalContext の上限）を超えるときは、先頭だけを入れず、Read を促す文を入れる。
// - 設定は、プロジェクトの根とそのメインのチェックアウトの根（worktree のとき）の .claude/ai-team.json（無ければ repo-files/claude/ai-team.json）から読む（ガードと同じ。#108）。
// - リポジトリの .claude/ai-team.json に names（呼び名の対応）があれば、頭の行の後に対応の1行を入れる（Read を促す文のときも入れる）。
// - 手で写す docs/team/Ganesha.md の版の印（template-versions.json の ganesha）が古い・無いときは、呼び名の行の後に、差し替えを伝える1行を入れる（#137）。
// - どの場合も終了コード 0 で終わる（セッションを止めない）。設定ファイルが壊れていても止めず、呼び名は既定のままと書く。
// - 場所は、このフックのファイルから求める（キャッシュには古い版のフォルダも残るので、今の版の場所をここで渡す）。

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_LENGTH = 10000;

const here = path.dirname(fileURLToPath(import.meta.url));
const rulesPath = path.resolve(here, '..', 'docs', 'team-rules.md');

// フックの入力（JSON）。読めなくても止めない。
let input = {};
try {
	input = JSON.parse(readFileSync(0, 'utf8')) || {};
} catch {
	input = {};
}

// 呼び名の対応の1行（無ければ空の文字列）。部品が読めない・設定ファイルが無いときも空にする。
async function namesLine() {
	const projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();

	try {
		const { readConfig, gitRoots, forPath, CONFIG_CANDIDATES, DEFAULT_NAMES } = await import('./ai-team-config.mjs');
		// target が dir の中（dir そのものを含む）か。ガード（guard-code-edit.mjs）の isInside と同じ形
		const normalize = (p) => forPath(path.resolve(p).split(path.sep).join('/'));
		const isInside = (target, dir) => {
			const t = normalize(target);
			const d = normalize(dir);

			return t === d || t.startsWith(d.endsWith('/') ? d : d + '/');
		};
		const candidatesOf = (root) => CONFIG_CANDIDATES.map((c) => path.join(root, ...c.split('/')));

		// 読む根：プロジェクトの根と、そのメインのチェックアウトの根（ガードと同じ。#108）。
		// gitRoots が壊れていても止めず、メインの根を読まないだけ。
		const loadedProject = readConfig(candidatesOf(projectDir));
		let loadedMain = { status: 'none' };
		let mainRoot = null;
		let checkoutRoot = null;

		try {
			const roots = gitRoots(projectDir);

			if (roots !== null && !roots.broken) {
				checkoutRoot = roots.root;
			}

			if (roots !== null && !roots.broken && roots.main !== null && forPath(path.resolve(roots.main)) !== forPath(path.resolve(projectDir))) {
				mainRoot = roots.main;
				loadedMain = readConfig(candidatesOf(mainRoot));
			}
		} catch {
			loadedMain = { status: 'none' };
		}

		if (loadedProject.status === 'broken' || loadedMain.status === 'broken') {
			const brokenFile = loadedProject.status === 'broken' ? loadedProject.file : loadedMain.file;
			// プロジェクトの外にあるときは「直せない」と言う（ガードと同じ isInside。ガードはプロジェクトの外の編集を止めるため）。
			// 置き場所は、同じチェックアウトの親フォルダか、ほかのチェックアウト（worktree のメイン）かで言い分ける
			const outside = !isInside(brokenFile, projectDir);
			const sameCheckout = checkoutRoot !== null && isInside(brokenFile, checkoutRoot);
			const how = !outside
				? '設定ファイルそのものは Edit で直せる'
				: sameCheckout
					? 'このセッションからは直せない（プロジェクトの親フォルダにある設定ファイル。その場所を開いたセッションか、手で直す）'
					: 'このセッションからは直せない（プロジェクトの外にある設定ファイル。メインのチェックアウトで直す）';

			return `.claude/ai-team.json を読めないので、呼び名は既定のまま（直すまで、ガードは設定ファイルのほかの編集を止め、健さんも呼ばない。${how}）\n`;
		}

		// 呼び名は、プロジェクトの根の設定を先に使い、無ければメインの根のもの
		const loaded = loadedProject.status === 'ok' && Object.keys(loadedProject.names).length > 0 ? loadedProject : loadedMain;

		if (loaded.status !== 'ok' || Object.keys(loaded.names).length === 0) {
			return '';
		}

		const pairs = DEFAULT_NAMES.filter((name) => loaded.names[name] !== undefined).map((name) => `${name}＝${loaded.names[name]}`);

		return `このリポジトリの呼び名：${pairs.join('、')}。決まりや定義の文書の名前は既定の名前で書いてあるので、この対応で読み替える（呼び出しの名前 ai-team:mejed・ai-team:adversary・codex・/code-review は変わらない）\n`;
	} catch {
		return '';
	}
}

// 手で写す docs/team/Ganesha.md の版の印（<!-- ai-team: ganesha vN -->）を読む。名前が同じ印が複数あれば一番小さい版。無ければ null（#137）
function readGaneshaMark(file) {
	let text = '';
	try {
		// UTF-16 の BOM（LE・BE）で始まるものは UTF-16 として読む（ai-team-config.mjs の BOM の見分けと同じ）。それ以外は UTF-8
		const bytes = readFileSync(file);
		if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
			text = bytes.subarray(2).toString('utf16le');
		} else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
			text = Buffer.from(bytes.subarray(2, 2 + Math.floor((bytes.length - 2) / 2) * 2)).swap16().toString('utf16le');
		} else {
			text = bytes.toString('utf8').replace(/^\uFEFF/, '');
		}
	} catch {
		return undefined; // 読めない（無い）
	}
	let found = null;
	for (const line of text.split(/\r?\n/)) {
		const m = line.match(/^\s*<!--\s*ai-team:\s*ganesha\s+v(\d+)\s*-->\s*$/);
		if (m === null) {
			continue;
		}
		const v = Number(m[1]);
		if (Number.isSafeInteger(v) && (found === null || v < found)) {
			found = v;
		}
	}

	return found;
}

// Ganesha.md の写しが古いときの1行（無ければ空の文字列）。古いのは、印が無い・今の版より小さいとき。
// ファイルが無い・読めない・template-versions.json が読めない・形が違うときは、何も足さない。
// worktree のときは、メインのチェックアウトの根の Ganesha.md が今の版か新しい版なら足さない（差し替え済みで、ブランチが古いだけの見込み）。
async function ganeshaLine() {
	try {
		const projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
		const versions = JSON.parse(readFileSync(path.resolve(here, '..', 'template-versions.json'), 'utf8').replace(/^\uFEFF/, ''));
		const current = versions && versions.ganesha && versions.ganesha.version;
		if (!Number.isSafeInteger(current) || current < 0) {
			return '';
		}

		const mark = readGaneshaMark(path.join(projectDir, 'docs', 'team', 'Ganesha.md'));
		if (mark === undefined || (mark !== null && mark >= current)) {
			return '';
		}

		// worktree：メインの根の Ganesha.md が今の版か新しい版なら足さない（gitRoots が壊れていても止めず、メインは見ない）
		try {
			const { gitRoots, forPath } = await import('./ai-team-config.mjs');
			const roots = gitRoots(projectDir);
			if (roots !== null && !roots.broken && roots.main !== null && forPath(path.resolve(roots.main)) !== forPath(path.resolve(roots.root))) {
				// プロジェクトの根がリポジトリの下のフォルダ（wt/sub など）のときは、メイン側も同じ相対の場所を見る
				let rel = path.relative(path.resolve(roots.root), path.resolve(projectDir));
				if (rel.startsWith('..') || path.isAbsolute(rel)) {
					rel = '';
				}
				const mainMark = readGaneshaMark(path.join(roots.main, rel, 'docs', 'team', 'Ganesha.md'));
				if (typeof mainMark === 'number' && mainMark >= current) {
					return '';
				}
			}
		} catch {
			// メインは見ずに進む
		}

		return `docs/team/Ganesha.md は、テンプレートの古い版（この写し：${mark === null ? '印なし' : `v${mark}`}、今の版：v${current}）。まーちゅうに差し替えを伝える（写す元はマーケットプレイスの写しの repo-files/docs/team/Ganesha.md。キャラ設定を書き換えていれば戻す。差し替えは既定ブランチへの別の PR にし、ほかの作業の PR に混ぜない）\n`;
	} catch {
		return '';
	}
}

const names = (await namesLine()) + (await ganeshaLine());

const header = `プラグイン ai-team のチーム共通の決まり（${rulesPath}）。リポジトリの固有の決まりは docs/team/common-rules.md\n${names}`;

const readInstead = `${names}チーム共通の決まり（${rulesPath}）を読めなかった、または長すぎて入れられなかった。Read で読んでから作業すること。`;

let context;
try {
	const body = readFileSync(rulesPath, 'utf8').replace(/^﻿/, '');
	context = header + '\n' + body;
	if (context.length > MAX_LENGTH) {
		context = readInstead;
	}
} catch {
	context = readInstead;
}

process.stdout.write(
	JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } })
);
process.exit(0);
