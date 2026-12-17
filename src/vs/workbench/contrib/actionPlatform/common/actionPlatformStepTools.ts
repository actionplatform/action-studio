/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';

/**
 * What a step can do to the world, from least to most consequential.
 */
export type StepEffect = 'read' | 'local' | 'externalReversible' | 'externalIrreversible';

export const STEP_EFFECTS: readonly StepEffect[] = ['read', 'local', 'externalReversible', 'externalIrreversible'];

/**
 * The position of an effect in the order read < local < externalReversible < externalIrreversible.
 */
export function effectRank(effect: StepEffect): number {
	return STEP_EFFECTS.indexOf(effect);
}

/**
 * The short name of an effect for badges and hints.
 */
export function effectLabel(effect: StepEffect): string {
	switch (effect) {
		case 'read': return localize('actionPlatform.stepEffect.read', "read");
		case 'local': return localize('actionPlatform.stepEffect.local', "local");
		case 'externalReversible': return localize('actionPlatform.stepEffect.externalReversible', "external, reversible");
		case 'externalIrreversible': return localize('actionPlatform.stepEffect.externalIrreversible', "external, irreversible");
	}
}

export function isStepEffect(value: unknown): value is StepEffect {
	return STEP_EFFECTS.some(effect => effect === value);
}

export type StepToolId = 'read' | 'shell' | 'email' | 'webhook';

export type StepToolRequirement = 'emailRecipients' | 'webhookUrl';

/**
 * A tool a custom step may use. The catalog is closed: its effect is the one the engine enforces.
 */
export interface IStepTool {
	readonly id: StepToolId;
	readonly label: string;
	readonly effect: StepEffect;
	readonly requires: readonly StepToolRequirement[];
}

export const STEP_TOOLS: readonly IStepTool[] = [
	{ id: 'read', label: localize('actionPlatform.stepTool.read', "Read-only analysis"), effect: 'read', requires: [] },
	{ id: 'shell', label: localize('actionPlatform.stepTool.shell', "Commands in the worktree"), effect: 'local', requires: [] },
	{ id: 'email', label: localize('actionPlatform.stepTool.email', "Send an email"), effect: 'externalIrreversible', requires: ['emailRecipients'] },
	{ id: 'webhook', label: localize('actionPlatform.stepTool.webhook', "Call a webhook"), effect: 'externalIrreversible', requires: ['webhookUrl'] },
];

/**
 * The catalog entry of a tool id, or undefined when the id is not in the catalog.
 */
export function stepTool(id: string | undefined): IStepTool | undefined {
	return id === undefined ? undefined : STEP_TOOLS.find(tool => tool.id === id);
}
