/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IntervalTimer } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { buildPipeline } from '../common/actionPlatformNewTaskPipeline.js';
import { buildRoutineDescription, IRoutine, IRoutineRun, isRoutineDue, ROUTINE_CREATED_BY, routineHasActiveTask, routinePipelinePreset, routineTaskTitle } from '../common/actionPlatformRoutines.js';
import { IStepPolicy } from '../common/actionPlatformSteps.js';
import { draftLane } from '../common/actionPlatformTasks.js';
import { IActionPlatformRoutines } from './actionPlatformRoutinesService.js';
import { IActionPlatformAgentDetection } from './actionPlatformQuickSetup.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformTaskEngine } from './actionPlatformTaskEngineService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';

export const IActionPlatformRoutineRunner = createDecorator<IActionPlatformRoutineRunner>('actionPlatformRoutineRunner');

export interface IActionPlatformRoutineRunner {
	readonly _serviceBrand: undefined;
	run(id: string, manual: boolean): Promise<IRoutineRun>;
}

const CHECK_INTERVAL_MS = 30_000;

class ActionPlatformRoutineRunner extends Disposable implements IActionPlatformRoutineRunner {

	declare readonly _serviceBrand: undefined;

	private readonly running = new Set<string>();
	private checking = false;

	constructor(
		@IActionPlatformRoutines private readonly routines: IActionPlatformRoutines,
		@IActionPlatformTasksService private readonly tasks: IActionPlatformTasksService,
		@IActionPlatformTaskEngine private readonly engine: IActionPlatformTaskEngine,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IActionPlatformAgentDetection private readonly detection: IActionPlatformAgentDetection,
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(new IntervalTimer()).cancelAndSet(() => this.check(), CHECK_INTERVAL_MS);
	}

	private async check(): Promise<void> {
		if (this.checking) {
			return;
		}

		this.checking = true;

		try {
			await this.routines.ready;

			const due = this.routines.list().filter(routine => isRoutineDue(routine, Date.now()));

			for (const routine of due) {
				await this.run(routine.id, false);
			}
		} catch (err) {
			this.logService.warn(`[actionPlatform] routine check failed: ${err}`);
		} finally {
			this.checking = false;
		}
	}

	async run(id: string, manual: boolean): Promise<IRoutineRun> {
		const routine = this.routines.get(id);
		const now = Date.now();

		if (!routine) {
			return { at: now, outcome: 'failed', taskIds: [], detail: localize('actionPlatform.routines.runMissing', "The routine no longer exists.") };
		}

		if (this.running.has(id)) {
			return { at: now, outcome: 'skipped', taskIds: [], detail: localize('actionPlatform.routines.runBusy', "A run is already starting.") };
		}

		this.running.add(id);

		try {
			const run = await this.start(routine, now, manual);

			await this.routines.recordRun(id, run);

			return run;
		} catch (err) {
			const run: IRoutineRun = { at: now, outcome: 'failed', taskIds: [], detail: String(err instanceof Error ? err.message : err) };

			await this.routines.recordRun(id, run).catch(() => undefined);

			return run;
		} finally {
			this.running.delete(id);
		}
	}

	private async start(routine: IRoutine, now: number, manual: boolean): Promise<IRoutineRun> {
		if (!await this.platform.session()) {
			return { at: now, outcome: 'failed', taskIds: [], detail: localize('actionPlatform.routines.signedOut', "Sign in to Action Platform first.") };
		}

		await this.tasks.ready;

		if (routine.skipIfActive && !manual && routineHasActiveTask(this.tasks.tasks, routine.id)) {
			return { at: now, outcome: 'skipped', taskIds: [], detail: localize('actionPlatform.routines.runActive', "The previous run is still active.") };
		}

		const byProject = new Map<string, IWorkspaceApp[]>();

		for (const app of this.workspaces.apps()) {
			if (routine.appKeys.includes(app.key) && this.workspaces.isCloned(app)) {
				byProject.set(app.project.id, [...byProject.get(app.project.id) ?? [], app]);
			}
		}

		if (!byProject.size) {
			return { at: now, outcome: 'failed', taskIds: [], detail: localize('actionPlatform.routines.noApps', "None of the routine apps is cloned on this machine.") };
		}

		const defaults = this.detection.defaults();
		const provider = defaults.provider ?? 'claude';
		const model = defaults.models[provider];
		const description = buildRoutineDescription(routine);
		const auto = routine.planMode === 'auto';
		const pipeline = buildPipeline(auto ? 'auto' : routinePipelinePreset(routine.powers, routine.autonomy));
		const stepPolicy: IStepPolicy | undefined = auto || routine.fixedSteps?.length ? { powers: routine.powers, emailRecipients: routine.emailRecipients ?? [], fixedSteps: routine.fixedSteps ?? [] } : undefined;
		const created: string[] = [];

		for (const apps of [...byProject.values()].slice(0, routine.maxTasks)) {
			const task = await this.tasks.create({
				title: routineTaskTitle(routine, now, apps[0].project.name),
				description,
				organizationId: apps[0].organization.id,
				projectId: apps[0].project.id,
				apps: apps.map(app => draftLane({ appId: app.app.id, appName: app.app.name, appKey: app.key }, provider, model)),
				createdBy: `${ROUTINE_CREATED_BY}:${routine.id}`,
				defaults,
				createIssue: routine.powers.issues,
				pipeline,
				autonomy: routine.autonomy,
				stepPolicy,
			});

			created.push(task.id);
		}

		await this.engine.send(created);

		return { at: now, outcome: 'queued', taskIds: created, detail: localize('actionPlatform.routines.runQueued', "{0} task(s) started.", created.length) };
	}
}

registerSingleton(IActionPlatformRoutineRunner, ActionPlatformRoutineRunner, InstantiationType.Delayed);

class ActionPlatformRoutineRunnerContribution implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformRoutineRunner';

	constructor(@IActionPlatformRoutineRunner _runner: IActionPlatformRoutineRunner) { }
}

registerWorkbenchContribution2(ActionPlatformRoutineRunnerContribution.ID, ActionPlatformRoutineRunnerContribution, WorkbenchPhase.Eventually);
