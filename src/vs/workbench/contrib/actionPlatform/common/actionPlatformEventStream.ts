/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ActionPlatformStreamMessage } from '../../../../platform/actionPlatformRequest/common/actionPlatformEventStream.js';

export const ACTION_PLATFORM_EVENTS_STREAM_PATH = 'api/v1/events/stream';

const RECONNECT = { min: 3_000, max: 5 * 60_000 };
const UNAVAILABLE = new Set([401, 403, 404]);

export interface IActionPlatformPlatformEvent {
	readonly id: number;
	readonly kind: string;
	readonly app_id?: string | null;
	readonly project_id?: string | null;
	readonly subject_id?: string;
	readonly status?: string | null;
}

export interface IServerSentEvent {
	readonly id?: string;
	readonly data: string;
}

export class ServerSentEventParser {

	private buffer = '';
	private id: string | undefined;
	private data: string[] = [];

	push(chunk: string): IServerSentEvent[] {
		const events: IServerSentEvent[] = [];
		const lines = (this.buffer + chunk).split(/\r\n|\n|\r(?!$)/);
		this.buffer = lines.pop() ?? '';

		for (const line of lines) {
			if (!line) {
				if (this.data.length) {
					events.push({ id: this.id, data: this.data.join('\n') });
				}

				this.id = undefined;
				this.data = [];
				continue;
			}

			const colon = line.indexOf(':');
			const field = colon < 0 ? line : line.slice(0, colon);
			const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');

			if (field === 'data') {
				this.data.push(value);
			} else if (field === 'id') {
				this.id = value;
			}
		}

		return events;
	}
}

export function parsePlatformEvent(data: string): IActionPlatformPlatformEvent | undefined {
	try {
		const event = JSON.parse(data) as IActionPlatformPlatformEvent | null;

		return typeof event?.kind === 'string' ? event : undefined;
	} catch {
		return undefined;
	}
}

export function changesPipelines(event: IActionPlatformPlatformEvent): boolean {
	return event.kind.startsWith('ci_run.') || event.kind.startsWith('pull_request.');
}

export type ActionPlatformStreamOpener = (lastEventId: string | undefined) => Promise<Event<ActionPlatformStreamMessage> | undefined>;

export type ActionPlatformStreamScheduler = (run: () => void, delayMs: number) => IDisposable;

export class ActionPlatformEventStreamClient extends Disposable {

	private readonly _onDidReceive = this._register(new Emitter<IActionPlatformPlatformEvent>());
	readonly onDidReceive = this._onDidReceive.event;

	private readonly connection = this._register(new MutableDisposable());
	private readonly retry = this._register(new MutableDisposable());
	private lastEventId: string | undefined;
	private delay = RECONNECT.min;
	private generation = 0;

	constructor(
		private readonly open: ActionPlatformStreamOpener,
		private readonly schedule: ActionPlatformStreamScheduler = (run, delayMs) => disposableTimeout(run, delayMs),
	) {
		super();
	}

	start(): void {
		this.stop();
		this.connect(this.generation);
	}

	stop(): void {
		this.generation++;
		this.connection.clear();
		this.retry.clear();
		this.lastEventId = undefined;
		this.delay = RECONNECT.min;
	}

	private async connect(generation: number): Promise<void> {
		let stream: Event<ActionPlatformStreamMessage> | undefined;

		try {
			stream = await this.open(this.lastEventId);
		} catch {
			this.reconnect(generation, 0);

			return;
		}

		if (!stream || generation !== this.generation || this._store.isDisposed) {
			return;
		}

		const parser = new ServerSentEventParser();
		this.connection.value = stream(message => {
			if (message.type === 'end') {
				this.connection.clear();
				this.reconnect(generation, message.status);

				return;
			}

			this.delay = RECONNECT.min;

			for (const { id, data } of parser.push(message.chunk)) {
				this.lastEventId = id ?? this.lastEventId;
				const event = parsePlatformEvent(data);

				if (event) {
					this._onDidReceive.fire(event);
				}
			}
		});
	}

	private reconnect(generation: number, status: number): void {
		if (generation !== this.generation || UNAVAILABLE.has(status)) {
			return;
		}

		const delay = status === 200 ? RECONNECT.min : this.delay;
		this.delay = status === 200 ? RECONNECT.min : Math.min(this.delay * 2, RECONNECT.max);
		this.retry.value = this.schedule(() => this.connect(generation), delay);
	}
}
