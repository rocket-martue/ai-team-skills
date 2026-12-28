#!/usr/bin/env node
// adversary-diff.mjs
// 藤さん（adversary）が読む差分を、秘密情報のパスを外して標準出力に出す（#119）。
// 当たるかの判定は、ガードと健さんのラッパーと同じ共有モジュール（hooks/ai-team-config.mjs）に任せる
// （グロブの意味が git の pathspec と違うので、pathspec に写さない。名前を先に集めて、当たる名前を1つずつ外す）。
// ファイルは作らない・書き換えない。git は引数の配列で起こす（シェルを通さない）。
//
// 呼び方：node "${CLAUDE_PLUGIN_ROOT}/scripts/adversary-diff.mjs" [-C <作業の根>] <比べるブランチ>
// 終了コード：0 = 出せた / 1 = 引数・git の失敗 / 2 = 設定ファイルが壊れている
//
// プラグインの外からも呼ばれている：gh-skills の藤さんへの頼みの文（gh-pr/references/adversary-prompt.md）が、マーケットプレイスの写し
// （$HOME/.claude/plugins/marketplaces/ai-team-skills/plugins/ai-team/scripts/adversary-diff.mjs）を直接打つ（#141）。
// 写しは自動で更新されるので、次の4つを変えると、頼みの文が黙って古い取り方（git の pathspec）に戻る、藤さんが差分を読まずに帰る、などが起きる。変えるときは、頼みの文も合わせて直す。
// - 置き場所：上のパス（頼みの文が test -f で確かめる）
// - 引数：-C <作業の根> <比べるブランチ>
// - 出力の節の見出し：「外したパス」など（下の「==」で始まる行）。見出しの文字だけを変えると、終了コードは 0 のまま進み、藤さんが開いてはいけない名前の一覧に気づけない
// - 終了コード：0 = 出せた / 0 以外 = 差分を読まずに報告する

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { CONFIG_CANDIDATES, forPath, gitRoots, isSecretPath, readConfig, realPath, toSlash } from '../hooks/ai-team-config.mjs';

// 差分の出力の上限（超えたら git の失敗として止める）
const MAX_BUFFER = 512 * 1024 * 1024;

function stop(message, code = 1) {
	process.stderr.write(`adversary-diff: ${message}\n`);
	process.exit(code);
}

// git を呼ぶ。出力はバイト列のまま返す。起こせない・0 以外で終わったら null
// pathspec の読み方を変える環境変数は渡さない（GIT_LITERAL_PATHSPECS があると、外す指定がただの名前として読まれ、全部の差分が出る）
const GIT_ENV = { ...process.env };

for (const key of Object.keys(GIT_ENV)) {
	if (['GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS'].includes(key.toUpperCase())) {
		delete GIT_ENV[key];
	}
}

function git(args, cwd) {
	const r = spawnSync('git', args, { cwd, env: GIT_ENV, maxBuffer: MAX_BUFFER, windowsHide: true });

	return r.error || r.status !== 0 ? null : r.stdout;
}

// git が出した名前の並び（NUL 区切り）を文字列にする。そのまま扱えない名前があれば、何も出さずに止める。
// - UTF-8 として正しくないバイト：置き換えの字になり、判定に当たっても、外す指定が元の名前に合わない（Linux で起きる）
// - 制御文字（改行など。NUL は区切り）：1行に1つで出す名前の一覧が割れて、読むファイルを取り違える
// ignoreBOM：名前の頭の U+FEFF を、BOM として落とさない（落とすと、判定に渡る名前が変わる）
function decodeNames(buffer) {
	let text;

	try {
		text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
	} catch {
		return stop('UTF-8 として正しくない名前のファイルに変更があります。秘密情報を外せるか確かめられないので、差分を出しません');
	}

	if (/[\x01-\x1f\x7f]/.test(text)) {
		return stop('制御文字（改行など）を含む名前のファイルに変更があります。名前を取り違えるので、差分を出しません');
	}

	return text;
}

function parseArgs(argv) {
	let dir = process.cwd();
	let base = null;

	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '-C' && i + 1 < argv.length) {
			dir = argv[++i];
		} else if (base === null && !argv[i].startsWith('-')) {
			base = argv[i];
		} else {
			// - で始まる名前は、git のオプション（--output=x など）として読まれるので受けない
			stop(`知らない引数です: ${argv[i]}（使い方: [-C <作業の根>] <比べるブランチ>）`);
		}
	}

	if (base === null || base.trim() === '') {
		stop('比べるブランチがありません（使い方: [-C <作業の根>] <比べるブランチ>）');
	}

	return { dir, base };
}

const { dir, base } = parseArgs(process.argv.slice(2));

const topOut = git(['rev-parse', '--show-toplevel'], dir);

if (topOut === null) {
	stop(`git の作業ツリーではありません: ${dir}`);
}

const top = path.resolve(topOut.toString('utf8').replace(/\r?\n$/, ''));

// 設定ファイルを読む根：作業の根と、メインのチェックアウトの根（ガード・健さんのラッパーと同じ）
const roots = gitRoots(top);

if (roots === null || roots.broken) {
	stop(`.git を読めないので、設定ファイルを読む根を決められません: ${top}`);
}

const configRoots = [top];

if (roots.main !== null && forPath(path.resolve(roots.main)) !== forPath(top)) {
	configRoots.push(roots.main);
}

const extra = [];

for (const root of configRoots) {
	const config = readConfig(CONFIG_CANDIDATES.map((c) => path.join(root, ...c.split('/'))));

	if (config.status === 'broken') {
		stop(`${config.file} を読めません（${config.reason}）。足した秘密情報を外せないので、差分を出しません`, 2);
	}

	if (config.status === 'ok') {
		extra.push(...config.secretRegexps);
	}
}

// ---- 名前を集める（健さんのラッパーと同じ打ち方） ----
// --no-renames：名前を変えたファイルの、元の名前も出させる / -z：ASCII 以外の名前を引用させない
const diffNames = git(['diff', '--name-only', '--no-renames', '-z', '--ignore-submodules=none', `${base}...HEAD`, '--'], top);

if (diffNames === null) {
	stop(`git diff が失敗しました（比べるブランチ ${base} はありますか？）`);
}

const status = git(['status', '--porcelain', '-z', '-uall', '--ignore-submodules=none'], top);

if (status === null) {
	stop('git status が失敗しました');
}

const names = decodeNames(diffNames).split('\0').filter((p) => p !== '');
const untracked = [];
// 各項目は「XY <パス>」。X か Y が R・C（名前を変えた・写した）の項目は、次の項目に元のパスだけが続く
const entries = decodeNames(status).split('\0');

for (let i = 0; i < entries.length; i++) {
	const entry = entries[i];

	if (entry.length < 4) {
		continue;
	}

	const xy = entry.slice(0, 2);
	names.push(entry.slice(3));

	if (xy === '??') {
		untracked.push(entry.slice(3));
	}

	if (xy.includes('R') || xy.includes('C')) {
		i++;

		if (i < entries.length && entries[i] !== '') {
			names.push(entries[i]);
		}
	}
}

// リンク（シンボリックリンク・ジャンクション）を通る名前。そのもの自身がリンクのときも、途中のフォルダがリンクのときも、
// 見た目の名前が当たらないまま、先が秘密情報のことがある。リンクをたどった実体が、作業の根の実体の下の同じ名前でなければ、リンクを通っている
const realTop = realPath(top);
const viaLink = (p) => {
	const real = realPath(path.join(top, p));

	return realTop === null || real === null || forPath(real) !== forPath(path.join(realTop, p));
};

// 外すパス：秘密情報に当たる名前と、リンクを通る名前（追跡済みでも未追跡でも同じに見る）
const secrets = [...new Set(names)].filter((p) => isSecretPath(toSlash(p), extra) || viaLink(p));
const secretSet = new Set(secrets);
const pathspec = ['--', '.', ...secrets.map((p) => `:(exclude,literal)${p}`)];
const DIFF = ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short'];
// --submodule=short：diff.submodule=diff の設定があっても、サブモジュールの中の差分を出さない（中の名前は集めていないため。健さんのラッパーと同じ）

// 先に2つとも取ってから出す（片方が失敗したら、何も出さずに止める）
const committed = git([...DIFF, `${base}...HEAD`, ...pathspec], top);
const uncommitted = git([...DIFF, 'HEAD', ...pathspec], top);

if (committed === null || uncommitted === null) {
	stop('秘密情報のパスを外した git diff が失敗しました（外すパスが多すぎて、起こせないこともあります）');
}

const out = (s) => process.stdout.write(s);

out(`== 外したパス（秘密情報と、リンクを通る名前。${secrets.length} 件。中身は出していない。ほかのコマンドでも開かない） ==\n`);
out(secrets.map((p) => `${p}\n`).join(''));
out(`\n== git diff ${base}...HEAD ==\n`);
out(committed);
out('\n== git diff HEAD（未コミット。ステージ済みも入る） ==\n');
out(uncommitted);
out('\n== 未追跡のファイル（Read で読む） ==\n');
out(untracked.filter((p) => !secretSet.has(p)).map((p) => `${p}\n`).join(''));
