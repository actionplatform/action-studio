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

export function statusLabel(status: RoutineStatus): string {
	switch (status) {
		case 'running': return localize('actionPlatform.routines.statusRunning', "Running");
		case 'needs': return localize('actionPlatform.routines.statusNeeds', "Needs You");
		case 'paused': return localize('actionPlatform.routines.statusPaused', "Paused");
		default: return localize('actionPlatform.routines.statusActive', "Active");
	}
}

export function filterLabel(filter: RoutineFilter): string {
	return filter === 'all' ? localize('actionPlatform.routines.filterAll', "All") : statusLabel(filter === 'needs' ? 'needs' : filter);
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

export function statusIcon(status: RoutineStatus): ThemeIcon {
	switch (status) {
		case 'running': return Codicon.play;
		case 'needs': return Codicon.warning;
		case 'paused': return Codicon.debugPause;
		default: return Codicon.clock;
	}
}
