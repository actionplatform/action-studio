/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	cliAttemptSteps,
	cliFeaturesEnabled,
	cliInstallAttempts,
	cliInstallSteps,
	cliPackageSpec,
	cliVersionsToTry,
	formatInstallFailures,
	isMissingVersionOutput,
	isUsablePython,
	parseSha256,
	pipxEnv,
	tailLines,
	uvAssetName,
	uvAssetUrl,
	compareSemver,
	ICliCandidates,
	parseSemver,
	resolveCliSource,
	satisfiesRange,
	Semver,
	pythonCandidates,
	venvCliPath,
	venvPythonPath,
} from '../../../../../platform/actionPlatformRequest/common/actionPlatformCliVersion.js';
import product from '../../../../../platform/product/common/product.js';

suite('ActionPlatform CLI version', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const pin = { pinned: '0.87.1', range: '>=0.87.0 <0.88.0' };

	test('parses and compares versions', () => {
		const order = ['0.87.0-rc.1', '0.87.0', 'v0.87.1', '0.88', '1.0.0'].map(value => parseSemver(value) as Semver);

		assert.deepStrictEqual({
			parsed: [parseSemver('0.87.1'), parseSemver('0.87'), parseSemver('nope'), parseSemver(undefined)],
			sorted: order.every((value, index) => index === 0 || compareSemver(order[index - 1], value) < 0),
		}, {
			parsed: [[0, 87, 1, ''], [0, 87, 0, ''], undefined, undefined],
			sorted: true,
		});
	});

	test('checks a range', () => {
		const versions = ['0.86.9', '0.87.0', '0.87.5', '0.88.0', '0.88.0-rc.1', 'garbage'];

		assert.deepStrictEqual(versions.map(version => satisfiesRange(version, pin.range)), [false, true, true, false, false, false]);
		assert.deepStrictEqual([satisfiesRange('1.0.0', ''), satisfiesRange('1.0.0', '=1.0.0'), satisfiesRange('1.0.0', '>x')], [false, true, false]);
	});

	test('resolves the CLI source in order', () => {
		const resolve = (candidates: Partial<ICliCandidates>) => {
			const resolution = resolveCliSource({ pin, install: 'idle', ...candidates });

			return [resolution.source, resolution.reason, resolution.degraded, resolution.path, cliFeaturesEnabled(resolution)];
		};

		assert.deepStrictEqual([
			resolve({ pinned: { path: '/p', version: '0.87.1' }, onPath: { path: '/u', version: '0.87.0' } }),
			resolve({ pinned: { path: '/p', version: '0.87.0' }, onPath: { path: '/u', version: '0.87.4' } }),
			resolve({ onPath: { path: '/u', version: '0.90.0' } }),
			resolve({ onPath: { path: '/u' } }),
			resolve({ pin: undefined, onPath: { path: '/u', version: '0.10.0' } }),
			resolve({ install: 'installing' }),
		], [
			['pinned', 'pinned', false, '/p', true],
			['path', 'inRange', false, '/u', true],
			['path', 'outOfRange', true, '/u', false],
			['path', 'unknownVersion', true, '/u', false],
			['path', 'noPin', false, '/u', true],
			['none', 'missing', true, undefined, false],
		]);
	});

	test('builds the install steps for uv and python', () => {
		assert.deepStrictEqual({
			uv: cliInstallSteps({ uv: 'uv', python: ['python3'] }, '/v', '/v/bin/python', '0.87.1'),
			python: cliInstallSteps({ python: ['python3'] }, '/v', '/v/bin/python', '0.87.1'),
			none: cliInstallSteps({}, '/v', '/v/bin/python', '0.87.1'),
			windows: cliInstallSteps({ python: ['py', '-3'] }, 'C:\\v', 'C:\\v\\Scripts\\python.exe', '0.87.1'),
			candidates: [pythonCandidates(false), pythonCandidates(true)],
			paths: [venvCliPath(false), venvCliPath(true), venvPythonPath(true)],
		}, {
			uv: [['uv', 'venv', '--quiet', '/v'], ['uv', 'pip', 'install', '--quiet', '--python', '/v/bin/python', 'action-platform==0.87.1']],
			python: [['python3', '-m', 'venv', '/v'], ['/v/bin/python', '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', 'action-platform==0.87.1']],
			none: undefined,
			windows: [['py', '-3', '-m', 'venv', 'C:\\v'], ['C:\\v\\Scripts\\python.exe', '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', 'action-platform==0.87.1']],
			candidates: [[['python3']], [['python'], ['py', '-3']]],
			paths: [['bin', 'action-platform'], ['Scripts', 'action-platform.exe'], ['Scripts', 'python.exe']],
		});
	});

	test('resolves fallbacks and capable PATH installs', () => {
		const resolve = (candidates: Partial<ICliCandidates>) => {
			const resolution = resolveCliSource({ pin, install: 'failed', ...candidates });

			return [resolution.source, resolution.reason, resolution.degraded, resolution.path, resolution.missingFeatures];
		};

		assert.deepStrictEqual([
			resolve({ onPath: { path: '/u', version: '0.90.0', features: ['hub', 'live'] }, fallback: { path: '/f', version: '0.86.0', features: ['hub', 'live'] } }),
			resolve({ onPath: { path: '/u', version: '0.90.0', features: ['hub'] }, fallback: { path: '/f', version: '0.86.0', features: ['hub', 'live'] } }),
			resolve({ fallback: { path: '/f', version: '0.86.0', features: [] } }),
			resolve({ onPath: { path: '/u', version: '0.90.0', features: ['live'] } }),
			resolve({ latest: { path: '/l', version: '0.95.0', features: ['hub', 'live'] }, onPath: { path: '/u', version: '0.90.0', features: ['live'] } }),
			resolve({ latest: { path: '/l', version: '0.95.0', features: ['hub'] } }),
		], [
			['path', 'capable', false, '/u', undefined],
			['pinned', 'fallback', false, '/f', []],
			['pinned', 'fallback', true, '/f', ['hub', 'live']],
			['path', 'outOfRange', true, '/u', ['hub']],
			['pinned', 'latest', false, '/l', []],
			['none', 'missing', true, undefined, undefined],
		]);
	});

	test('orders install modes and versions', () => {
		const attempts = cliInstallAttempts({ uv: '/uv', pythons: [['/py3'], ['/py', '-3']], pipx: '/pipx', download: true });

		assert.deepStrictEqual({
			modes: attempts.map(attempt => attempt.mode),
			none: cliInstallAttempts({ pythons: [], download: false }),
			versions: cliVersionsToTry({ ...pin, fallbacks: ['0.85.0', '0.86.0', 'bad', '0.90.0', '0.87.1', '0.86.0'] }),
			pipx: cliAttemptSteps(attempts[3], '/v', '/v/bin/python', '0.86.0'),
			pendingDownload: cliAttemptSteps(attempts[4], '/v', '/v/bin/python', '0.86.0'),
			download: cliAttemptSteps({ mode: 'uvDownload', tool: ['/d/uv'] }, '/v', '/v/bin/python', '0.86.0'),
			env: pipxEnv('/v/pipx', '/v/bin'),
			specs: [cliPackageSpec('0.86.0'), cliPackageSpec('latest')],
			latestSteps: cliAttemptSteps(attempts[0], '/v', '/v/bin/python', 'latest'),
		}, {
			modes: ['uv', 'python', 'python', 'pipx', 'uvDownload'],
			none: [],
			versions: ['0.87.1', '0.86.0', '0.85.0', 'latest'],
			pipx: [['/pipx', 'install', '--force', 'action-platform==0.86.0']],
			pendingDownload: undefined,
			download: [['/d/uv', 'venv', '--quiet', '--python', '3.12', '/v'], ['/d/uv', 'pip', 'install', '--quiet', '--python', '/v/bin/python', 'action-platform==0.86.0']],
			env: { PIPX_HOME: '/v/pipx', PIPX_BIN_DIR: '/v/bin' },
			specs: ['action-platform==0.86.0', 'action-platform'],
			latestSteps: [['/uv', 'venv', '--quiet', '/v'], ['/uv', 'pip', 'install', '--quiet', '--python', '/v/bin/python', 'action-platform']],
		});
	});

	test('reads installer output, pythons and failures', () => {
		assert.deepStrictEqual({
			missing: [
				isMissingVersionOutput('ERROR: No matching distribution found for action-platform==9.9.9'),
				isMissingVersionOutput('  x No solution found when resolving dependencies'),
				isMissingVersionOutput('error: network unreachable'),
			],
			python: [isUsablePython(0, 'Python 3.12.1'), isUsablePython(9009, ''), isUsablePython(0, ''), isUsablePython(0, 'Python 2.7.18')],
			tail: tailLines('a\n\nb\r\nc\nd\n'),
			failures: formatInstallFailures([{ version: '0.87.1', mode: 'uv', reason: 'boom' }, { version: '0.86.0', mode: 'uvDownload', reason: 'blocked' }]),
		}, {
			missing: [true, true, false],
			python: [true, false, false, false],
			tail: 'b c d',
			failures: '0.87.1 uv: boom\n0.86.0 uvDownload: blocked',
		});
	});

	test('picks the standalone uv asset and parses its digest', () => {
		const digest = 'A'.repeat(64);

		assert.deepStrictEqual({
			assets: [['win32', 'x64'], ['win32', 'arm64'], ['darwin', 'arm64'], ['darwin', 'x64'], ['linux', 'x64'], ['linux', 'arm64'], ['linux', 'ia32'], ['freebsd', 'x64']].map(([platform, arch]) => uvAssetName(platform, arch)),
			url: uvAssetUrl('0.9.17', 'uv-x86_64-pc-windows-msvc.zip'),
			digest: [parseSha256(`${digest} *uv-x86_64-pc-windows-msvc.zip\n`), parseSha256('nope')],
		}, {
			assets: ['uv-x86_64-pc-windows-msvc.zip', 'uv-aarch64-pc-windows-msvc.zip', 'uv-aarch64-apple-darwin.tar.gz', 'uv-x86_64-apple-darwin.tar.gz', 'uv-x86_64-unknown-linux-gnu.tar.gz', 'uv-aarch64-unknown-linux-gnu.tar.gz', undefined, undefined],
			url: 'https://github.com/astral-sh/uv/releases/download/0.9.17/uv-x86_64-pc-windows-msvc.zip',
			digest: ['a'.repeat(64), undefined],
		});
	});

	test('product.json pins a version inside its own range', () => {
		const configured = product.actionPlatformCli;

		assert.ok(configured);
		assert.strictEqual(satisfiesRange(configured.pinned, configured.range), true);
		assert.deepStrictEqual(cliVersionsToTry(configured).slice(1), [...configured.fallbacks ?? [], 'latest']);
	});
});
