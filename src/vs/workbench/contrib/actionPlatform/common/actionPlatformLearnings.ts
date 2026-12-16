/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITaskApp } from './actionPlatformTasks.js';

/**
 * The indexes of the context updates a lane proposed that nobody saved or discarded yet.
 */
export function pendingUpdateIndexes(lane: Pick<ITaskApp, 'contextUpdates'>): readonly number[] {
	return (lane.contextUpdates ?? []).flatMap((update, index) => update.resolution ? [] : [index]);
}
