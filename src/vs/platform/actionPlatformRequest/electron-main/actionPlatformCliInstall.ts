/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { net } from 'electron';
import { promises as fs } from 'fs';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { dirname, join } from '../../../base/common/path.js';
import { isWindows } from '../../../base/common/platform.js';
import { extract } from '../../../base/node/zip.js';
import { ILogService } from '../../log/common/log.js';
import {
	CLI_FEATURES,
	CliFeature,
	CliInstallState,
	cliAttemptSteps,
	cliInstallAttempts,
	cliVersionsToTry,
	formatInstallFailures,
	IActionPlatformCliPin,
	ICliCandidate,
	ICliInstallAttempt,
	ICliInstallFailure,
	ICliResolution,
	isHealthyPinned,
	isMissingVersionOutput,
	isUsablePython,
	LATEST_CLI,
	missingFeatures,
	parseSha256,
	pipxEnv,
	pythonCandidates,
	resolveCliSource,
	satisfiesRange,
	tailLines,
	UV_VERSION,
	uvAssetName,
	uvAssetUrl,
	venvCliPath,
	venvPythonPath,
} from '../common/actionPlatformCliVersion.js';
import { childEnv, cliVersion, ICliLocator, run, which } from './actionPlatformAgents.js';

const INSTALL_STEP_TIMEOUT = 10 * 60_000;
const STALE_LOCK = 30 * 60_000;
const PROBE_TIMEOUT = 30_000;
const DOWNLOAD_TIMEOUT = 5 * 60_000;

/** Resolves the action-platform CLI and keeps the pinned private install under user data. */
export class ActionPlatformCliManager extends Disposable implements ICliLocator {

	private resolution: Promise<ICliResolution> | undefined;
	private installing: Promise<ICliResolution> | undefined;
	private state: CliInstallState = 'idle';
	private error: string | undefined;

	private readonly cancellation = new CancellationTokenSource();
	private readonly emitter = this._register(new Emitter<ICliResolution>());
	readonly onDidChange: Event<ICliResolution> = this.emitter.event;

	constructor(
		private readonly userDataPath: string,
		private readonly pin: IActionPlatformCliPin | undefined,
		private readonly logService: ILogService,
	) {
		super();
		this._register(toDisposable(() => this.cancellation.dispose(true)));
	}

	/** Resolves in the background and installs the pinned CLI when it is missing or broken. */
	start(): void {
		this.resolve().then(resolution => {
			if (this.pin && resolution.source !== 'pinned') {
				return this.install();
			}

			return resolution;
		}).catch(err => this.logService.error('[action-platform cli] resolve failed', err));
	}

	resolve(refresh = false): Promise<ICliResolution> {
		if (!this.resolution || refresh) {
			this.resolution = this.compute();
			this.resolution.then(resolution => this.emitter.fire(resolution), () => undefined);
		}

		return this.resolution;
	}

	async executable(): Promise<string | undefined> {
		return (await this.resolve()).path;
	}

	async binDir(): Promise<string | undefined> {
		const resolution = await this.resolve();

		return resolution.source === 'pinned' && resolution.path ? dirname(resolution.path) : undefined;
	}

	install(): Promise<ICliResolution> {
		if (!this.installing) {
			this.installing = this.doInstall().finally(() => this.installing = undefined);
		}

		return this.installing;
	}

	private get cliDir(): string {
		return join(this.userDataPath, 'actionPlatform', 'cli');
	}

	private rootFor(version: string): string {
		return join(this.cliDir, version);
	}

	private async compute(): Promise<ICliResolution> {
		const pin = this.pin;
		const [pinned, fallback, latest, onPath] = await Promise.all([
			pin ? this.installedCandidate(pin.pinned) : undefined,
			this.fallbackCandidate(),
			this.latestCandidate(),
			this.pathCandidate(),
		]);

		return resolveCliSource({ pin, pinned, fallback, latest, onPath, install: this.state, installError: this.error });
	}

	private async fallbackCandidate(): Promise<ICliCandidate | undefined> {
		const pin = this.pin;

		if (!pin) {
			return undefined;
		}

		for (const version of cliVersionsToTry(pin).slice(1).filter(version => version !== LATEST_CLI)) {
			const candidate = await this.installedCandidate(version);

			if (candidate && isHealthyPinned(candidate, { pinned: version, range: '' })) {
				return { ...candidate, features: await this.probeFeatures(candidate.path) };
			}
		}

		return undefined;
	}

	private async latestCandidate(): Promise<ICliCandidate | undefined> {
		const candidate = this.pin ? await this.installedCandidate(LATEST_CLI) : undefined;

		return candidate?.version ? { ...candidate, features: await this.probeFeatures(candidate.path) } : undefined;
	}

	private async probeFeatures(path: string): Promise<readonly CliFeature[]> {
		const env = await childEnv();
		const results = await Promise.all(CLI_FEATURES.map(feature => run(path, [feature, '--help'], undefined, env, PROBE_TIMEOUT)));

		return CLI_FEATURES.filter((_feature, index) => results[index].code === 0);
	}

	private async installedCandidate(version: string): Promise<ICliCandidate | undefined> {
		const path = join(this.rootFor(version), ...venvCliPath(isWindows));

		try {
			await fs.access(path, fs.constants.X_OK);
		} catch {
			return undefined;
		}

		return { path, version: await cliVersion(path).catch(() => undefined) };
	}

	private async pathCandidate(): Promise<ICliCandidate | undefined> {
		const path = await which('action-platform');

		if (!path) {
			return undefined;
		}

		const version = await cliVersion(path).catch(() => undefined);

		if (!this.pin || satisfiesRange(version, this.pin.range)) {
			return { path, version };
		}

		return { path, version, features: await this.probeFeatures(path).catch(() => undefined) };
	}

	private setState(state: CliInstallState, error?: string): Promise<ICliResolution> {
		this.state = state;
		this.error = error;

		return this.resolve(true);
	}

	private async findPythons(): Promise<readonly (readonly string[])[]> {
		const env = await childEnv();
		const usable: (readonly string[])[] = [];

		for (const candidate of pythonCandidates(isWindows)) {
			const found = await which(candidate[0]);

			if (!found) {
				continue;
			}

			const argv = [found, ...candidate.slice(1)];
			const result = await run(argv[0], [...argv.slice(1), '--version'], undefined, env, PROBE_TIMEOUT);

			if (isUsablePython(result.code, result.output)) {
				usable.push(argv);
			} else {
				this.logService.info(`[action-platform cli] skipping unusable python ${argv.join(' ')}`);
			}
		}

		return usable;
	}

	private async doInstall(): Promise<ICliResolution> {
		const pin = this.pin;

		if (!pin) {
			return this.setState('unavailable');
		}

		const token = this.cancellation.token;
		const [uv, pythons, pipx] = await Promise.all([which('uv'), this.findPythons(), which('pipx')]);
		const attempts = cliInstallAttempts({ uv, pythons, pipx, download: !!uvAssetName(process.platform, process.arch) });

		if (!attempts.length) {
			this.logService.warn('[action-platform cli] no installer available, pinned install skipped');

			return this.setState('unavailable');
		}

		const lock = join(this.cliDir, '.install.lock');

		await fs.mkdir(this.cliDir, { recursive: true });

		if (!await this.acquireLock(lock)) {
			this.logService.info('[action-platform cli] another install is running');

			return this.setState('installing');
		}

		await this.setState('installing');

		const failures: ICliInstallFailure[] = [];

		try {
			for (const version of cliVersionsToTry(pin)) {
				const installed = await this.installVersion(version, attempts, failures, token);

				if (installed) {
					this.logService.info(`[action-platform cli] ${version} installed`);

					return await this.setState('installed');
				}
			}

			const message = formatInstallFailures(failures);

			this.logService.error(`[action-platform cli] install failed:\n${message}`);

			return await this.setState(!uv && !pipx && !pythons.length ? 'unavailable' : 'failed', message);
		} finally {
			await fs.rm(lock, { force: true }).catch(() => undefined);
		}
	}

	private async installVersion(version: string, attempts: readonly ICliInstallAttempt[], failures: ICliInstallFailure[], token: CancellationToken): Promise<boolean> {
		const root = this.rootFor(version);
		const python = join(root, ...venvPythonPath(isWindows));

		for (const planned of attempts) {
			if (token.isCancellationRequested) {
				return false;
			}

			try {
				const attempt = planned.mode === 'uvDownload' ? { ...planned, tool: [await this.downloadUv(token)] } : planned;
				const steps = cliAttemptSteps(attempt, root, python, version);

				if (!steps) {
					continue;
				}

				await fs.rm(root, { recursive: true, force: true });
				await fs.mkdir(root, { recursive: true });

				const env = await childEnv(attempt.mode === 'pipx' ? pipxEnv(join(root, 'pipx'), join(root, venvCliPath(isWindows)[0])) : undefined);

				for (const [file, ...args] of steps) {
					this.logService.info(`[action-platform cli] ${file} ${args.join(' ')}`);
					const result = await run(file, args, this.cliDir, env, INSTALL_STEP_TIMEOUT);

					if (result.code !== 0) {
						const reason = result.timedOut ? `${file} timed out` : tailLines(result.output) || `${file} exited with ${result.code}`;

						failures.push({ version, mode: attempt.mode, reason });

						if (isMissingVersionOutput(result.output)) {
							await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);

							return false;
						}

						throw new InstallStepError();
					}
				}

				if (await this.isAcceptable(version, failures, attempt)) {
					return true;
				}
			} catch (err) {
				if (!(err instanceof InstallStepError)) {
					failures.push({ version, mode: planned.mode, reason: err instanceof Error ? err.message : String(err) });
				}
			}

			await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
		}

		return false;
	}

	private async isAcceptable(version: string, failures: ICliInstallFailure[], attempt: ICliInstallAttempt): Promise<boolean> {
		const installed = await this.installedCandidate(version);

		if (version === LATEST_CLI) {
			const missing = installed?.version ? missingFeatures({ ...installed, features: await this.probeFeatures(installed.path) }) : CLI_FEATURES;

			if (missing?.length) {
				failures.push({ version, mode: attempt.mode, reason: `installed CLI ${installed?.version ?? 'without a version'} lacks ${missing.join(', ')}` });

				return false;
			}

			return true;
		}

		if (!installed || !isHealthyPinned(installed, { pinned: version, range: '' })) {
			failures.push({ version, mode: attempt.mode, reason: `installed CLI reports ${installed?.version ?? 'no version'}, expected ${version}` });

			return false;
		}

		if (version === this.pin?.pinned) {
			return true;
		}

		const missing = missingFeatures({ ...installed, features: await this.probeFeatures(installed.path) });

		if (missing?.length) {
			this.logService.warn(`[action-platform cli] fallback ${version} lacks ${missing.join(', ')}`);
		}

		return true;
	}

	private async downloadUv(token: CancellationToken): Promise<string> {
		const asset = uvAssetName(process.platform, process.arch);

		if (!asset) {
			throw new Error(`no uv build for ${process.platform} ${process.arch}`);
		}

		const dir = join(this.cliDir, '_uv', UV_VERSION);
		const existing = await this.findUv(dir);

		if (existing) {
			return existing;
		}

		const [archive, digestText] = await Promise.all([
			this.download(uvAssetUrl(UV_VERSION, asset), token),
			this.download(uvAssetUrl(UV_VERSION, `${asset}.sha256`), token),
		]);
		const expected = parseSha256(digestText.toString('utf8'));
		const actual = createHash('sha256').update(archive).digest('hex');

		if (!expected || expected !== actual) {
			throw new Error(`uv download checksum mismatch for ${asset}`);
		}

		await fs.rm(dir, { recursive: true, force: true });
		await fs.mkdir(dir, { recursive: true });

		const archivePath = join(dir, asset);

		await fs.writeFile(archivePath, archive);

		if (asset.endsWith('.zip')) {
			await extract(archivePath, dir, {}, token);
		} else {
			const result = await run('tar', ['-xzf', archivePath, '-C', dir], dir, await childEnv(), DOWNLOAD_TIMEOUT);

			if (result.code !== 0) {
				throw new Error(`uv extract failed: ${tailLines(result.output)}`);
			}
		}

		await fs.rm(archivePath, { force: true });

		const uv = await this.findUv(dir);

		if (!uv) {
			throw new Error(`uv binary missing from ${asset}`);
		}

		if (!isWindows) {
			await fs.chmod(uv, 0o755);
		}

		return uv;
	}

	private async findUv(dir: string): Promise<string | undefined> {
		const name = isWindows ? 'uv.exe' : 'uv';
		const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);

		for (const entry of entries) {
			const candidate = entry.isDirectory() ? join(dir, entry.name, name) : entry.name === name ? join(dir, name) : undefined;

			if (candidate && await fs.access(candidate).then(() => true, () => false)) {
				return candidate;
			}
		}

		return undefined;
	}

	private async download(url: string, token: CancellationToken): Promise<Buffer> {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT);
		const listener = token.onCancellationRequested(() => controller.abort());

		try {
			const response = await net.fetch(url, { signal: controller.signal });

			if (!response.ok) {
				throw new Error(`download of ${url} failed with HTTP ${response.status}`);
			}

			return Buffer.from(await response.arrayBuffer());
		} catch (err) {
			if (controller.signal.aborted) {
				throw new Error(`download of ${url} was cancelled or timed out`);
			}

			throw new Error(`download of ${url} failed or was blocked: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			clearTimeout(timer);
			listener.dispose();
		}
	}

	private async acquireLock(lock: string): Promise<boolean> {
		const stat = await fs.stat(lock).catch(() => undefined);

		if (stat && Date.now() - stat.mtimeMs < STALE_LOCK) {
			return false;
		}

		await fs.rm(lock, { force: true });

		try {
			await (await fs.open(lock, 'wx')).close();

			return true;
		} catch {
			return false;
		}
	}
}

class InstallStepError extends Error { }
