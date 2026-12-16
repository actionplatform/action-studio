/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAppIssue } from './actionPlatformAppIssues.js';
import { AutonomyLevel } from './actionPlatformAutonomy.js';
import { PIPELINE_PRESETS } from './actionPlatformNewTaskPipeline.js';
import { ITask, PipelinePreset } from './actionPlatformTasks.js';

export const MAX_TASKS_PER_POLL = 3;

const HOUR = 3_600_000;

/**
 * The open issues that carry the trigger label and have no task yet.
 */
export function triggerIssues(issues: readonly IAppIssue[], label: string, tasks: readonly ITask[]): readonly IAppIssue[] {
	const wanted = label.trim().toLowerCase();

	if (!wanted) {
		return [];
	}

	const known = new Set(tasks.flatMap(task => [task.issue?.url, ...task.apps.map(lane => lane.issue?.url)]).filter((url): url is string => !!url).map(url => url.toLowerCase()));

	return issues.filter(issue => issue.state === 'open' && issue.labels.some(name => name.toLowerCase() === wanted) && !known.has(issue.url.toLowerCase()));
}

/**
 * Tasks created by a trigger never run without a gate, whatever the setting says.
 */
export function triggerAutonomy(level: unknown): AutonomyLevel {
	return level === 'ask' ? 'ask' : 'safe';
}

export function triggerPreset(value: unknown): PipelinePreset {
	return PIPELINE_PRESETS.find(preset => preset === value) ?? 'auto';
}

export function scheduleDue(lastRun: number | undefined, now: number, hours: number): boolean {
	return hours > 0 && (lastRun === undefined || now - lastRun >= hours * HOUR);
}

export function scheduledAuditTitle(now: number, project: string): string {
	return `Scheduled audit ${new Date(now).toISOString().slice(0, 10)}: ${project}`;
}

export const SCHEDULED_AUDIT_DESCRIPTION = 'Audit this application: security problems, bugs, missing tests, outdated or vulnerable dependencies and risky configuration. Report what you found and open one issue per finding.';
