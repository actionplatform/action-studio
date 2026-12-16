/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITask, ITaskApp, TaskState } from './actionPlatformTasks.js';

const DAY_MS = 24 * 3_600_000;

export type LaneNoticeKind = 'gate' | 'blocked' | 'failed' | 'done';

/**
 * What a lane change is worth telling the developer, or undefined when nothing needs them.
 */
export function laneNoticeKind(lane: Pick<ITaskApp, 'status' | 'dependencyWait'>): LaneNoticeKind | undefined {
	switch (lane.status) {
		case 'waiting': return 'gate';
		case 'blocked': return lane.dependencyWait ? undefined : 'blocked';
		case 'failed': return 'failed';
		case 'done': return 'done';
		default: return undefined;
	}
}

function usage(task: ITask): { readonly input: number; readonly output: number } {
	return task.apps.reduce((total, lane) => ({ input: total.input + (lane.usage?.inputTokens ?? 0), output: total.output + (lane.usage?.outputTokens ?? 0) }), { input: 0, output: 0 });
}

function appNames(task: ITask): string {
	return task.apps.map(lane => lane.appName).join(', ');
}

/**
 * A Markdown summary of what finished, what waits for the developer and what the agents used in the last day.
 */
export function buildDigest(tasks: readonly ITask[], now: number, windowMs = DAY_MS): string {
	const since = now - windowMs;
	const open = tasks.filter(task => !task.archived);
	const finished = open.filter(task => task.state === TaskState.Done && task.updatedAt >= since);
	const stuck = open.flatMap(task => task.apps.filter(lane => ['waiting', 'blocked', 'failed', 'stopped'].includes(lane.status) && !lane.dependencyWait).map(lane => `- ${task.id} ${task.title}: ${lane.appName} ${lane.status}${lane.blockedReason ? `, ${lane.blockedReason.split('\n')[0]}` : ''}`));
	const running = open.reduce((count, task) => count + task.apps.filter(lane => lane.status === 'running' || lane.status === 'queued').length, 0);
	const recent = open.filter(task => task.updatedAt >= since).map(usage).reduce((total, entry) => ({ input: total.input + entry.input, output: total.output + entry.output }), { input: 0, output: 0 });

	return [
		'# Action Studio digest',
		'',
		`Last ${Math.round(windowMs / 3_600_000)} hours, generated ${new Date(now).toISOString()}.`,
		'',
		`## Finished (${finished.length})`,
		...finished.length ? finished.map(task => `- ${task.id} ${task.title} (${appNames(task)})`) : ['- Nothing finished.'],
		'',
		`## Needs you (${stuck.length})`,
		...stuck.length ? stuck : ['- Nothing waits for you.'],
		'',
		`## Running (${running})`,
		'',
		'## Usage',
		'',
		`Tasks active in the window used ${recent.input} input and ${recent.output} output tokens.`,
		'',
	].join('\n');
}
