/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PipelinePreset } from './actionPlatformTasks.js';

export const PLANNABLE_PRESETS: readonly PipelinePreset[] = ['full', 'testRelease', 'pullRequest', 'agentOnly', 'audit'];

export const AUDIT_FINDINGS_MARKER = 'AUDIT_FINDINGS:';

const MAX_FINDINGS = 20;
const MIN_REPORT_LENGTH = 40;

export interface ITaskPlan {
	readonly preset: PipelinePreset;
	readonly reason: string;
}

export interface IAuditFinding {
	readonly title: string;
	readonly severity: string;
	readonly body: string;
}

const SEVERITIES: readonly string[] = ['critical', 'high', 'medium', 'low'];

export function planPrompt(title: string, description: string): string {
	return [
		'Choose how the task below must be delivered.',
		'Presets: "audit" (analysis only: read the code, report and open issues, never change files), "agentOnly" (the agent works and runs the checks, nothing is committed), "pullRequest" (code change delivered as a pull request), "testRelease" (code change released to the dev scope), "full" (code change delivered to production).',
		'Use "audit" for audits, reviews, investigations and reports. Use "full" when unsure about a code change.',
		'Reply with JSON only, no code fence and no commentary: {"preset": "...", "reason": "..."}',
		'',
		JSON.stringify({ title, description }),
	].join('\n');
}

export function parsePlan(output: string): ITaskPlan | undefined {
	const start = output.indexOf('{');
	const end = output.lastIndexOf('}');

	if (start < 0 || end <= start) {
		return undefined;
	}

	try {
		const value = JSON.parse(output.slice(start, end + 1)) as { preset?: unknown; reason?: unknown };
		const preset = PLANNABLE_PRESETS.find(candidate => candidate === value.preset);

		return preset ? { preset, reason: typeof value.reason === 'string' ? value.reason.trim() : '' } : undefined;
	} catch {
		return undefined;
	}
}

export function auditSection(): string {
	return [
		'# Audit',
		'',
		'This task is an audit. Read the code and the repository state, run read-only commands, and do not change, create or delete any file.',
		'Write the report as your final message: scope, method, what is fine and what is not.',
		`After the report add one line \`${AUDIT_FINDINGS_MARKER} <json>\` where the json is an array of the problems worth an issue: [{"title": "...", "severity": "critical|high|medium|low", "body": "evidence, impact and the suggested fix in Markdown"}]. Use [] when there are none.`,
		'End with the line `NO_CHANGES_NEEDED: audit complete`.',
	].join('\n');
}

export function parseAuditFindings(output: string): readonly IAuditFinding[] {
	const marker = output.lastIndexOf(AUDIT_FINDINGS_MARKER);

	if (marker < 0) {
		return [];
	}

	const rest = output.slice(marker + AUDIT_FINDINGS_MARKER.length);
	const start = rest.indexOf('[');
	const end = rest.lastIndexOf(']');

	if (start < 0 || end <= start) {
		return [];
	}

	try {
		const value = JSON.parse(rest.slice(start, end + 1)) as readonly { title?: unknown; severity?: unknown; body?: unknown }[];
		const findings: IAuditFinding[] = [];

		for (const entry of Array.isArray(value) ? value : []) {
			if (typeof entry?.title === 'string' && entry.title.trim() && typeof entry.body === 'string') {
				const severity = typeof entry.severity === 'string' ? entry.severity.toLowerCase() : '';

				findings.push({ title: entry.title.trim(), severity: SEVERITIES.includes(severity) ? severity : 'medium', body: entry.body.trim() });
			}
		}

		return findings.slice(0, MAX_FINDINGS);
	} catch {
		return [];
	}
}

/**
 * The report of an audit: the agent output without the findings line.
 */
export function auditReport(output: string): string {
	const marker = output.lastIndexOf(AUDIT_FINDINGS_MARKER);

	return (marker < 0 ? output : output.slice(0, marker)).trim();
}

/**
 * What an audit still lacks before the engine accepts it as done.
 */
export function auditProblems(output: string): string[] {
	const problems: string[] = [];

	if (auditReport(output).length < MIN_REPORT_LENGTH) {
		problems.push('The audit has no report: write it as your final message, before the AUDIT_FINDINGS line.');
	}

	const marker = output.lastIndexOf(AUDIT_FINDINGS_MARKER);
	const rest = marker < 0 ? '' : output.slice(marker + AUDIT_FINDINGS_MARKER.length);

	if (marker < 0) {
		problems.push(`The ${AUDIT_FINDINGS_MARKER} line is missing: add it with a JSON array, [] when there is nothing to open.`);
	} else if (!/^\s*\[[\s\S]*\]/.test(rest) || !isJsonArray(rest.slice(rest.indexOf('['), rest.lastIndexOf(']') + 1))) {
		problems.push(`The ${AUDIT_FINDINGS_MARKER} line does not hold a valid JSON array.`);
	}

	return problems;
}

function isJsonArray(text: string): boolean {
	try {
		return Array.isArray(JSON.parse(text));
	} catch {
		return false;
	}
}

export function auditComment(report: string, opened: readonly string[], limit: number): string {
	const findings = opened.length ? `\n\nFindings opened:\n${opened.join('\n')}` : '\n\nNo findings were opened.';
	const body = report.length > limit ? `${report.slice(0, limit)}\n\n[report truncated]` : report;

	return `Audit completed without code changes.\n\n${body}${findings}`;
}
