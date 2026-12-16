/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITask, LaneStage } from './actionPlatformTasks.js';

export type TaskResultKind = 'attention' | 'waiting' | 'running' | 'merged' | 'review' | 'done' | 'none';

export interface ITaskResultSummary {
	readonly kind: TaskResultKind;
	readonly count: number;
	readonly total: number;
}

/**
 * One result for the whole task, picked by precedence so two states never show at once.
 */
export function taskResultSummary(task: Pick<ITask, 'apps'>): ITaskResultSummary {
	const total = task.apps.length;
	const count = (predicate: (lane: ITask['apps'][number]) => boolean) => task.apps.filter(predicate).length;
	const attention = count(lane => lane.status === 'failed' || lane.status === 'stopped' || (lane.status === 'blocked' && !lane.dependencyWait));
	const waiting = count(lane => lane.status === 'waiting');
	const running = count(lane => lane.status === 'running' || lane.status === 'queued' || (lane.status === 'blocked' && !!lane.dependencyWait));
	const merged = count(lane => lane.stage === LaneStage.Merged);
	const review = count(lane => lane.stage === LaneStage.Review && lane.status !== 'failed');
	const done = count(lane => lane.status === 'done');

	if (!total) {
		return { kind: 'none', count: 0, total };
	}

	if (attention) {
		return { kind: 'attention', count: attention, total };
	}

	if (waiting) {
		return { kind: 'waiting', count: waiting, total };
	}

	if (running) {
		return { kind: 'running', count: running, total };
	}

	if (merged === total) {
		return { kind: 'merged', count: merged, total };
	}

	if (review) {
		return { kind: 'review', count: review, total };
	}

	if (done === total) {
		return { kind: 'done', count: done, total };
	}

	return { kind: 'none', count: 0, total };
}

/**
 * Total tokens and the longest stage span across lanes, from recorded data only.
 */
export function taskFacts(task: Pick<ITask, 'apps'>): { readonly tokens: number; readonly duration?: number } {
	let tokens = 0;
	let start: number | undefined;
	let end: number | undefined;

	for (const lane of task.apps) {
		tokens += (lane.usage?.inputTokens ?? 0) + (lane.usage?.outputTokens ?? 0);

		for (const record of lane.stages ?? []) {
			start = start === undefined || record.startedAt < start ? record.startedAt : start;

			const last = record.finishedAt ?? record.startedAt;

			end = end === undefined || last > end ? last : end;
		}
	}

	return { tokens, duration: start !== undefined && end !== undefined && end > start ? end - start : undefined };
}
