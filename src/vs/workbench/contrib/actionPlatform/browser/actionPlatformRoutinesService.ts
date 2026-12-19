/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { findHubItem, hubItemsFromApi, IHubApiItem, IHubItem, IRoutine, IRoutineRun, MAX_ROUTINE_RUNS, nextCronRun, nextRoutineId, normalizeRoutine, validateRoutine } from '../common/actionPlatformRoutines.js';
import { readJsonWithBackup, writeJsonSafely } from '../common/actionPlatformSafeJson.js';
import { parseSkillFrontmatter } from '../common/actionPlatformSkills.js';
import { IActionPlatformService } from './actionPlatformService.js';

interface IHubInstallPlan {
	readonly slug: string;
	readonly version: string;
	readonly sha256: string;
}

interface IHubDownload {
	readonly content: string;
	readonly sha256: string;
}

export const IActionPlatformRoutines = createDecorator<IActionPlatformRoutines>('actionPlatformRoutines');

export interface ISavedSkill {
	readonly name: string;
	readonly description: string;
	readonly body: string;
	readonly updatedAt: number;
}

export interface IInstalledSkill {
	readonly name: string;
	readonly description: string;
	readonly body: string;
}

export type INewRoutine = Omit<IRoutine, 'id' | 'createdAt' | 'updatedAt' | 'archived' | 'runs' | 'nextRunAt'>;

/**
 * Local routine and skill library storage: one JSON file per item under the user data folder, shared by every window.
 */
export interface IActionPlatformRoutines {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly ready: Promise<void>;
	list(includeArchived?: boolean): IRoutine[];
	get(id: string): IRoutine | undefined;
	create(input: INewRoutine): Promise<IRoutine>;
	update(id: string, change: (routine: IRoutine) => IRoutine): Promise<IRoutine>;
	recordRun(id: string, run: IRoutineRun): Promise<void>;
	archive(id: string): Promise<void>;
	duplicate(id: string): Promise<IRoutine>;
	remove(id: string): Promise<void>;
	library(): readonly ISavedSkill[];
	saveSkill(skill: Omit<ISavedSkill, 'updatedAt'>): Promise<void>;
	deleteSkill(name: string): Promise<void>;
	installedSkills(): Promise<IInstalledSkill[]>;
	searchHub(query: string): Promise<IHubItem[]>;
	installFromHub(slug: string): Promise<void>;
}

function isRoutine(value: unknown): value is IRoutine {
	const record = value as Partial<IRoutine> | undefined;

	return !!record && typeof record === 'object' && typeof record.id === 'string' && typeof record.name === 'string' && typeof record.updatedAt === 'number';
}

function isSavedSkill(value: unknown): value is ISavedSkill {
	const record = value as Partial<ISavedSkill> | undefined;

	return !!record && typeof record === 'object' && typeof record.name === 'string' && typeof record.body === 'string';
}

export class ActionPlatformRoutinesService extends Disposable implements IActionPlatformRoutines {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly folder: URI;
	private readonly skillsFolder: URI;
	private readonly byId = new Map<string, IRoutine>();
	private readonly skills = new Map<string, ISavedSkill>();
	private readonly writes = new Map<string, Promise<unknown>>();
	private readonly reload = this._register(new RunOnceScheduler(() => this.load(), 300));
	readonly ready: Promise<void>;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@IPathService private readonly pathService: IPathService,
		@ILogService private readonly logService: ILogService,
		@IActionPlatformService private readonly platform: IActionPlatformService,
	) {
		super();

		const root = joinPath(dirname(environmentService.userRoamingDataHome), 'actionPlatform');

		this.folder = joinPath(root, 'routines');
		this.skillsFolder = joinPath(root, 'skills');
		this.ready = this.init();
	}

	private async init(): Promise<void> {
		for (const folder of [this.folder, this.skillsFolder]) {
			await this.fileService.createFolder(folder).catch(() => undefined);

			const watcher = this._register(this.fileService.createWatcher(folder, { recursive: false, excludes: [] }));

			this._register(watcher.onDidChange(e => {
				if (e.affects(folder)) {
					this.reload.schedule();
				}
			}));
		}

		await this.load();
	}

	private async readFolder<T>(folder: URI, pattern: RegExp, accept: (value: unknown) => value is T): Promise<T[]> {
		const found: T[] = [];

		try {
			const stat = await this.fileService.resolve(folder);

			for (const child of stat.children ?? []) {
				if (!pattern.test(child.name)) {
					continue;
				}

				try {
					const parsed: unknown = await readJsonWithBackup(async resource => (await this.fileService.readFile(resource)).value.toString(), child.resource);

					if (accept(parsed)) {
						found.push(parsed);
					}
				} catch (err) {
					this.logService.warn(`[actionPlatform] could not read ${child.name}: ${err}`);
				}
			}
		} catch (err) {
			this.logService.warn(`[actionPlatform] could not read ${folder.path}: ${err}`);
		}

		return found;
	}

	private async load(): Promise<void> {
		let changed = false;

		for (const parsed of await this.readFolder(this.folder, /^R-\d+\.json$/, isRoutine)) {
			const routine = normalizeRoutine(parsed);
			const current = this.byId.get(routine.id);

			if (!current || routine.updatedAt > current.updatedAt) {
				this.byId.set(routine.id, routine);
				changed = true;
			}
		}

		for (const skill of await this.readFolder(this.skillsFolder, /^[a-z0-9][a-z0-9:_-]*\.json$/i, isSavedSkill)) {
			const current = this.skills.get(skill.name);

			if (!current || skill.updatedAt > current.updatedAt) {
				this.skills.set(skill.name, skill);
				changed = true;
			}
		}

		if (changed) {
			this._onDidChange.fire();
		}
	}

	list(includeArchived = false): IRoutine[] {
		return [...this.byId.values()].filter(routine => includeArchived || !routine.archived).sort((a, b) => b.updatedAt - a.updatedAt);
	}

	get(id: string): IRoutine | undefined {
		return this.byId.get(id);
	}

	async create(input: INewRoutine): Promise<IRoutine> {
		await this.ready;

		if (validateRoutine(input)) {
			throw new Error(localize('actionPlatform.routines.invalid', "Fill in the name, prompt, a valid schedule and at least one app."));
		}

		const now = Date.now();
		const routine = normalizeRoutine({
			...input,
			planMode: input.planMode ?? 'auto',
			id: nextRoutineId([...this.byId.keys()]),
			runs: [],
			createdAt: now,
			updatedAt: now,
			nextRunAt: input.active ? nextCronRun(input.cron, now) : undefined,
		});

		await this.write(routine);

		return routine;
	}

	update(id: string, change: (routine: IRoutine) => IRoutine): Promise<IRoutine> {
		const previous = this.writes.get(id) ?? Promise.resolve();
		const next = previous.catch(() => undefined).then(async () => {
			const current = this.byId.get(id);

			if (!current) {
				throw new Error(localize('actionPlatform.routines.notFound', "Routine {0} was not found.", id));
			}

			const changed = normalizeRoutine({ ...change(current), id, updatedAt: Math.max(Date.now(), current.updatedAt + 1) });
			const scheduleChanged = changed.cron !== current.cron || changed.active !== current.active;
			const routine: IRoutine = scheduleChanged ? { ...changed, nextRunAt: changed.active ? nextCronRun(changed.cron, Date.now()) : undefined } : changed;

			await this.write(routine);

			return routine;
		});

		this.writes.set(id, next);

		return next;
	}

	async recordRun(id: string, run: IRoutineRun): Promise<void> {
		await this.update(id, routine => ({ ...routine, runs: [...routine.runs, run].slice(-MAX_ROUTINE_RUNS), nextRunAt: nextCronRun(routine.cron, Math.max(run.at, Date.now())) }));
	}

	async archive(id: string): Promise<void> {
		await this.update(id, routine => ({ ...routine, archived: true, active: false }));
	}

	async duplicate(id: string): Promise<IRoutine> {
		const source = this.byId.get(id);

		if (!source) {
			throw new Error(localize('actionPlatform.routines.notFound', "Routine {0} was not found.", id));
		}

		return this.create({ ...source, name: localize('actionPlatform.routines.copyName', "{0} (copy)", source.name), active: false });
	}

	async remove(id: string): Promise<void> {
		await this.ready;
		await (this.writes.get(id) ?? Promise.resolve()).catch(() => undefined);
		this.byId.delete(id);
		await this.fileService.del(joinPath(this.folder, `${id}.json`)).catch(() => undefined);
		await this.fileService.del(joinPath(this.folder, `${id}.json.bak`)).catch(() => undefined);
		this._onDidChange.fire();
	}

	private async write(routine: IRoutine): Promise<void> {
		this.byId.set(routine.id, routine);
		await writeJsonSafely(this.fileService, joinPath(this.folder, `${routine.id}.json`), routine);
		this._onDidChange.fire();
	}

	library(): readonly ISavedSkill[] {
		return [...this.skills.values()].sort((a, b) => a.name.localeCompare(b.name));
	}

	async saveSkill(skill: Omit<ISavedSkill, 'updatedAt'>): Promise<void> {
		await this.ready;

		if (!/^[a-z0-9][a-z0-9:_-]*$/i.test(skill.name) || !skill.body.trim()) {
			throw new Error(localize('actionPlatform.routines.skillInvalid', "A skill needs a name without spaces and instructions."));
		}

		const saved: ISavedSkill = { ...skill, updatedAt: Math.max(Date.now(), (this.skills.get(skill.name)?.updatedAt ?? 0) + 1) };

		this.skills.set(saved.name, saved);
		await writeJsonSafely(this.fileService, joinPath(this.skillsFolder, `${saved.name}.json`), saved);
		this._onDidChange.fire();
	}

	async deleteSkill(name: string): Promise<void> {
		await this.ready;
		this.skills.delete(name);
		await this.fileService.del(joinPath(this.skillsFolder, `${name}.json`)).catch(() => undefined);
		await this.fileService.del(joinPath(this.skillsFolder, `${name}.json.bak`)).catch(() => undefined);
		this._onDidChange.fire();
	}

	async installedSkills(): Promise<IInstalledSkill[]> {
		const home = await this.pathService.userHome();
		const root = joinPath(home, '.claude', 'skills');
		const skills: IInstalledSkill[] = [];

		try {
			for (const child of (await this.fileService.resolve(root)).children ?? []) {
				if (!child.isDirectory || child.name.startsWith('.')) {
					continue;
				}

				const text = (await this.fileService.readFile(joinPath(child.resource, 'SKILL.md')).catch(() => undefined))?.value.toString();
				const meta = text ? parseSkillFrontmatter(text) : undefined;

				if (text && meta) {
					skills.push({ name: meta.name, description: meta.description, body: text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim() });
				}
			}
		} catch {
			return [];
		}

		return skills.sort((a, b) => a.name.localeCompare(b.name));
	}

	async searchHub(query: string): Promise<IHubItem[]> {
		const params = new URLSearchParams({ kind: 'skill' });

		if (query.trim()) {
			params.set('q', query.trim());
		}

		const body = await this.platform.request<{ readonly items?: readonly IHubApiItem[] }>(`/api/v1/hub/items?${params}`, {}, CancellationToken.None);

		return hubItemsFromApi(body);
	}

	async installFromHub(slug: string): Promise<void> {
		const params = new URLSearchParams({ kind: 'skill', q: slug });
		const list = await this.platform.request<{ readonly items?: readonly IHubApiItem[] }>(`/api/v1/hub/items?${params}`, {}, CancellationToken.None);
		const item = findHubItem(list.items ?? [], slug);

		if (!item?.id) {
			throw new Error(localize('actionPlatform.routines.hubNotFound', "Skill {0} was not found in the hub.", slug));
		}

		const id = encodeURIComponent(item.id);
		const plan = await this.platform.request<IHubInstallPlan>(`/api/v1/hub/items/${id}/install:preview`, { method: 'POST', body: { target: 'claude', version: null } }, CancellationToken.None);
		const download = await this.platform.request<IHubDownload>(`/api/v1/hub/items/${id}/versions/${encodeURIComponent(plan.version)}/download`, {}, CancellationToken.None);

		await this.platform.installHubSkill({ slug: plan.slug, content: download.content, sha256: download.sha256, plannedSha256: plan.sha256 });
		await this.platform.request(`/api/v1/hub/items/${id}/install`, { method: 'POST', body: { target: 'claude', version: plan.version } }, CancellationToken.None).catch(err => this.logService.warn('[action-platform hub] install record failed', err));
	}
}

registerSingleton(IActionPlatformRoutines, ActionPlatformRoutinesService, InstantiationType.Delayed);
