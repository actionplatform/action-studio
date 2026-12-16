/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { appendLogEvent, fenceCode, findTextMatches, formatLogTime, groupLogEvents, ILogEvent, isLongLogText, isStackLine, logTextFormat, matchesLogQuery, splitLinks } from '../../common/actionPlatformTaskLog.js';

function event(at: number, kind: string, text: string, appId = 'a'): ILogEvent {
	return { at, appId, kind, text };
}

suite('ActionPlatform task log', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('groups consecutive repeats only', () => {
		const groups = groupLogEvents([
			event(1, 'toolCall', 'Read a.ts'),
			event(2, 'toolCall', 'Read a.ts '),
			event(3, 'toolResult', 'Read a.ts'),
			event(4, 'toolCall', 'Read a.ts'),
		]);

		assert.deepStrictEqual(groups.map(group => group.events.map(entry => entry.at)), [[1, 2], [3], [4]]);
	});

	test('appends incrementally into the last group', () => {
		const groups = groupLogEvents([event(1, 'command', 'ls')]);

		assert.deepStrictEqual([
			appendLogEvent(groups, event(2, 'command', 'ls')),
			appendLogEvent(groups, event(3, 'command', 'pwd')),
			groups.map(group => group.events.length),
		], [true, false, [2, 1]]);
	});

	test('filters by app, clear time, type and search', () => {
		const query = { appId: 'a', clearedAt: 2, filter: 'commands' as const, query: 'TEST' };

		assert.deepStrictEqual([
			event(3, 'command', 'npm test'),
			event(1, 'command', 'npm test'),
			event(3, 'command', 'npm test', 'b'),
			event(3, 'message', 'npm test'),
			event(3, 'command', 'npm run build'),
		].map(entry => matchesLogQuery(entry, query)), [true, false, false, false, false]);
	});

	test('finds non-overlapping case-insensitive matches', () => {
		assert.deepStrictEqual([findTextMatches('aAaA b', 'aa'), findTextMatches('text', '  ')], [[{ start: 0, end: 2 }, { start: 2, end: 4 }], []]);
	});

	test('splits links without trailing punctuation', () => {
		assert.deepStrictEqual(splitLinks('see https://x.io/a/1. done'), [
			{ text: 'see ' },
			{ text: 'https://x.io/a/1', href: 'https://x.io/a/1' },
			{ text: '. done' },
		]);
	});

	test('detects formats, stack lines and long text', () => {
		assert.deepStrictEqual([
			logTextFormat('message', 'hi'),
			logTextFormat('command', 'ls'),
			logTextFormat('toolResult', 'Error: x\n    at f (a.js:1:2)'),
			logTextFormat('toolResult', 'diff --git a/x b/x\n+1'),
			logTextFormat('toolResult', 'ok'),
			isStackLine('    at f (a.js:1:2)'),
			isStackLine('at the end'),
			isLongLogText('x\n'.repeat(20)),
			isLongLogText('short'),
		], ['markdown', 'command', 'error', 'diff', 'plain', true, false, true, false]);
	});

	test('fences code longer than inner backticks and pads time', () => {
		assert.deepStrictEqual([fenceCode('a ```` b', 'diff'), formatLogTime(new Date(2026, 0, 1, 7, 5, 9).getTime())], ['`````diff\na ```` b\n`````', '07:05:09']);
	});
});
