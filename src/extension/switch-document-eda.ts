// eda-bound switchToDocument, shared by the per-request `document` switch
// (ws-client.ts) and the editor.openDocument handler.

import { switchToDocument as switchWith } from './switch-document';

export function switchToDocument(document: string): Promise<unknown> {
	return switchWith(document, {
		openDocument: (id) => eda.dmt_EditorControl.openDocument(id),
		getSplitScreenTree: () => eda.dmt_EditorControl.getSplitScreenTree() as Promise<unknown>,
		openSymbolInEditor: (id, lib) => eda.lib_Symbol.openInEditor(id, lib) as Promise<unknown>,
		openFootprintInEditor: (id, lib) => eda.lib_Footprint.openInEditor(id, lib) as Promise<unknown>,
	});
}
