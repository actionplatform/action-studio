/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { actionPlatformEventStream, ActionPlatformStreamMessage } from '../../../../../platform/actionPlatformRequest/common/actionPlatformEventStream.js';
import { ActionPlatformEventStreamClient, changesPipelines, parsePlatformEvent, ServerSentEventParser } from '../../common/actionPlatformEventStream.js';

suite('Action Platform event stream', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('parses frames split across chunks and skips keep-alives', () => {
		const parser = new ServerSentEventParser();

		assert.deepStrictEqual([
			parser.push('retry: 3000\n\n: keep-alive\n\nid: 1\nevent: ci_run.created\nda'),
			parser.push('ta: {"a":1}\r'),
			parser.push('\n\r\n'),
		], [[], [], [{ id: '1', data: '{"a":1}' }]]);
	});

	test('ignores broken events and picks the ones that change pipelines', () => {
		assert.deepStrictEqual([
			parsePlatformEvent('nope'),
			parsePlatformEvent('null'),
			['ci_run.updated', 'pull_request.created', 'session.updated'].map(kind => changesPipelines({ id: 1, kind })),
		], [undefined, undefined, [true, true, false]]);
	});

	test('resumes from the last id and backs off on failures', async () => {
		const opened: (string | undefined)[] = [];
		const delays: number[] = [];
		const received: string[] = [];
		const stream = store.add(new Emitter<ActionPlatformStreamMessage>());
		let next = () => { };
		const client = store.add(new ActionPlatformEventStreamClient(async lastEventId => {
			opened.push(lastEventId);

			return stream.event;
		}, (run, delayMs) => {
			delays.push(delayMs);
			next = run;

			return toDisposable(() => { });
		}));
		store.add(client.onDidReceive(event => received.push(event.kind)));

		client.start();
		await timeout(0);
		stream.fire({ type: 'data', chunk: 'id: 7\ndata: {"id":7,"kind":"ci_run.updated"}\n\n' });

		for (const status of [200, 0, 502]) {
			stream.fire({ type: 'end', status });
			next();
			await timeout(0);
		}

		assert.deepStrictEqual({ opened, delays, received }, { opened: [undefined, '7', '7', '7'], delays: [3000, 3000, 6000], received: ['ci_run.updated'] });
	});

	test('stops for good when the server has no stream', async () => {
		const stream = store.add(new Emitter<ActionPlatformStreamMessage>());
		const delays: number[] = [];
		const client = store.add(new ActionPlatformEventStreamClient(async () => stream.event, (_run, delayMs) => {
			delays.push(delayMs);

			return toDisposable(() => { });
		}));

		client.start();
		await timeout(0);
		stream.fire({ type: 'end', status: 404 });

		assert.deepStrictEqual({ delays, listening: stream.hasListeners() }, { delays: [], listening: false });
	});

	function collect(url: string, response: () => Response): Promise<ActionPlatformStreamMessage[]> {
		return new Promise(resolve => {
			const messages: ActionPlatformStreamMessage[] = [];
			const listener = actionPlatformEventStream({ url, headers: {} }, async () => response())(message => {
				messages.push(message);

				if (message.type === 'end') {
					listener.dispose();
					resolve(messages);
				}
			});
		});
	}

	test('delivers the body as it arrives and refuses plain http', async () => {
		assert.deepStrictEqual([
			await collect('https://host.test/stream', () => new Response('data: 1\n\n')),
			await collect('https://host.test/stream', () => new Response('', { status: 404 })),
			await collect('http://host.test/stream', () => new Response('data: 1\n\n')),
		], [
			[{ type: 'data', chunk: 'data: 1\n\n' }, { type: 'end', status: 200 }],
			[{ type: 'end', status: 404 }],
			[{ type: 'end', status: 0 }],
		]);
	});
});
