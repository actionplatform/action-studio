/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { buildDigest } from '../common/actionPlatformDigest.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'actionPlatform.tasks.digest', title: localize2('actionPlatform.digest', "Show Task Digest"), category: localize2('actionPlatform.category', "Action Platform"), f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const tasks = accessor.get(IActionPlatformTasksService);

		await tasks.ready;
		await accessor.get(IEditorService).openEditor({ resource: undefined, contents: buildDigest(tasks.tasks, Date.now()), languageId: 'markdown' });
	}
});
