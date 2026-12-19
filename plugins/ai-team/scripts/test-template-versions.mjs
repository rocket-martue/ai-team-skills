#!/usr/bin/env node
// test-template-versions.mjs
// 手で写すひな形（repo-files/ の2つ）の版の印と、plugins/ai-team/template-versions.json が合っているかを確かめる（#137）。
// ひな形の中身を変えたのに版も sha256 も直していないと、ここで落ちる。
// 使い方（リポジトリの根から）: node plugins/ai-team/scripts/test-template-versions.mjs
// 終了コード: 0 = すべて通った / 1 = 1つでも落ちた。依存なし。

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(here, '..');
const repoRoot = path.resolve(pluginRoot, '..', '..');
const versionsFile = path.join(pluginRoot, 'template-versions.json');

// 印の名前 → ひな形の場所（リポジトリの根から）
const TEMPLATES = {
	'codex-agents': 'repo-files/codex/AGENTS.md',
	ganesha: 'repo-files/docs/team/Ganesha.md',
};

function markPattern(name) {
	return new RegExp(`^\\s*<!--\\s*ai-team:\\s*${name}\\s+v(\\d+)\\s*-->\\s*$`);
}

// ひな形の印の版。名前が同じ印が複数あれば一番小さい版。無ければ null
function readMark(text, name) {
	const re = markPattern(name);
	let found = null;
	for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
		const m = line.match(re);
		if (m === null) continue;
		const v = Number(m[1]);
		if (Number.isSafeInteger(v) && (found === null || v < found)) found = v;
	}
	return found;
}

// そのファイル自身の印の行だけを除き、改行を LF にそろえた中身の sha256（ほかの名前の印は中身として数える）
function contentHash(text, name) {
	const re = markPattern(name);
	const body = text
		.replace(/^\uFEFF/, '')
		.split(/\r?\n/)
		.filter((line) => !re.test(line))
		.join('\n');

	return createHash('sha256').update(body, 'utf8').digest('hex');
}

let failed = 0;

function check(name, ok, hint = '') {
	if (!ok) {
		failed++;
	}
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || hint === '' ? '' : `\n     ${hint}`}`);
}

let versions = null;
try {
	versions = JSON.parse(readFileSync(versionsFile, 'utf8').replace(/^\uFEFF/, ''));
} catch (e) {
	check('template-versions.json を読める', false, String(e.message));
}

// null・配列・数字など、オブジェクトでなければ落とす（読めたが中身が無い、で全部通らないように）
if (versions !== null && (typeof versions !== 'object' || Array.isArray(versions))) {
	check('template-versions.json がオブジェクト', false, `中身：${JSON.stringify(versions)}`);
	versions = null;
} else if (versions === null && failed === 0) {
	check('template-versions.json がオブジェクト', false, '中身：null');
}

if (versions !== null) {
	check('template-versions.json を読める', true);
	check(
		'template-versions.json のキーが、ひな形の名前と同じ',
		JSON.stringify(Object.keys(versions).sort()) === JSON.stringify(Object.keys(TEMPLATES).sort()),
		`ひな形の名前：${Object.keys(TEMPLATES).join('・')}`
	);

	for (const [name, rel] of Object.entries(TEMPLATES)) {
		const entry = versions[name];
		const okShape = Boolean(entry) && Number.isSafeInteger(entry.version) && entry.version >= 0 && typeof entry.sha256 === 'string';
		check(`${name}: template-versions.json の形（version は 0 以上の整数、sha256 は文字列）`, okShape);
		if (!okShape) {
			continue;
		}

		let text = null;
		try {
			text = readFileSync(path.join(repoRoot, ...rel.split('/')), 'utf8');
		} catch (e) {
			check(`${name}: ひな形（${rel}）を読める`, false, String(e.message));
			continue;
		}

		const mark = readMark(text, name);
		check(
			`${name}: ひな形の印の版（${mark === null ? '印なし' : `v${mark}`}）が、template-versions.json の version（v${entry.version}）と同じ`,
			mark === entry.version,
			`ひな形の中身を変えたなら、${rel} の印の行と template-versions.json の version を1つ上げる。`
		);

		const hash = contentHash(text, name);
		check(
			`${name}: ひな形の中身の sha256 が、template-versions.json の sha256 と同じ`,
			hash === entry.sha256,
			`中身が変わっています。写し直してもらう変更なら、印の版と version を上げる。表記だけの直しなら、版は上げずに sha256 を ${hash} に直す（PR の本文にそう書く）。`
		);
	}
}

if (failed > 0) {
	console.log(`\n${failed} 件失敗`);
	process.exit(1);
}

console.log('\n全部通った');
