/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { isAllowedActionPlatformUrl } from './actionPlatformRequest.js';

export const ACTION_PLATFORM_STREAM_EVENT = 'eventStream';
export const ACTION_PLATFORM_STREAM_IDLE_TIMEOUT = 60_000;

export interface IActionPlatformStreamRequest {
	readonly url: string;
	readonly headers: Record<string, string>;
}

export type ActionPlatformStreamMessage =
	| { readonly type: 'data'; readonly chunk: string }
	| { readonly type: 'end'; readonly status: number };

export type ActionPlatformStreamFetch = (url: string, init: { method: string; headers: Record<string, string>; redirect: 'manual'; signal: AbortSignal }) => Promise<Response>;

export function actionPlatformEventStream(request: IActionPlatformStreamRequest, fetch: ActionPlatformStreamFetch, idleTimeoutMs = ACTION_PLATFORM_STREAM_IDLE_TIMEOUT): Event<ActionPlatformStreamMessage> {
	const controller = new AbortController();
	const emitter = new Emitter<ActionPlatformStreamMessage>({
		onWillAddFirstListener: () => queueMicrotask(() => pump()),
		onDidRemoveLastListener: () => controller.abort()
	});

	const pump = async () => {
		let status = 0;
		let idle: ReturnType<typeof setTimeout> | undefined;
		const alive = () => {
			clearTimeout(idle);
			idle = setTimeout(() => controller.abort(), idleTimeoutMs);
		};

		try {
			if (!request || typeof request.url !== 'string' || !isAllowedActionPlatformUrl(request.url)) {
				return;
			}

			alive();

			const response = await fetch(request.url, { method: 'GET', headers: request.headers, redirect: 'manual', signal: controller.signal });
			status = response.status;

			if (status !== 200 || !response.body) {
				return;
			}

			const reader = response.body.getReader();
			const decoder = new TextDecoder();

			while (true) {
				const { done, value } = await reader.read();

				if (done) {
					break;
				}

				alive();
				emitter.fire({ type: 'data', chunk: decoder.decode(value, { stream: true }) });
			}
		} catch {
			status = 0;
		} finally {
			clearTimeout(idle);
			emitter.fire({ type: 'end', status });
		}
	};

	return emitter.event;
}
