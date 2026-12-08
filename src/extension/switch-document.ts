// Open a document tab by "itemUuid" or "itemUuid@projectUuid". The eda calls
// are injected so the logic can be unit-tested outside EasyEDA.
//
// EasyEDA Pro 4.1 does nothing (returns null, no tab switch) when
// dmt_EditorControl.openDocument is given "itemUuid@projectUuid"; the bare
// itemUuid works there and returns the "itemUuid@projectUuid" tab id. 3.2.209
// accepts the bare id too, so the suffix is always stripped. Library tabs
// (symbol doctype 2, footprint doctype 4) need openInEditor(item, library).

export interface SwitchDocumentDeps {
	openDocument(itemUuid: string): Promise<unknown>;
	getSplitScreenTree(): Promise<unknown>;
	openSymbolInEditor(itemUuid: string, libraryUuid: string): Promise<unknown>;
	openFootprintInEditor(itemUuid: string, libraryUuid: string): Promise<unknown>;
}

export const DOCTYPE_SYMBOL = 2;
export const DOCTYPE_FOOTPRINT = 4;

function findDoctype(tree: any, tabId: string): number | undefined {
	let doctype: number | undefined;
	(function walk(node: any): void {
		if (doctype !== undefined) return;
		if (node?.tabs) {
			for (const t of node.tabs) {
				if (t.tabId === tabId) {
					doctype = t.data?.doctype;
					return;
				}
			}
		}
		if (node?.children) for (const c of node.children) walk(c);
	})(tree);
	return doctype;
}

export async function switchToDocument(document: string, deps: SwitchDocumentDeps): Promise<unknown> {
	const [itemUuid, suffix] = document.split('@');
	if (!suffix) {
		return deps.openDocument(itemUuid);
	}
	const doctype = findDoctype(await deps.getSplitScreenTree(), document);
	if (doctype === DOCTYPE_SYMBOL) return deps.openSymbolInEditor(itemUuid, suffix);
	if (doctype === DOCTYPE_FOOTPRINT) return deps.openFootprintInEditor(itemUuid, suffix);
	return deps.openDocument(itemUuid);
}

/** Tab id to wait on after opening: the id openDocument returned, else the one asked for. */
export function resolveOpenedId(opened: unknown, requested: string): string {
	return typeof opened === 'string' && opened.length > 0 ? opened : requested;
}
