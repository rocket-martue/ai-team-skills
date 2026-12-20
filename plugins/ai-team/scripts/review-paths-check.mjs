#!/usr/bin/env node
// review-paths-check.mjs
// 純ちゃん（/code-review）と /security-review を呼ぶ前に、見せる差分のファイル名だけを照らす（#138）。
// 当たるかの判定は、ガードと健さんのラッパーと藤さんの差分（adversary-diff.mjs）と同じ共有モジュール（hooks/ai-team-config.mjs）に任せる。
// 名前だけを見る。差分の中身は出さない。ファイルは作らない・書き換えない。git は引数の配列で起こす（シェルを通さない）。
// 名前を集める処理は adversary-diff.mjs から写したもの（切り出さない。別のイシューでそろえる）。
//
// 呼び方：node "<プラグインの根>/scripts/review-paths-check.mjs" -C <作業の根> <基準>
//   -C：作業の根（worktree ならそのパス）。省けない
//   <基準>：比べる先（origin/<既定ブランチ>）。省けない。純ちゃんに渡す比べる先と同じもの
// 照らす名前：未コミット・ステージ済み・未追跡（名前の変更・写しは元の名前も）と、<基準>...HEAD と、<基準> HEAD（消した名前も出る）
// サブモジュールは、置き場所のパスまで照らす。中のファイルの名前は照らさない。
// 終了コード：
//   0 = 当たらない（1行目に印 review-paths-check: ok）
//   1 = 引数・git の失敗・名前のおかしいファイル（UTF-8 として正しくない・制御文字）
//   2 = 設定ファイルが壊れている
//   3 = 秘密情報に当たる名前がある（その名前を1行に1つ。基準側だけの変更には添え書き。照らせない名前もあれば、それも出す）
//   4 = 秘密情報には当たらないが、照らせない名前がある（名前と理由を1行に1つ。リンクを通る名前・入れ子のリポジトリ。呼ばない）

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { CONFIG_CANDIDATES, forPath, gitRoots, isSecretPath, readConfig, realPath, toSlash } from '../hooks/ai-team-config.mjs';

const OK_MARK = 'review-paths-check: ok';

// git の出力の上限（超えたら git の失敗として止める）
const MAX_BUFFER = 512 * 1024 * 1024;

function stop(message, code = 1) {
	process.stderr.write(`review-paths-check: ${message}\n`);
	process.exit(code);
}

// git を呼ぶ。出力はバイト列のまま返す。起こせない・0 以外で終わったら null
// pathspec の読み方を変える環境変数は渡さない（adversary-diff.mjs と同じ）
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

// git が出した名前の並び（NUL 区切り）を文字列にする。そのまま扱えない名前があれば、止める。
// - UTF-8 として正しくないバイト：置き換えの字になり、照らす名前が元の名前と変わる（Linux で起きる）
// - 制御文字（改行など。NUL は区切り）：1行に1つで出す名前の一覧が割れる
// ignoreBOM：名前の頭の U+FEFF を、BOM として落とさない（落とすと、判定に渡る名前が変わる）
function decodeNames(buffer) {
	let text;

	try {
		text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
	} catch {
		return stop('UTF-8 として正しくない名前のファイルに変更があります。秘密情報に当たるか確かめられないので、呼ばないでください');
	}

	if (/[\x01-\x1f\x7f]/.test(text)) {
		return stop('制御文字（改行など）を含む名前のファイルに変更があります。名前を取り違えるので、呼ばないでください');
	}

	return text;
}

function parseArgs(argv) {
	let dir = null;
	let base = null;
	const usage = '使い方: -C <作業の根> <基準>';

	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '-C' && dir === null && i + 1 < argv.length) {
			dir = argv[++i];
		} else if (base === null && !argv[i].startsWith('-')) {
			base = argv[i];
		} else {
			// - で始まる名前は、git のオプション（--output=x など）として読まれるので受けない
			stop(`知らない引数です: ${argv[i]}（${usage}）`);
		}
	}

	if (dir === null || dir.trim() === '' || dir.startsWith('-')) {
		stop(`作業の根（-C）がありません（${usage}）`);
	}

	if (base === null || base.trim() === '') {
		stop(`基準がありません（${usage}）`);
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
		stop(`${config.file} を読めません（${config.reason}）。足した秘密情報に当たるか確かめられないので、呼ばないでください`, 2);
	}

	if (config.status === 'ok') {
		extra.push(...config.secretRegexps);
	}
}

// ---- 名前を集める（健さんのラッパー・adversary-diff.mjs と同じ打ち方） ----
// --no-renames：名前を変えたファイルの、元の名前も出させる / -z：ASCII 以外の名前を引用させない
const DIFF = ['diff', '--name-only', '--no-renames', '-z', '--ignore-submodules=none'];
// 分かれ目からの差分と、基準の先頭とじかに比べる差分の両方（純ちゃんがどちらで比べるかは決め打たない）
// 基準が解けるのに分かれ目（merge-base）が無いとき（浅いクローン・履歴がつながらないブランチ）は、「基準はありますか？」と読ませない
if (git(['rev-parse', '--verify', '-q', `${base}^{commit}`], top) !== null && git(['merge-base', base, 'HEAD'], top) === null) {
	stop(`基準 ${base} と HEAD の分かれ目が無いので、差分を決められません（浅いクローン・履歴がつながらないブランチ）。呼ばないでください`);
}

const mergeBase = git([...DIFF, `${base}...HEAD`, '--'], top);

if (mergeBase === null) {
	stop(`git diff が失敗しました（基準 ${base} はありますか？ origin を fetch していますか？）`);
}

const direct = git([...DIFF, base, 'HEAD', '--'], top);

if (direct === null) {
	stop(`git diff が失敗しました（基準 ${base} はありますか？）`);
}

const status = git(['status', '--porcelain', '-z', '-uall', '--ignore-submodules=none'], top);

if (status === null) {
	stop('git status が失敗しました');
}

const mergeBaseNames = decodeNames(mergeBase).split('\0').filter((p) => p !== '');
const directNames = decodeNames(direct).split('\0').filter((p) => p !== '');
const names = [...mergeBaseNames, ...directNames];
// git status が末尾 / の1項目で出す名前（入れ子のリポジトリ。中の名前は照らせない）
const nested = new Set();
const statusNames = new Set();
// 各項目は「XY <パス>」。X か Y が R・C（名前を変えた・写した）の項目は、次の項目に元のパスだけが続く
const entries = decodeNames(status).split('\0');

for (let i = 0; i < entries.length; i++) {
	const entry = entries[i];

	if (entry.length < 4) {
		continue;
	}

	const xy = entry.slice(0, 2);
	const name = entry.slice(3);
	names.push(name);
	statusNames.add(name);

	if (name.endsWith('/')) {
		nested.add(name);
	}

	if (xy.includes('R') || xy.includes('C')) {
		i++;

		if (i < entries.length && entries[i] !== '') {
			names.push(entries[i]);
			statusNames.add(entries[i]);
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

const unique = [...new Set(names)];
// 入れ子のリポジトリの名前は、末尾の / を外して照らす。リンクの判定には通さない
const isSecret = (p) => isSecretPath(toSlash(nested.has(p) ? p.replace(/\/+$/, '') : p), extra);
const secrets = unique.filter(isSecret);
// 照らせない名前（理由つき）：入れ子のリポジトリと、リンクを通る名前
const unchecked = unique
	.filter((p) => !secrets.includes(p))
	.map((p) => (nested.has(p) ? [p, '入れ子のリポジトリ。中の名前を照らせない'] : viaLink(p) ? [p, 'リンクを通る名前。先が秘密情報か確かめられない'] : null))
	.filter((x) => x !== null);
// <基準> HEAD のじかの差分にだけ出た名前（<基準>...HEAD と git status には出ない）は、基準側だけの変更
const viaBranch = new Set([...mergeBaseNames, ...statusNames]);
const baseOnly = (p) => directNames.includes(p) && !viaBranch.has(p);
const show = (p) => (baseOnly(p) ? `${p}（基準側だけの変更。基準を取り込めば消える）` : p);
// 3 のときは、照らせない名前も添える

if (secrets.length > 0) {
	process.stdout.write(`review-paths-check: 秘密情報に当たる名前があります（${secrets.length} 件）。呼ばずに、まーちゅうに伝えてください\n`);
	process.stdout.write(secrets.map((p) => `${show(p)}\n`).join(''));

	if (unchecked.length > 0) {
		process.stdout.write(`review-paths-check: 照らせない名前もあります（${unchecked.length} 件）\n`);
		process.stdout.write(unchecked.map(([p, why]) => `${p}（${why}）\n`).join(''));
	}

	process.exitCode = 3;
} else if (unchecked.length > 0) {
	process.stdout.write(`review-paths-check: 照らせない名前があります（${unchecked.length} 件）。秘密情報か確かめられないので、呼ばずに、まーちゅうに伝えてください\n`);
	process.stdout.write(unchecked.map(([p, why]) => `${p}（${why}）\n`).join(''));
	process.exitCode = 4;
} else {
	process.stdout.write(`${OK_MARK}\n`);
}
