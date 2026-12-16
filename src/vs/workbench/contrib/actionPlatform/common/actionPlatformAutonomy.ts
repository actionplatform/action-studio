/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITask, ITaskApp, LaneStage } from './actionPlatformTasks.js';

export type AutonomyLevel = 'ask' | 'safe' | 'full';

export const AUTONOMY_LEVELS: readonly AutonomyLevel[] = ['ask', 'safe', 'full'];

const ASK_GATES: readonly LaneStage[] = [LaneStage.Push, LaneStage.ReleaseDev, LaneStage.Merge, LaneStage.ReleaseProd];
const SAFE_GATES: readonly LaneStage[] = [LaneStage.Merge, LaneStage.ReleaseProd];

export function normalizeAutonomy(value: unknown): AutonomyLevel {
	return AUTONOMY_LEVELS.find(level => level === value) ?? 'full';
}

/**
 * The stages that wait for a human before they run at an autonomy level.
 */
export function autonomyGates(level: AutonomyLevel): readonly LaneStage[] {
	switch (level) {
		case 'ask': return ASK_GATES;
		case 'safe': return SAFE_GATES;
		default: return [];
	}
}

/**
 * Minutes since the first stage of the task started, or 0 when nothing ran yet.
 */
export function taskElapsedMinutes(task: Pick<ITask, 'apps'>, now: number): number {
	let first = Number.POSITIVE_INFINITY;

	for (const lane of task.apps) {
		for (const record of lane.stages ?? []) {
			first = Math.min(first, record.startedAt);
		}
	}

	return Number.isFinite(first) ? Math.max(0, Math.floor((now - first) / 60_000)) : 0;
}

function failureKey(message: string): string {
	return message.split('\n')[0].replace(/\d+/g, '#').trim().slice(0, 200);
}

/**
 * Whether the failure repeats the last recorded failures of the lane at the same stage.
 */
export function isRepeatedFailure(lane: Pick<ITaskApp, 'stages'>, stage: LaneStage, message: string, times = 2): boolean {
	const failures = [...lane.stages ?? []].reverse().filter(record => record.status === 'failed' && record.error).slice(0, times);

	return failures.length === times && failures.every(record => record.stage === stage && failureKey(record.error!.message) === failureKey(message));
}
