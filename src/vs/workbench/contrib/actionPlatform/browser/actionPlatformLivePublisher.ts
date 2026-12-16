/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IntervalTimer, RunOnceScheduler } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { OperatingSystem, OS } from '../../../../base/common/platform.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { ActionPlatformSettings } from '../common/actionPlatform.js';
import {
	agentLogLine, backoffMs, heartbeatDraft, ILiveApp, ILiveBatch, ILiveDraft, ILiveEvent, ILiveLine, ILiveMachine, ILiveRoutineSnapshot, ILiveTaskSnapshot, IRedactContext, LiveLogBudget, LivePushResult,
	LIVE_BATCH_MAX_EVENTS, LiveProjectPauses, interpretPush, logDraft, pausesAfter, redactLine, routineEvents, splitBatches, taskEvents, toEvent, trimOutbox,
} from '../common/actionPlatformLive.js';
import { readJsonWithBackup, writeJsonSafely } from '../common/actionPlatformSafeJson.js';
import { ITask, TaskState } from '../common/actionPlatformTasks.js';
import { scheduleLabel } from './actionPlatformRoutineParts.js';
import { IActionPlatformRoutines } from './actionPlatformRoutinesService.js';
import { IAgentLaneEvent, IActionPlatformTaskEngine } from './actionPlatformTaskEngineService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';

export const IActionPlatformLivePublisher = createDecorator<IActionPlatformLivePublisher>('actionPlatformLivePublisher');

export type LiveStatus = 'off' | 'on' | 'offline' | 'needsWrite';

export interface IActionPlatformLivePublisher {
	readonly _serviceBrand: undefined;
	readonly onDidChangeStatus: Event<void>;
	readonly status: LiveStatus;
	readonly queued: number;
	readonly lastError: string | undefined;
	readonly machineId: string | undefined;
	readonly enabled: boolean;
	setEnabled(value: boolean): Promise<void>;
}

export interface ILiveTransport {
	push(cwd: string, batch: ILiveBatch): Promise<LivePushResult>;
}

const ACKNOWLEDGED_KEY = 'actionPlatform.live.acknowledged';
const FLUSH_MS = 1000;
const LOG_FLUSH_MS = 500;
const PERSIST_MS = 2000;
const HEARTBEAT_MS = 30_000;
const PUSH_TIMEOUT_MS = 60_000;
const RECENT_TASK_MS = 24 * 60 * 60_000;

interface IMachineFile {
	readonly id: string;
	readonly seq: number;
	readonly events: readonly ILiveEvent[];
}

function isMachineFile(value: unknown): value is IMachineFile {
	const record = value as Partial<IMachineFile> | undefined;

	return !!record && typeof record === 'object' && typeof record.id === 'string' && typeof record.seq === 'number' && Array.isArray(record.events);
}

function osName(): string {
	switch (OS) {
		case OperatingSystem.Windows: return 'win32';
		case OperatingSystem.Macintosh: return 'darwin';
		default: return 'linux';
	}
}

function osLabel(): string {
	switch (OS) {
		case OperatingSystem.Windows: return 'Windows';
		case OperatingSystem.Macintosh: return 'macOS';
		default: return 'Linux';
	}
}

class CliLiveTransport implements ILiveTransport {

	private counter = 0;

	constructor(
		private readonly engine: IActionPlatformTaskEngine,
		private readonly fileService: IFileService,
		private readonly folder: URI,
	) { }

	async push(cwd: string, batch: ILiveBatch): Promise<LivePushResult> {
		const file = joinPath(this.folder, `batch-${++this.counter}.json`);

		try {
			await this.fileService.writeFile(file, VSBuffer.fromString(JSON.stringify(batch)));

			const result = await this.engine.runCli(cwd, ['action-platform', 'live', 'push', '--file', file.fsPath, '--json'], PUSH_TIMEOUT_MS);

			return interpretPush(result.code, result.output);
		} catch (err) {
			return { kind: 'failed', message: err instanceof Error ? err.message : String(err) };
		} finally {
			await this.fileService.del(file).catch(() => undefined);
		}
	}
}

class ActionPlatformLivePublisher extends Disposable implements IActionPlatformLivePublisher {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeStatus = this._register(new Emitter<void>());
	readonly onDidChangeStatus = this._onDidChangeStatus.event;

	private readonly folder: URI;
	private readonly machineFile: URI;
	private readonly transport: ILiveTransport;
	private readonly active = this._register(new DisposableStore());
	private readonly flushLater = this._register(new RunOnceScheduler(() => this.flush(), FLUSH_MS));
	private readonly logLater = this._register(new RunOnceScheduler(() => this.flushLogs(), LOG_FLUSH_MS));
	private readonly persistLater = this._register(new RunOnceScheduler(() => this.persist(), PERSIST_MS));
	private readonly taskSnapshots = new Map<string, ILiveTaskSnapshot>();
	private readonly taskApps = new Map<string, ILiveApp>();
	private readonly routineSnapshots = new Map<string, ILiveRoutineSnapshot>();
	private readonly pendingLogs = new Map<string, ILiveLine[]>();
	private readonly remotes = new Map<string, Promise<string | undefined>>();
	private readonly budget = new LiveLogBudget();
	private readonly pauses = new LiveProjectPauses();

	private queue: ILiveEvent[] = [];
	private seq = 0;
	private id: string | undefined;
	private chain: Promise<void> = Promise.resolve();
	private flushing = false;
	private failures = 0;
	private needsWrite = false;
	private retryAt = 0;
	private batchLimit = LIVE_BATCH_MAX_EVENTS;
	private home: string | undefined;
	private running = false;
	private error: string | undefined;

	constructor(
		@IActionPlatformTasksService private readonly tasks: IActionPlatformTasksService,
		@IActionPlatformTaskEngine private readonly engine: IActionPlatformTaskEngine,
		@IActionPlatformRoutines private readonly routines: IActionPlatformRoutines,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IFileService private readonly fileService: IFileService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@IProductService private readonly productService: IProductService,
		@IStorageService private readonly storageService: IStorageService,
		@IDialogService private readonly dialogService: IDialogService,
		@IPathService private readonly pathService: IPathService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.folder = joinPath(dirname(environmentService.userRoamingDataHome), 'actionPlatform', 'live');
		this.machineFile = joinPath(this.folder, 'machine.json');
		this.transport = new CliLiveTransport(engine, fileService, this.folder);
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ActionPlatformSettings.LiveEnabled)) {
				this.apply();
			}
		}));
		this.apply();
	}

	get enabled(): boolean {
		return this.configurationService.getValue<boolean>(ActionPlatformSettings.LiveEnabled) === true;
	}

	get status(): LiveStatus {
		if (!this.running) {
			return 'off';
		}

		if (this.needsWrite) {
			return 'needsWrite';
		}

		return this.failures > 0 ? 'offline' : 'on';
	}

	get queued(): number {
		return this.queue.length;
	}

	get lastError(): string | undefined {
		return this.error;
	}

	get machineId(): string | undefined {
		return this.id;
	}

	async setEnabled(value: boolean): Promise<void> {
		if (value && !await this.acknowledge()) {
			return;
		}

		await this.configurationService.updateValue(ActionPlatformSettings.LiveEnabled, value);
	}

	private async acknowledge(): Promise<boolean> {
		if (this.storageService.getBoolean(ACKNOWLEDGED_KEY, StorageScope.APPLICATION, false)) {
			return true;
		}

		const { confirmed } = await this.dialogService.confirm({
			message: localize('actionPlatform.live.confirmTitle', "Show Your Tasks and Routines on the Web?"),
			detail: localize('actionPlatform.live.confirmDetail', "Action Studio sends the title, stage, result, links and log lines of your tasks, and the name, schedule and skill names of your routines, to your Action Platform server. Log lines are cleaned of secrets and local folders first. Prompts, skill bodies, files and environment variables are never sent. Who sees it on the web is set per project in Live, Visibility."),
			primaryButton: localize('actionPlatform.live.confirmButton', "Turn On"),
		});

		if (confirmed) {
			this.storageService.store(ACKNOWLEDGED_KEY, true, StorageScope.APPLICATION, StorageTarget.USER);
		}

		return confirmed;
	}

	private apply(): void {
		if (this.enabled && !this.running) {
			this.begin().catch(err => this.fail(err));
		} else if (!this.enabled && this.running) {
			this.end();
		}
	}

	private async begin(): Promise<void> {
		if (!await this.acknowledge()) {
			await this.configurationService.updateValue(ActionPlatformSettings.LiveEnabled, false);

			return;
		}

		await Promise.all([this.tasks.ready, this.routines.ready]);
		this.home = (await this.pathService.userHome()).fsPath;
		await this.fileService.createFolder(this.folder).catch(() => undefined);
		await this.load();

		if (!this.enabled || this.running) {
			return;
		}

		this.running = true;
		this.active.add(this.tasks.onDidChangeTasks(ids => this.later(() => this.onTasks(ids))));
		this.active.add(this.engine.onDidAgentEvent(event => this.onAgentEvent(event)));
		this.active.add(this.routines.onDidChange(() => this.later(() => this.onRoutines())));
		this.active.add(this.workspaces.onDidChange(() => this.later(() => this.onTasks(this.tasks.tasks.map(task => task.id)))));
		this.active.add(new IntervalTimer()).cancelAndSet(() => this.later(() => this.heartbeat()), HEARTBEAT_MS);
		this.later(async () => {
			await this.onTasks(this.tasks.tasks.map(task => task.id), true);
			await this.onRoutines();
			this.heartbeat();
		});
		this.changed();
	}

	private end(): void {
		this.running = false;
		this.active.clear();
		this.flushLater.cancel();
		this.logLater.cancel();
		this.taskSnapshots.clear();
		this.taskApps.clear();
		this.routineSnapshots.clear();
		this.pendingLogs.clear();
		this.failures = 0;
		this.needsWrite = false;
		this.error = undefined;
		this.changed();
	}

	private async load(): Promise<void> {
		try {
			const parsed = await readJsonWithBackup(async resource => (await this.fileService.readFile(resource)).value.toString(), this.machineFile);

			if (isMachineFile(parsed)) {
				this.id = parsed.id;
				this.seq = parsed.seq;
				this.queue = [...parsed.events];

				return;
			}
		} catch {
		}

		this.id = generateUuid();
		this.seq = 0;
		this.queue = [];
		await this.persist();
	}

	private async persist(): Promise<void> {
		if (!this.id) {
			return;
		}

		const file: IMachineFile = { id: this.id, seq: this.seq, events: this.queue };

		await writeJsonSafely(this.fileService, this.machineFile, file).catch(err => this.logService.warn('[actionPlatform.live] could not save the outbox', err));
	}

	private later(work: () => Promise<void> | void): void {
		this.chain = this.chain.then(work).catch(err => this.fail(err));
	}

	private fail(err: unknown): void {
		this.error = err instanceof Error ? err.message : String(err);
		this.logService.warn('[actionPlatform.live]', err);
		this.changed();
	}

	private changed(): void {
		this._onDidChangeStatus.fire();
	}

	private redactContext(): IRedactContext {
		return { home: this.home, roots: this.workspaces.apps().map(app => app.folder.fsPath) };
	}

	private appOf(task: ITask, appId?: string): IWorkspaceApp | undefined {
		const wanted = appId ?? task.apps[0]?.appId;

		return this.workspaces.apps().find(candidate => candidate.app.id === wanted && candidate.project.id === task.projectId);
	}

	private remoteOf(app: IWorkspaceApp): Promise<string | undefined> {
		let found = this.remotes.get(app.key);

		if (!found) {
			found = this.resolveRemote(app);
			this.remotes.set(app.key, found);
		}

		return found;
	}

	private async resolveRemote(app: IWorkspaceApp): Promise<string | undefined> {
		const result = await this.engine.runCli(app.folder.fsPath, ['git', 'remote', 'get-url', 'origin'], 15_000).catch(() => undefined);
		const url = result?.code === 0 ? result.output.trim().split(/\r?\n/)[0] : undefined;

		if (url) {
			return url;
		}

		this.remotes.delete(app.key);

		return undefined;
	}

	private async liveApp(app: IWorkspaceApp | undefined): Promise<ILiveApp | undefined> {
		if (!app) {
			return undefined;
		}

		const remote = await this.remoteOf(app);

		return remote ? { name: app.app.name, remote } : undefined;
	}

	private async onTasks(ids: readonly string[], baseline = false): Promise<void> {
		const now = Date.now();
		const context = this.redactContext();

		for (const id of ids) {
			const task = this.tasks.get(id);

			if (!task) {
				continue;
			}

			const app = await this.liveApp(this.appOf(task));
			const previous = this.taskSnapshots.get(id);
			const quiet = baseline && !previous && task.state !== TaskState.Running && task.state !== TaskState.Waiting && task.state !== TaskState.Blocked && now - task.updatedAt > RECENT_TASK_MS;
			const result = taskEvents(previous, task, app, now, context);

			if (result.snapshot) {
				this.taskSnapshots.set(id, result.snapshot);
			}

			if (app) {
				this.taskApps.set(id, app);
			}

			if (!quiet) {
				this.enqueue(result.events);
			}
		}
	}

	private async onRoutines(): Promise<void> {
		const now = Date.now();
		const context = this.redactContext();

		for (const routine of this.routines.list(true)) {
			const found = routine.appKeys.map(key => this.workspaces.find(key)).filter((app): app is IWorkspaceApp => !!app);
			const names = found.map(app => app.app.name);
			const app = await this.liveApp(found[0]);
			const result = routineEvents(this.routineSnapshots.get(routine.id), routine, names, app, scheduleLabel(routine.cron), now, context);

			this.routineSnapshots.set(routine.id, result.snapshot);
			this.enqueue(result.events);
		}
	}

	private heartbeat(): void {
		const running = this.tasks.tasks.filter(task => task.state === TaskState.Running).length;
		const active = this.routines.list().filter(routine => routine.active).length;

		this.enqueue([heartbeatDraft(running, active, Date.now())]);
	}

	private onAgentEvent(event: IAgentLaneEvent): void {
		if (this.configurationService.getValue<boolean>(ActionPlatformSettings.LiveLogs) === false) {
			return;
		}

		const text = agentLogLine(event.event);
		const app = this.taskApps.get(event.taskId);

		if (!text || !app) {
			return;
		}

		const lines = this.pendingLogs.get(event.taskId) ?? [];

		lines.push({ at: new Date().toISOString(), text: redactLine(text, this.redactContext()) });
		this.pendingLogs.set(event.taskId, lines);
		this.logLater.schedule();
	}

	private flushLogs(): void {
		const now = Date.now();
		const drafts: ILiveDraft[] = [];

		for (const [taskId, lines] of this.pendingLogs) {
			const app = this.taskApps.get(taskId);
			const kept = this.budget.take(taskId, lines);

			if (app && kept.length) {
				drafts.push(logDraft(taskId, app, kept, now));
			}
		}

		this.pendingLogs.clear();
		this.enqueue(drafts);
	}

	private enqueue(drafts: readonly ILiveDraft[]): void {
		const now = Date.now();
		const accepted = drafts.filter(draft => !draft.app || !this.pauses.isPaused(draft.app.name, now) || draft.type === 'task.finished' || draft.type === 'routine.upsert');

		if (!accepted.length) {
			return;
		}

		for (const draft of accepted) {
			this.queue.push(toEvent(draft, ++this.seq));
		}

		const trimmed = trimOutbox(this.queue);

		this.queue = trimmed.events;

		for (const taskId of trimmed.droppedLogTasks) {
			const app = this.taskApps.get(taskId);

			if (app) {
				this.queue.push(toEvent(logDraft(taskId, app, [{ at: new Date(now).toISOString(), text: '[logs dropped while offline]' }], now), ++this.seq));
			}
		}

		this.persistLater.schedule();
		this.flushLater.schedule();
		this.changed();
	}

	private cwd(): string {
		return this.workspaces.apps().find(app => this.workspaces.isCloned(app))?.folder.fsPath ?? this.folder.fsPath;
	}

	private machine(): ILiveMachine {
		const configured = this.configurationService.getValue<string>(ActionPlatformSettings.LiveMachineName)?.trim();

		return { id: this.id ?? '', name: configured || localize('actionPlatform.live.machineName', "Action Studio on {0}", osLabel()), os: osName(), studio_version: this.productService.version };
	}

	private async flush(): Promise<void> {
		if (!this.running || this.flushing || !this.queue.length) {
			return;
		}

		const wait = this.retryAt - Date.now();

		if (wait > 0) {
			this.flushLater.schedule(wait);

			return;
		}

		this.flushing = true;

		try {
			const batch = splitBatches(this.queue, this.batchLimit)[0];
			const result = await this.transport.push(this.cwd(), { machine: this.machine(), events: batch });

			this.handle(result, batch);
		} finally {
			this.flushing = false;
		}

		if (this.queue.length && this.running) {
			this.flushLater.schedule(this.failures > 0 ? Math.max(FLUSH_MS, this.retryAt - Date.now()) : 0);
		}
	}

	private handle(result: LivePushResult, batch: readonly ILiveEvent[]): void {
		switch (result.kind) {
			case 'ok': {
				this.failures = 0;
				this.batchLimit = LIVE_BATCH_MAX_EVENTS;
				this.needsWrite = false;
				this.error = undefined;
				this.drop(batch);

				for (const name of pausesAfter(result.rejected, batch)) {
					this.pauses.pause(name, Date.now());
				}

				for (const rejection of result.rejected) {
					this.logService.info(`[actionPlatform.live] event ${rejection.seq} rejected: ${rejection.reason}`);
				}

				break;
			}
			case 'rateLimited':
				this.failures++;
				this.retryAt = Date.now() + result.afterMs;
				break;
			case 'noScope':
				this.needsWrite = true;
				this.failures++;
				this.retryAt = Date.now() + backoffMs(this.failures + 4, Math.random());
				this.error = localize('actionPlatform.live.noScope', "Live needs a token with write access.");
				break;
			case 'tooBig':
				this.failures++;
				this.retryAt = Date.now() + backoffMs(0, Math.random());
				if (batch.length === 1) {
					this.drop(batch);
				} else {
					this.batchLimit = Math.ceil(batch.length / 2);
				}

				break;
			default:
				this.failures++;
				this.retryAt = Date.now() + backoffMs(this.failures - 1, Math.random());
				this.error = result.message;
		}

		this.persistLater.schedule();
		this.changed();
	}

	private drop(batch: readonly ILiveEvent[]): void {
		const sent = new Set(batch.map(event => event.seq));

		this.queue = this.queue.filter(event => !sent.has(event.seq));
	}
}

registerSingleton(IActionPlatformLivePublisher, ActionPlatformLivePublisher, InstantiationType.Delayed);

class ActionPlatformLivePublisherContribution implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformLivePublisher';

	constructor(@IActionPlatformLivePublisher _publisher: IActionPlatformLivePublisher) { }
}

registerWorkbenchContribution2(ActionPlatformLivePublisherContribution.ID, ActionPlatformLivePublisherContribution, WorkbenchPhase.Eventually);
