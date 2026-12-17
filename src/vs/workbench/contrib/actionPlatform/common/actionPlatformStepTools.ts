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

export type StepToolId = 'read' | 'shell' | 'agent';

/**
 * A tool a custom step may use. The effect of the `agent` tool is declared by the step, the others are fixed.
 */
export interface IStepTool {
	readonly id: StepToolId;
	readonly label: string;
	readonly effect: StepEffect;
}

export const STEP_TOOLS: readonly IStepTool[] = [
	{ id: 'read', label: localize('actionPlatform.stepTool.read', "Read-only analysis"), effect: 'read' },
	{ id: 'shell', label: localize('actionPlatform.stepTool.shell', "Commands in the worktree"), effect: 'local' },
	{ id: 'agent', label: localize('actionPlatform.stepTool.agent', "Any task"), effect: 'externalIrreversible' },
];

const LEGACY_AGENT_TOOLS: ReadonlySet<string> = new Set(['email', 'webhook']);

/**
 * The catalog entry of a tool id, or undefined when the id is not in the catalog. Stored `email` and `webhook` steps run as `agent` steps.
 */
export function stepTool(id: string | undefined): IStepTool | undefined {
	if (id === undefined) {
		return undefined;
	}

	const key = LEGACY_AGENT_TOOLS.has(id) ? 'agent' : id;

	return STEP_TOOLS.find(tool => tool.id === key);
}

/**
 * The effect a step declared for the `agent` tool, or irreversible when it declared none or an invalid one.
 */
export function declaredEffect(value: unknown): StepEffect {
	return isStepEffect(value) ? value : 'externalIrreversible';
}
