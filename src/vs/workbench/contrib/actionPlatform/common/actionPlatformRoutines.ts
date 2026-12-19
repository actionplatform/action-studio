/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AutonomyLevel, normalizeAutonomy } from './actionPlatformAutonomy.js';
import { isStepEffect, StepEffect } from './actionPlatformStepTools.js';
import { ITask, PipelinePreset } from './actionPlatformTasks.js';

export const ROUTINE_CREATED_BY = 'routine';
export const MAX_ROUTINE_RUNS = 20;
export const DEFAULT_MAX_TASKS = 3;

export type RoutineSkill =
	| { readonly kind: 'named'; readonly name: string }
	| { readonly kind: 'inline'; readonly name: string; readonly description: string; readonly body: string };

export interface IRoutinePowers {
	readonly issues: boolean;
	readonly fix: boolean;
	readonly pullRequest: boolean;
	readonly ship: boolean;
	readonly email?: boolean;
}

/**
 * A step a routine adds to every plan, after the steps the agent chose.
 */
export interface IRoutineFixedStep {
	readonly title: string;
	readonly instruction: string;
	readonly tool: string;
	readonly effect?: StepEffect;
}

/**
 * How a routine run is planned: `fixed` keeps the pipeline its permissions allow, `auto` lets the agent build the steps.
 */
export type RoutinePlanMode = 'fixed' | 'auto';

export interface IRoutineRun {
	readonly at: number;
	readonly outcome: 'queued' | 'skipped' | 'failed';
	readonly taskIds: readonly string[];
	readonly detail: string;
}

export interface IRoutine {
	readonly id: string;
	readonly name: string;
	readonly prompt: string;
	readonly cron: string;
	readonly appKeys: readonly string[];
	readonly provider?: string;
	readonly model?: string;
	readonly skills: readonly RoutineSkill[];
	readonly autonomy: AutonomyLevel;
	readonly powers: IRoutinePowers;
	readonly maxTasks: number;
	readonly skipIfActive: boolean;
	readonly active: boolean;
	readonly nextRunAt?: number;
	readonly runs: readonly IRoutineRun[];
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly archived: boolean;
	readonly planMode?: RoutinePlanMode;
	readonly fixedSteps?: readonly IRoutineFixedStep[];
	readonly emailRecipients?: readonly string[];
}

export interface ISchedulePreset {
	readonly id: string;
	readonly cron: string;
}

export const SCHEDULE_PRESETS: readonly ISchedulePreset[] = [
	{ id: 'hourly', cron: '0 * * * *' },
	{ id: 'daily', cron: '0 2 * * *' },
	{ id: 'weekdays', cron: '0 9 * * 1-5' },
	{ id: 'weekly', cron: '0 8 * * 1' },
];

export const DEFAULT_POWERS: IRoutinePowers = { issues: true, fix: true, pullRequest: true, ship: false, email: false };

export function nextRoutineId(existing: readonly string[]): string {
	const max = existing.reduce((current, id) => {
		const value = /^R-(?<n>\d+)$/.exec(id)?.groups?.n;

		return value ? Math.max(current, Number(value)) : current;
	}, 0);

	return `R-${max + 1}`;
}

const FIELD_RANGES: readonly (readonly [number, number])[] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];

function parseField(field: string, [min, max]: readonly [number, number]): ReadonlySet<number> | undefined {
	const values = new Set<number>();

	for (const part of field.split(',')) {
		const match = /^(?<base>\*|\d+(?:-\d+)?)(?:\/(?<step>\d+))?$/.exec(part);

		if (!match?.groups) {
			return undefined;
		}

		const step = match.groups.step ? Number(match.groups.step) : 1;
		const base = match.groups.base;
		let from = min;
		let to = max;

		if (base !== '*') {
			const [low, high] = base.split('-').map(Number);

			from = low;
			to = high ?? (match.groups.step ? max : low);
		}

		if (step < 1 || from < min || to > max || from > to) {
			return undefined;
		}

		for (let value = from; value <= to; value += step) {
			values.add(value);
		}
	}

	return values;
}

export interface ICronSchedule {
	readonly sets: readonly ReadonlySet<number>[];
	readonly dayOfMonthAny: boolean;
	readonly dayOfWeekAny: boolean;
}

/**
 * Parses a five-field cron expression (minute, hour, day of month, month, day of week) with lists, ranges and steps.
 */
export function parseCron(expression: string): ICronSchedule | undefined {
	const fields = expression.trim().split(/\s+/);

	if (fields.length !== 5) {
		return undefined;
	}

	const sets: ReadonlySet<number>[] = [];

	for (let index = 0; index < 5; index++) {
		const set = parseField(fields[index], FIELD_RANGES[index]);

		if (!set?.size) {
			return undefined;
		}

		sets.push(set);
	}

	return { sets, dayOfMonthAny: fields[2] === '*', dayOfWeekAny: fields[4] === '*' };
}

function dayMatches(schedule: ICronSchedule, date: Date): boolean {
	const monthDay = schedule.sets[2].has(date.getDate());
	const weekDay = schedule.sets[4].has(date.getDay());

	if (schedule.dayOfMonthAny || schedule.dayOfWeekAny) {
		return monthDay && weekDay;
	}

	return monthDay || weekDay;
}

/**
 * The first minute after `from` that the expression matches, or undefined when it is invalid or never fires within a year.
 */
export function nextCronRun(expression: string, from: number): number | undefined {
	const schedule = parseCron(expression);

	if (!schedule) {
		return undefined;
	}

	const date = new Date(from);

	date.setSeconds(0, 0);
	date.setMinutes(date.getMinutes() + 1);

	const limit = from + 366 * 86_400_000;

	while (date.getTime() <= limit) {
		if (!schedule.sets[3].has(date.getMonth() + 1) || !dayMatches(schedule, date)) {
			date.setDate(date.getDate() + 1);
			date.setHours(0, 0, 0, 0);
			continue;
		}

		if (!schedule.sets[1].has(date.getHours())) {
			date.setHours(date.getHours() + 1, 0, 0, 0);
			continue;
		}

		if (!schedule.sets[0].has(date.getMinutes())) {
			date.setMinutes(date.getMinutes() + 1, 0, 0);
			continue;
		}

		return date.getTime();
	}

	return undefined;
}

export function isRoutineDue(routine: Pick<IRoutine, 'active' | 'archived' | 'nextRunAt'>, now: number): boolean {
	return routine.active && !routine.archived && routine.nextRunAt !== undefined && routine.nextRunAt <= now;
}

export function routineTasks(tasks: readonly ITask[], routineId: string): ITask[] {
	return tasks.filter(task => task.createdBy === `${ROUTINE_CREATED_BY}:${routineId}`).sort((a, b) => b.createdAt - a.createdAt);
}

export function routineHasActiveTask(tasks: readonly ITask[], routineId: string): boolean {
	return routineTasks(tasks, routineId).some(task => !task.archived && task.apps.some(lane => lane.status === 'running' || lane.status === 'queued' || lane.status === 'waiting'));
}

/**
 * The pipeline a routine needs: the furthest thing its permissions allow.
 */
export function routinePipelinePreset(powers: IRoutinePowers, autonomy: AutonomyLevel): PipelinePreset {
	if (powers.ship && autonomy === 'full') {
		return 'full';
	}

	if (powers.pullRequest) {
		return 'pullRequest';
	}

	return powers.fix ? 'agentOnly' : 'audit';
}

export function routineTaskTitle(routine: Pick<IRoutine, 'name'>, now: number, project: string): string {
	return `${routine.name} ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')}: ${project}`;
}

export function skillMarkdown(skill: Extract<RoutineSkill, { kind: 'inline' }>): string {
	return `---\nname: ${skill.name}\ndescription: ${skill.description.replace(/\s+/g, ' ').trim()}\n---\n\n${skill.body.trim()}\n`;
}

/**
 * The task description of one run: the routine prompt, its skills and what the agent may do.
 */
export function buildRoutineDescription(routine: Pick<IRoutine, 'prompt' | 'skills' | 'powers' | 'autonomy'>): string {
	const sections: string[] = [routine.prompt.trim()];
	const named = routine.skills.filter((skill): skill is Extract<RoutineSkill, { kind: 'named' }> => skill.kind === 'named');
	const inline = routine.skills.filter((skill): skill is Extract<RoutineSkill, { kind: 'inline' }> => skill.kind === 'inline');

	if (named.length) {
		sections.push(`## Skills to use\n\nBefore acting, invoke these skills with the Skill tool and follow them, in this order: ${named.map(skill => `\`${skill.name}\``).join(', ')}. When one does not exist in this environment, continue with the instructions in this task.`);
	}

	for (const skill of inline) {
		sections.push(`## Skill: ${skill.name}\n\n${skill.description.trim() ? `Use it when: ${skill.description.trim()}\n\n` : ''}${skill.body.trim()}`);
	}

	const allowed = [
		routine.powers.issues ? 'create issues (one per real finding, never duplicates)' : '',
		routine.powers.fix ? 'implement fixes in your worktree' : '',
		routine.powers.pullRequest ? 'open pull requests' : '',
		routine.powers.ship && routine.autonomy === 'full' ? 'merge and release' : '',
	].filter(Boolean);

	sections.push(`## Autonomy\n\nThis is a scheduled routine: nobody is watching. Decide on your own, never ask a question and finish with a short report of what you did and why. You may: ${allowed.length ? allowed.join('; ') : 'only read and report'}. Do nothing else; when there is nothing worth doing, say so and stop.`);

	return sections.join('\n\n');
}

export type RoutineProblem = 'name' | 'prompt' | 'cron' | 'apps' | 'skill';

/**
 * Every field of a routine that is not valid yet.
 */
export function routineProblems(routine: Pick<IRoutine, 'name' | 'prompt' | 'cron' | 'appKeys' | 'skills'>): RoutineProblem[] {
	const problems: RoutineProblem[] = [];

	if (!routine.name.trim()) {
		problems.push('name');
	}

	if (!routine.prompt.trim() && !routine.skills.length) {
		problems.push('prompt');
	}

	if (!parseCron(routine.cron)) {
		problems.push('cron');
	}

	if (!routine.appKeys.length) {
		problems.push('apps');
	}

	if (routine.skills.some(skill => !/^[a-z0-9][a-z0-9:_-]*$/i.test(skill.name) || (skill.kind === 'inline' && !skill.body.trim()))) {
		problems.push('skill');
	}

	return problems;
}

export function validateRoutine(routine: Pick<IRoutine, 'name' | 'prompt' | 'cron' | 'appKeys' | 'skills'>): RoutineProblem | undefined {
	return routineProblems(routine)[0];
}

export function normalizeRoutine(value: Partial<IRoutine> & Pick<IRoutine, 'id' | 'name'>): IRoutine {
	const powers = value.powers;

	return {
		id: value.id,
		name: value.name,
		prompt: value.prompt ?? '',
		cron: value.cron ?? SCHEDULE_PRESETS[1].cron,
		appKeys: value.appKeys ?? [],
		provider: value.provider,
		model: value.model,
		skills: value.skills ?? [],
		autonomy: normalizeAutonomy(value.autonomy === undefined ? 'safe' : value.autonomy),
		powers: { ...DEFAULT_POWERS, ...powers },
		maxTasks: Math.max(1, Math.floor(value.maxTasks ?? DEFAULT_MAX_TASKS)),
		skipIfActive: value.skipIfActive !== false,
		active: value.active === true,
		nextRunAt: value.nextRunAt,
		runs: (value.runs ?? []).slice(-MAX_ROUTINE_RUNS),
		createdAt: value.createdAt ?? Date.now(),
		updatedAt: value.updatedAt ?? Date.now(),
		archived: value.archived === true,
		planMode: value.planMode === 'auto' ? 'auto' : 'fixed',
		fixedSteps: normalizeFixedSteps(value.fixedSteps),
		emailRecipients: normalizeEmailRecipients(value.emailRecipients),
	};
}

const EMAIL_ADDRESS = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/**
 * The valid, distinct email addresses of a list, trimmed and lower-cased.
 */
export function normalizeEmailRecipients(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}

	const addresses = value.filter((entry): entry is string => typeof entry === 'string').map(entry => entry.trim().toLowerCase()).filter(entry => EMAIL_ADDRESS.test(entry));

	return [...new Set(addresses)];
}

/**
 * The fixed steps of a list that have a title, an instruction and a tool, trimmed.
 */
export function normalizeFixedSteps(value: unknown): IRoutineFixedStep[] {
	if (!Array.isArray(value)) {
		return [];
	}

	const steps: IRoutineFixedStep[] = [];

	for (const entry of value as readonly Partial<Record<keyof IRoutineFixedStep, unknown>>[]) {
		const title = typeof entry?.title === 'string' ? entry.title.trim() : '';
		const instruction = typeof entry?.instruction === 'string' ? entry.instruction.trim() : '';
		const tool = typeof entry?.tool === 'string' ? entry.tool.trim() : '';

		if (title && instruction && tool) {
			steps.push(isStepEffect(entry?.effect) ? { title, instruction, tool, effect: entry.effect } : { title, instruction, tool });
		}
	}

	return steps;
}

export interface IHubItem {
	readonly id?: string;
	readonly slug: string;
	readonly description: string;
	readonly version: string;
}

/**
 * Items printed by `action-platform hub search`: a table (box characters or plain columns) whose first column is the slug.
 */
export function cliErrorMessage(output: string): string {
	const lines = output.split('\n').map(line => line.replace(/[\u2500-\u257f|]/g, ' ').trim()).filter(line => /[\p{L}\p{N}]/u.test(line));
	const error = lines.findIndex(line => /^error\b/i.test(line));

	return (error >= 0 ? lines.slice(error) : lines.slice(-2)).join(' ');
}

export interface IHubApiItem {
	readonly id?: string;
	readonly slug?: string;
	readonly kind?: string;
	readonly description?: string;
	readonly latest?: string | null;
	readonly project_id?: string | null;
	readonly app_id?: string | null;
}

/** Skills of a `GET hub/items` answer, as hub search rows. */
export function hubItemsFromApi(body: { readonly items?: readonly IHubApiItem[] } | undefined): IHubItem[] {
	return (body?.items ?? [])
		.filter(item => typeof item.slug === 'string' && item.slug && (!item.kind || item.kind === 'skill'))
		.map(item => ({ id: item.id, slug: item.slug as string, description: item.description ?? '', version: item.latest ?? '' }));
}

/** The hub item a slug names, preferring one that is not scoped to a project or app. */
export function findHubItem(items: readonly IHubApiItem[], slug: string): IHubApiItem | undefined {
	const same = items.filter(item => item.slug === slug && (!item.kind || item.kind === 'skill'));

	return same.find(item => !item.project_id && !item.app_id) ?? same[0];
}

export function parseHubSearch(output: string): IHubItem[] {
	const items: IHubItem[] = [];

	for (const raw of output.split('\n')) {
		const line = raw.replace(/[\u2502\u2503|]/g, '  ').trim();

		if (!line || /^[\u2500-\u257f\-+\s]+$/.test(line) || /^(slug|name|item|id)\b/i.test(line)) {
			continue;
		}

		const columns = line.split(/\s{2,}/).map(column => column.trim()).filter(Boolean);
		const slug = columns[0];

		if (!slug || !/^[a-z0-9][a-z0-9:._/-]*$/i.test(slug)) {
			continue;
		}

		const version = columns.find(column => /^v?\d+\.\d+(\.\d+)?/.test(column)) ?? '';
		const description = columns.slice(1).filter(column => column !== version && !/^(skill|plugin|asset|\d+(\.\d+)?)$/i.test(column)).sort((a, b) => b.length - a.length)[0] ?? '';

		items.push({ slug, description, version: version.replace(/^v/, '') });
	}

	return items;
}

export type RoutineStatus = 'running' | 'needs' | 'active' | 'paused';

export const ROUTINE_FILTERS = ['all', 'running', 'needs', 'paused'] as const;

export type RoutineFilter = typeof ROUTINE_FILTERS[number];

/**
 * What a routine is doing now, from its latest task: Needs You when a lane waits for a human or stopped on a problem.
 */
export function routineStatus(routine: Pick<IRoutine, 'id' | 'active'>, tasks: readonly ITask[]): RoutineStatus {
	if (!routine.active) {
		return 'paused';
	}

	const own = routineTasks(tasks, routine.id).filter(task => !task.archived);
	const lanes = own.flatMap(task => task.apps);

	if (lanes.some(lane => lane.status === 'running' || lane.status === 'queued')) {
		return 'running';
	}

	const latest = own[0]?.apps ?? [];

	return latest.some(lane => lane.status === 'waiting' || lane.status === 'blocked' || lane.status === 'failed') ? 'needs' : 'active';
}

export function routineMatchesFilter(status: RoutineStatus, filter: RoutineFilter): boolean {
	return filter === 'all' || status === filter;
}

export function cronPresetId(cron: string): string | undefined {
	return SCHEDULE_PRESETS.find(preset => preset.cron === cron.trim())?.id;
}

export type ScheduleFrequency = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'custom';

export const SCHEDULE_FREQUENCIES: readonly ScheduleFrequency[] = ['hourly', 'daily', 'weekdays', 'weekly', 'custom'];

export interface IScheduleSpec {
	readonly frequency: ScheduleFrequency;
	readonly hour: number;
	readonly minute: number;
	readonly weekday: number;
	readonly cron: string;
}

const SIMPLE_NUMBER = /^\d+$/;

/**
 * The visual schedule a cron expression stands for: hourly, daily, weekdays or weekly at a time, otherwise custom.
 */
export function specFromCron(cron: string): IScheduleSpec {
	const expression = cron.trim();
	const fields = expression.split(/\s+/);
	const fallback: IScheduleSpec = { frequency: 'custom', hour: 2, minute: 0, weekday: 1, cron: expression };

	if (fields.length !== 5 || !parseCron(expression) || !SIMPLE_NUMBER.test(fields[0]) || fields[2] !== '*' || fields[3] !== '*') {
		return fallback;
	}

	const minute = Number(fields[0]);

	if (fields[1] === '*' && fields[4] === '*') {
		return { ...fallback, frequency: 'hourly', minute };
	}

	if (!SIMPLE_NUMBER.test(fields[1])) {
		return fallback;
	}

	const hour = Number(fields[1]);

	if (fields[4] === '*') {
		return { ...fallback, frequency: 'daily', hour, minute };
	}

	if (fields[4] === '1-5') {
		return { ...fallback, frequency: 'weekdays', hour, minute };
	}

	return SIMPLE_NUMBER.test(fields[4]) ? { ...fallback, frequency: 'weekly', hour, minute, weekday: Number(fields[4]) % 7 } : fallback;
}

/**
 * The cron expression of a visual schedule; a custom schedule keeps its own expression.
 */
export function cronFromSpec(spec: IScheduleSpec): string {
	switch (spec.frequency) {
		case 'hourly': return `${spec.minute} * * * *`;
		case 'daily': return `${spec.minute} ${spec.hour} * * *`;
		case 'weekdays': return `${spec.minute} ${spec.hour} * * 1-5`;
		case 'weekly': return `${spec.minute} ${spec.hour} * * ${spec.weekday}`;
		default: return spec.cron.trim();
	}
}

/**
 * Merging the two permissions that depend on the autonomy level: shipping needs Full.
 */
export function effectivePowers(powers: IRoutinePowers, autonomy: AutonomyLevel): IRoutinePowers {
	return { ...powers, ship: powers.ship && autonomy === 'full' };
}

export function routineSearchMatches(routine: Pick<IRoutine, 'name'>, query: string): boolean {
	const wanted = query.trim().toLowerCase();

	return !wanted || routine.name.toLowerCase().includes(wanted);
}

export interface IAppChoice {
	readonly key: string;
	readonly project: string;
	readonly app: string;
}

/**
 * Apps matching a search on the app or project name, grouped by project, projects and apps in alphabetical order.
 */
export function groupAppChoices(choices: readonly IAppChoice[], query: string, limit = 200): { readonly project: string; readonly apps: readonly IAppChoice[] }[] {
	const wanted = query.trim().toLowerCase();
	const groups = new Map<string, IAppChoice[]>();
	let count = 0;

	for (const choice of [...choices].sort((a, b) => a.project.localeCompare(b.project) || a.app.localeCompare(b.app))) {
		if (wanted && !`${choice.project} ${choice.app}`.toLowerCase().includes(wanted)) {
			continue;
		}

		if (count++ >= limit) {
			break;
		}

		groups.set(choice.project, [...groups.get(choice.project) ?? [], choice]);
	}

	return [...groups].map(([project, apps]) => ({ project, apps }));
}
