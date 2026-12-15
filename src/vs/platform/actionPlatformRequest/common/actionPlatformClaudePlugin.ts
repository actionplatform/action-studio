/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const CLAUDE_PLUGIN_NAME = 'action-platform';
export const CLAUDE_PLUGIN_MARKETPLACE = 'action-platform';
export const CLAUDE_PLUGIN_MARKETPLACE_SOURCE = 'actionplatform/action-platform-mcp';
export const CLAUDE_PLUGIN_ID = `${CLAUDE_PLUGIN_NAME}@${CLAUDE_PLUGIN_MARKETPLACE}`;
export const CLAUDE_PLUGIN_INSTALL_TIMEOUT = 5 * 60_000;

export interface IClaudePluginDetection {
	readonly installed: boolean;
	readonly marketplace: boolean;
	readonly version?: string;
	readonly installPath?: string;
}

interface IInstalledPluginEntry {
	readonly installPath?: unknown;
	readonly version?: unknown;
	readonly lastUpdated?: unknown;
}

function parseObject(text: string | undefined): Record<string, unknown> | undefined {
	if (!text) {
		return undefined;
	}

	try {
		const value: unknown = JSON.parse(text);

		return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Reads the Claude plugin registry files and tells whether the platform plugin and its marketplace are present, with the most recently updated install.
 */
export function parseClaudePlugin(installedPlugins: string | undefined, knownMarketplaces: string | undefined): IClaudePluginDetection {
	const marketplace = !!parseObject(knownMarketplaces)?.[CLAUDE_PLUGIN_MARKETPLACE];
	const plugins = parseObject(installedPlugins)?.plugins;
	const entries = plugins && typeof plugins === 'object' ? (plugins as Record<string, unknown>)[CLAUDE_PLUGIN_ID] : undefined;
	const valid = (Array.isArray(entries) ? entries as IInstalledPluginEntry[] : [])
		.filter(entry => entry && typeof entry.installPath === 'string' && entry.installPath)
		.sort((a, b) => String(b.lastUpdated ?? '').localeCompare(String(a.lastUpdated ?? '')));
	const newest = valid[0];

	if (!newest) {
		return { installed: false, marketplace };
	}

	return { installed: true, marketplace, version: typeof newest.version === 'string' ? newest.version : undefined, installPath: newest.installPath as string };
}

/**
 * The claude CLI argument lists that install the platform plugin, adding its marketplace first when it is missing.
 */
export function claudePluginInstallSteps(detection: Pick<IClaudePluginDetection, 'marketplace'>): string[][] {
	const steps: string[][] = [];

	if (!detection.marketplace) {
		steps.push(['plugins', 'marketplace', 'add', CLAUDE_PLUGIN_MARKETPLACE_SOURCE]);
	}

	steps.push(['plugins', 'install', CLAUDE_PLUGIN_ID]);

	return steps;
}
