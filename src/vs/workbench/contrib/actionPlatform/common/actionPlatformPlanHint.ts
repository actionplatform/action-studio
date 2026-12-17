/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { AutonomyLevel } from './actionPlatformAutonomy.js';
import { IRoutinePowers, normalizeEmailRecipients } from './actionPlatformRoutines.js';
import { IStepGrants, stepGrants } from './actionPlatformSteps.js';
import { effectLabel, StepEffect } from './actionPlatformStepTools.js';

/**
 * The effects a plan can reach with these grants, from least to most consequential.
 */
export function reachableEffects(grants: IStepGrants): StepEffect[] {
	const effects: StepEffect[] = ['read'];

	if (grants.local) {
		effects.push('local');
	}

	if (grants.issues || grants.pullRequest) {
		effects.push('externalReversible');
	}

	if (grants.ship || (grants.email && grants.emailRecipients.length > 0)) {
		effects.push('externalIrreversible');
	}

	return effects;
}

/**
 * The effects a routine plan can reach with its permissions and autonomy.
 */
export function routineReach(powers: IRoutinePowers, autonomy: AutonomyLevel, emailRecipients: readonly string[]): StepEffect[] {
	return reachableEffects(stepGrants(powers, autonomy, emailRecipients));
}

/**
 * The sentence that tells what the agent can reach with the permissions of a routine.
 */
export function planHint(powers: IRoutinePowers, autonomy: AutonomyLevel, emailRecipients: readonly string[]): string {
	const reach = routineReach(powers, autonomy, emailRecipients).map(effectLabel).join('; ');

	return localize('actionPlatform.routine.planHint', "With these permissions the agent can reach: {0}.", reach);
}

/**
 * The valid recipients of a text where addresses are separated by commas, semicolons or new lines.
 */
export function parseEmailRecipients(text: string): string[] {
	return normalizeEmailRecipients(text.split(/[,;\n]+/));
}
