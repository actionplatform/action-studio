/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Version of the action-platform CLI the Studio was tested with, from product.json. */
export interface IActionPlatformCliPin {
	readonly pinned: string;
	readonly range: string;
	readonly fallbacks?: readonly string[];
}

export type CliSource = 'pinned' | 'path' | 'none';

export type CliInstallState = 'idle' | 'installing' | 'installed' | 'failed' | 'unavailable';

export type CliResolutionReason = 'pinned' | 'fallback' | 'latest' | 'capable' | 'inRange' | 'outOfRange' | 'unknownVersion' | 'noPin' | 'missing';

export type CliFeature = 'hub' | 'live';

export const CLI_FEATURES: readonly CliFeature[] = ['hub', 'live'];

/** A CLI found on disk, the version its `--version` reported and, when probed, the features it answered. */
export interface ICliCandidate {
	readonly path: string;
	readonly version?: string;
	readonly features?: readonly CliFeature[];
}

export interface ICliCandidates {
	readonly pin?: IActionPlatformCliPin;
	readonly pinned?: ICliCandidate;
	readonly fallback?: ICliCandidate;
	readonly latest?: ICliCandidate;
	readonly onPath?: ICliCandidate;
	readonly install: CliInstallState;
	readonly installError?: string;
}

/** Which action-platform CLI the Studio uses and why. */
export interface ICliResolution {
	readonly source: CliSource;
	readonly version?: string;
	readonly path?: string;
	readonly degraded: boolean;
	readonly reason: CliResolutionReason;
	readonly pinnedVersion?: string;
	readonly pathVersion?: string;
	readonly install: CliInstallState;
	readonly installError?: string;
	readonly missingFeatures?: readonly CliFeature[];
}

export type Semver = readonly [number, number, number, string];

const SEMVER = /^v?(?<major>\d+)\.(?<minor>\d+)(?:\.(?<patch>\d+))?(?:-(?<pre>[0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const COMPARATOR = /^(?<op>>=|<=|>|<|=)?(?<version>\S+)$/;

/** Parses `1.2.3`, `v1.2` or `1.2.3-rc.1`; returns undefined for anything else. */
export function parseSemver(value: string | undefined): Semver | undefined {
	const groups = SEMVER.exec((value ?? '').trim())?.groups;

	if (!groups) {
		return undefined;
	}

	return [Number(groups.major), Number(groups.minor), Number(groups.patch ?? 0), groups.pre ?? ''];
}

/** Compares two versions; a prerelease sorts before its release. */
export function compareSemver(a: Semver, b: Semver): number {
	for (let i = 0; i < 3; i++) {
		const diff = (a[i] as number) - (b[i] as number);

		if (diff !== 0) {
			return diff < 0 ? -1 : 1;
		}
	}

	if (a[3] === b[3]) {
		return 0;
	}

	if (!a[3] || !b[3]) {
		return a[3] ? -1 : 1;
	}

	return a[3] < b[3] ? -1 : 1;
}

/** True when the version meets every comparator of a range such as `>=0.87.0 <0.88.0`; prereleases match only a prerelease bound of the same version. */
export function satisfiesRange(version: string | undefined, range: string): boolean {
	const parsed = parseSemver(version);
	const comparators = range.trim().split(/\s+/).filter(Boolean);

	if (!parsed || !comparators.length) {
		return false;
	}

	if (parsed[3] && !comparators.some(comparator => {
		const bound = parseSemver(COMPARATOR.exec(comparator)?.groups?.version);

		return !!bound && !!bound[3] && bound[0] === parsed[0] && bound[1] === parsed[1] && bound[2] === parsed[2];
	})) {
		return false;
	}

	return comparators.every(comparator => {
		const groups = COMPARATOR.exec(comparator)?.groups;
		const bound = parseSemver(groups?.version);

		if (!groups || !bound) {
			return false;
		}

		const diff = compareSemver(parsed, bound);

		switch (groups.op) {
			case '>=': return diff >= 0;
			case '<=': return diff <= 0;
			case '>': return diff > 0;
			case '<': return diff < 0;
			default: return diff === 0;
		}
	});
}

/** True when the pinned install reported exactly the pinned version. */
export function isHealthyPinned(candidate: ICliCandidate | undefined, pin: IActionPlatformCliPin | undefined): boolean {
	const version = parseSemver(candidate?.version);
	const pinned = parseSemver(pin?.pinned);

	return !!version && !!pinned && compareSemver(version, pinned) === 0;
}

/** Features a candidate did not answer; undefined when it was never probed. */
export function missingFeatures(candidate: ICliCandidate | undefined): readonly CliFeature[] | undefined {
	return candidate?.features ? CLI_FEATURES.filter(feature => !candidate.features?.includes(feature)) : undefined;
}

/** Picks the CLI to use: healthy pinned install, PATH within range, PATH with every feature, fallback install, latest install with every feature, then PATH flagged degraded, then none. */
export function resolveCliSource(candidates: ICliCandidates): ICliResolution {
	const { pin, pinned, fallback, latest, onPath, install, installError } = candidates;
	const base = { pinnedVersion: pin?.pinned, pathVersion: onPath?.version, install, installError };

	if (pinned && isHealthyPinned(pinned, pin)) {
		return { ...base, source: 'pinned', path: pinned.path, version: pinned.version, degraded: false, reason: 'pinned' };
	}

	const found = onPath ? { ...base, source: 'path' as const, path: onPath.path, version: onPath.version } : undefined;

	if (found && !pin) {
		return { ...found, degraded: false, reason: 'noPin' };
	}

	if (found && pin && satisfiesRange(onPath?.version, pin.range)) {
		return { ...found, degraded: false, reason: 'inRange' };
	}

	if (found && missingFeatures(onPath)?.length === 0) {
		return { ...found, degraded: false, reason: 'capable' };
	}

	if (fallback) {
		const missing = missingFeatures(fallback) ?? CLI_FEATURES;

		return { ...base, source: 'pinned', path: fallback.path, version: fallback.version, degraded: missing.length > 0, reason: 'fallback', missingFeatures: missing };
	}

	if (latest && missingFeatures(latest)?.length === 0) {
		return { ...base, source: 'pinned', path: latest.path, version: latest.version, degraded: false, reason: 'latest', missingFeatures: [] };
	}

	if (!found) {
		return { ...base, source: 'none', degraded: true, reason: 'missing' };
	}

	return { ...found, degraded: true, reason: parseSemver(onPath?.version) ? 'outOfRange' : 'unknownVersion', missingFeatures: missingFeatures(onPath) };
}

/** True when CLI-dependent features (agent MCP config, local release and deploy) may run. */
export function cliFeaturesEnabled(resolution: ICliResolution | undefined): boolean {
	return !!resolution && resolution.source !== 'none' && !resolution.degraded;
}

/** Relative path of the CLI executable inside a venv. */
export function venvCliPath(windows: boolean): readonly string[] {
	return windows ? ['Scripts', 'action-platform.exe'] : ['bin', 'action-platform'];
}

/** Relative path of the Python interpreter inside a venv. */
export function venvPythonPath(windows: boolean): readonly string[] {
	return windows ? ['Scripts', 'python.exe'] : ['bin', 'python'];
}

/** Interpreter commands to try, in order, as an argv prefix each. */
export function pythonCandidates(windows: boolean): readonly (readonly string[])[] {
	return windows ? [['python'], ['py', '-3']] : [['python3']];
}

/** Argv lists that build the pinned venv with uv when present, otherwise with the system Python and pip; `managedPython` lets uv fetch its own interpreter. */
export function cliInstallSteps(tool: { readonly uv?: string; readonly python?: readonly string[]; readonly managedPython?: string }, venv: string, python: string, pinned: string): readonly (readonly string[])[] | undefined {
	const spec = cliPackageSpec(pinned);

	if (tool.uv) {
		const venvArgs = tool.managedPython ? ['venv', '--quiet', '--python', tool.managedPython, venv] : ['venv', '--quiet', venv];

		return [[tool.uv, ...venvArgs], [tool.uv, 'pip', 'install', '--quiet', '--python', python, spec]];
	}

	if (tool.python?.length) {
		return [[...tool.python, '-m', 'venv', venv], [python, '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', spec]];
	}

	return undefined;
}

export type CliInstallMode = 'uv' | 'python' | 'pipx' | 'uvDownload';

/** One way to install the CLI, with the argv prefix of the tool it runs; empty for a tool not yet downloaded. */
export interface ICliInstallAttempt {
	readonly mode: CliInstallMode;
	readonly tool: readonly string[];
}

/** Why one attempt failed. */
export interface ICliInstallFailure {
	readonly version: string;
	readonly mode: CliInstallMode;
	readonly reason: string;
}

export const UV_VERSION = '0.9.17';

export const MANAGED_PYTHON = '3.12';

/** Install attempts in order: uv on PATH, each usable Python, pipx, then a downloaded uv. */
export function cliInstallAttempts(tools: { readonly uv?: string; readonly pythons: readonly (readonly string[])[]; readonly pipx?: string; readonly download: boolean }): readonly ICliInstallAttempt[] {
	const attempts: ICliInstallAttempt[] = [];

	if (tools.uv) {
		attempts.push({ mode: 'uv', tool: [tools.uv] });
	}

	for (const python of tools.pythons) {
		attempts.push({ mode: 'python', tool: python });
	}

	if (tools.pipx) {
		attempts.push({ mode: 'pipx', tool: [tools.pipx] });
	}

	if (tools.download) {
		attempts.push({ mode: 'uvDownload', tool: [] });
	}

	return attempts;
}

/** Argv lists for one attempt; pipx is pointed at a private home through `pipxEnv`. */
export function cliAttemptSteps(attempt: ICliInstallAttempt, venv: string, python: string, version: string): readonly (readonly string[])[] | undefined {
	switch (attempt.mode) {
		case 'uv':
			return cliInstallSteps({ uv: attempt.tool[0] }, venv, python, version);
		case 'python':
			return cliInstallSteps({ python: attempt.tool }, venv, python, version);
		case 'uvDownload':
			return attempt.tool.length ? cliInstallSteps({ uv: attempt.tool[0], managedPython: MANAGED_PYTHON }, venv, python, version) : undefined;
		case 'pipx':
			return [[...attempt.tool, 'install', '--force', cliPackageSpec(version)]];
	}
}

/** Environment that keeps a pipx install inside the version root. */
export function pipxEnv(home: string, binDir: string): Readonly<Record<string, string>> {
	return { PIPX_HOME: home, PIPX_BIN_DIR: binDir };
}

export const LATEST_CLI = 'latest';

/** The pip requirement for a version, unpinned for the latest release. */
export function cliPackageSpec(version: string): string {
	return version === LATEST_CLI ? 'action-platform' : `action-platform==${version}`;
}

/** Versions to try: the pin, each valid fallback below it newest first, then the latest release, without repeats. */
export function cliVersionsToTry(pin: IActionPlatformCliPin): readonly string[] {
	const pinned = parseSemver(pin.pinned);
	const fallbacks = (pin.fallbacks ?? [])
		.filter(version => {
			const parsed = parseSemver(version);

			return !!parsed && !!pinned && compareSemver(parsed, pinned) < 0;
		})
		.sort((a, b) => compareSemver(parseSemver(b) as Semver, parseSemver(a) as Semver));

	return [...new Set([pin.pinned, ...fallbacks, LATEST_CLI])];
}

const MISSING_VERSION = /No matching distribution found|Could not find a version that satisfies|was not found in the package registry|no version of action-platform|No solution found/i;

/** True when installer output says the requested version does not exist on the index. */
export function isMissingVersionOutput(output: string): boolean {
	return MISSING_VERSION.test(output);
}

/** True when `python --version` ran and reported Python 3; the Windows Store stub fails or prints nothing. */
export function isUsablePython(code: number | null, output: string): boolean {
	return code === 0 && /Python 3\.\d+/.test(output);
}

/** Last non-empty lines of a command output. */
export function tailLines(output: string, count = 3): string {
	return output.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-count).join(' ');
}

/** One line per failed attempt, for the install error shown to the user. */
export function formatInstallFailures(failures: readonly ICliInstallFailure[]): string {
	return failures.map(failure => `${failure.version} ${failure.mode}: ${failure.reason}`).join('\n');
}

/** Release asset of the standalone uv for a Node platform and arch, or undefined when uv publishes none. */
export function uvAssetName(platform: string, arch: string): string | undefined {
	const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : undefined;

	if (!cpu) {
		return undefined;
	}

	switch (platform) {
		case 'win32': return `uv-${cpu}-pc-windows-msvc.zip`;
		case 'darwin': return `uv-${cpu}-apple-darwin.tar.gz`;
		case 'linux': return `uv-${cpu}-unknown-linux-gnu.tar.gz`;
		default: return undefined;
	}
}

/** Download URL of a uv release asset. */
export function uvAssetUrl(version: string, asset: string): string {
	return `https://github.com/astral-sh/uv/releases/download/${version}/${asset}`;
}

/** The hex digest of a `.sha256` file such as `<hex> *uv.zip`, lower-cased. */
export function parseSha256(text: string): string | undefined {
	return /\b(?<digest>[0-9a-fA-F]{64})\b/.exec(text)?.groups?.digest.toLowerCase();
}
