/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { estimateTokens } from './contextEngine/contextEngine.js';

export const SKILLS_INDEX_BUDGET = 1500;
export const SKILL_DESCRIPTION_MAX = 160;

export interface IPlatformSkill {
	readonly name: string;
	readonly description: string;
	readonly path: string;
}

/**
 * Reads the name and the one-line description from a SKILL.md frontmatter block.
 */
export function parseSkillFrontmatter(text: string): { readonly name: string; readonly description: string } | undefined {
	const block = /^---\r?\n(?<body>[\s\S]*?)\r?\n---/.exec(text)?.groups?.body;

	if (!block) {
		return undefined;
	}

	const read = (key: string): string => {
		const match = new RegExp(`^${key}:[ \\t]*(?<value>.*)$`, 'm').exec(block);
		const value = (match?.groups?.value ?? '').trim();

		return value.replace(/^(["'])(?<inner>.*)\1$/, '$<inner>').trim();
	};
	const name = read('name');

	if (!name) {
		return undefined;
	}

	return { name, description: read('description') };
}

function shorten(text: string, max: number): string {
	const line = text.replace(/\s+/g, ' ').trim();

	return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/**
 * Renders a compact index of the platform skills for agents that have no plugin support, keeping whole entries while they fit the token budget.
 */
export function buildSkillsIndex(skills: readonly IPlatformSkill[], budget: number = SKILLS_INDEX_BUDGET): string {
	const header = [
		'# Platform skills',
		'',
		'Read the SKILL.md of a skill before running the workflow it covers.',
		'',
	].join('\n');
	const lines: string[] = [];
	let tokens = estimateTokens(header);

	for (const skill of [...skills].sort((a, b) => a.name.localeCompare(b.name))) {
		const line = `- ${skill.name}: ${shorten(skill.description, SKILL_DESCRIPTION_MAX)} (${skill.path})`;
		const cost = estimateTokens(`${line}\n`);

		if (tokens + cost > budget) {
			break;
		}

		lines.push(line);
		tokens += cost;
	}

	return lines.length ? `${header}${lines.join('\n')}` : '';
}

/**
 * Adds the skills index to a briefing, ahead of its output contract so the contract stays last.
 */
export function withSkillsIndex(prompt: string, index: string): string {
	if (!index) {
		return prompt;
	}

	const marker = '# Output contract';
	const at = prompt.lastIndexOf(marker);

	if (at < 0) {
		return `${prompt.trimEnd()}\n\n${index}\n`;
	}

	return `${prompt.slice(0, at)}${index}\n\n${prompt.slice(at)}`;
}
