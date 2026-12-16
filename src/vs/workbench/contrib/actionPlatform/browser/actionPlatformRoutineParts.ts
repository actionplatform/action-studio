/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { cronPresetId, IRoutine, RoutineFilter, RoutineStatus } from '../common/actionPlatformRoutines.js';

export function scheduleLabel(cron: string): string {
	switch (cronPresetId(cron)) {
		case 'hourly': return localize('actionPlatform.routines.hourly', "Every hour");
		case 'daily': return localize('actionPlatform.routines.daily', "Every day 02:00");
		case 'weekdays': return localize('actionPlatform.routines.weekdays', "Weekdays 09:00");
		case 'weekly': return localize('actionPlatform.routines.weekly', "Mondays 08:00");
		default: return cron;
	}
}

export type RoutineDisplayState = RoutineStatus | 'failed';

/**
 * The state shown to the user: an active routine whose latest run failed reads as Failed.
 */
export function displayState(routine: Pick<IRoutine, 'runs'>, status: RoutineStatus): RoutineDisplayState {
	return status === 'active' && routine.runs[routine.runs.length - 1]?.outcome === 'failed' ? 'failed' : status;
}

export function statusLabel(status: RoutineDisplayState): string {
	switch (status) {
		case 'running': return localize('actionPlatform.routines.statusRunning', "Running");
		case 'needs': return localize('actionPlatform.routines.statusNeeds', "Needs approval");
		case 'failed': return localize('actionPlatform.routines.statusFailed', "Failed");
		case 'paused': return localize('actionPlatform.routines.statusPaused', "Paused");
		default: return localize('actionPlatform.routines.statusActive', "Active");
	}
}

export function filterLabel(filter: RoutineFilter): string {
	switch (filter) {
		case 'all': return localize('actionPlatform.routines.filterAll', "All");
		case 'needs': return localize('actionPlatform.routines.filterNeeds', "Needs you");
		default: return statusLabel(filter);
	}
}

export function nextRunLabel(routine: IRoutine, status: RoutineStatus): string {
	if (status === 'paused' || routine.nextRunAt === undefined) {
		return localize('actionPlatform.routines.noNext', "paused");
	}

	const minutes = Math.max(0, Math.round((routine.nextRunAt - Date.now()) / 60_000));

	if (minutes < 60) {
		return localize('actionPlatform.routines.inMinutes', "in {0} min", minutes);
	}

	return minutes < 2880 ? localize('actionPlatform.routines.inHours', "in {0} h", Math.round(minutes / 60)) : localize('actionPlatform.routines.inDays', "in {0} days", Math.round(minutes / 1440));
}

/**
 * "Next run in 27 min", or undefined when the routine is paused.
 */
export function nextRunSentence(routine: IRoutine, status: RoutineStatus): string | undefined {
	return status === 'paused' || routine.nextRunAt === undefined ? undefined : localize('actionPlatform.routines.nextRunSentence', "Next run {0}", nextRunLabel(routine, status));
}

export function summaryLine(...parts: readonly (string | undefined)[]): string {
	return parts.filter(Boolean).join(' \u00b7 ');
}

export function statusIcon(status: RoutineDisplayState): ThemeIcon {
	switch (status) {
		case 'failed': return Codicon.error;
		case 'running': return Codicon.play;
		case 'needs': return Codicon.warning;
		case 'paused': return Codicon.debugPause;
		default: return Codicon.clock;
	}
}
