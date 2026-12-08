import type { ToolDef, ToolContext } from '../types';
import { z } from 'zod';
import { withInstanceParam } from './query-params';
import * as ANN from './annotations';
import { checkActiveDocument } from '../../extension/active-document-check';

/**
 * How long editor_open_document keeps checking where the editor landed. A
 * library (symbol or footprint) tab becomes active a moment after EasyEDA's
 * open call returns (seen on 4.1.126), so one immediate read can miss it.
 * 8 reads, 200 ms apart: about 1.4 s before a miss is reported.
 * Exported so tests can shorten it.
 */
export const openVerifyTiming = { polls: 8, delayMs: 200 };

/** Why the editor is not on the requested document, or undefined when it is (the same rule as every routed request). */
function activeDocumentMiss(requested: string, active: { uuid?: string; tabId?: string } | undefined): string | undefined {
	const check = checkActiveDocument(requested, active as any);
	return check.ok ? undefined : check.reason;
}

export function editorTools(ctx: ToolContext): ToolDef[] {
	return [
		{
			name: 'project_get_structure',
			annotations: ANN.READ_ONLY,
			description: 'Get the current project structure: boards (with their schematics/PCBs), standalone schematics with pages, standalone PCBs, and panels. Also shows which document is currently focused.',
			inputShape: withInstanceParam({}),
			handler: async ({ instance_id }) => {
				const result = await ctx.sendToExtension('editor.project.getStructure', { instance_id });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'editor_get_current_document',
			annotations: ANN.READ_ONLY,
			description: 'Get detailed info about the currently focused document. For schematic pages, includes parent schematic info. For PCBs, includes associated board info.',
			inputShape: withInstanceParam({}),
			handler: async ({ instance_id }) => {
				const result = await ctx.sendToExtension('editor.getCurrentDocument', { instance_id });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'editor_open_document',
			annotations: ANN.NAV,
			description: 'Open/navigate to a specific document by UUID. Works for schematic page UUIDs, PCB UUIDs, and panel UUIDs. Accepts a bare item UUID or "itemUuid@projectUuid" (the suffix is stripped, because EasyEDA Pro 4.1 ignores the suffixed form). Returns the opened tab id. Fails with an error naming the active document when the editor did not land on the one asked for (an unknown UUID, or a document of a project that is not open).',
			inputShape: withInstanceParam({
				documentUuid: z.string().describe('The UUID of the document to open, or "itemUuid@projectUuid"'),
			}),
			handler: async ({ documentUuid, instance_id }) => {
				const result = await ctx.sendToExtension('editor.openDocument', { documentUuid, instance_id });
				// EasyEDA's open calls can fail without throwing (4.1's openDocument
				// returns null for an unknown uuid, and library opens return nothing
				// even on success), and the extension then answers with the id it was
				// asked for. Check where the editor actually is, as the per-request
				// switch does, so a miss is never reported as an open.
				const requested = String(documentUuid);
				let miss: string | undefined;
				for (let poll = 0; poll < Math.max(1, openVerifyTiming.polls); poll++) {
					if (poll > 0) await new Promise((r) => setTimeout(r, openVerifyTiming.delayMs));
					let current: { document?: unknown } | undefined;
					try {
						current = (await ctx.sendToExtension('editor.getCurrentDocument', { instance_id })) as { document?: unknown } | undefined;
					} catch {
						current = undefined; // info unavailable: same permissive rule as the per-request switch
					}
					miss = activeDocumentMiss(requested, current?.document as { uuid?: string; tabId?: string } | undefined);
					if (!miss) break;
				}
				if (miss) {
					throw new Error(
						`Did not open ${JSON.stringify(documentUuid)}: ${miss}. The editor is on that document now, not the one asked for. Check the UUID with editor_get_open_tabs or project_get_structure; a document of a project that is not open cannot be opened by UUID.`,
					);
				}
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'editor_get_open_tabs',
			annotations: ANN.READ_ONLY,
			description: 'Get all currently open tabs in the editor, with the active tab marked. Also returns the split screen structure.',
			inputShape: withInstanceParam({}),
			handler: async ({ instance_id }) => {
				const result = await ctx.sendToExtension('editor.getOpenTabs', { instance_id });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		// Screenshot tool removed — see comment in editor.ts for why.
		// EasyEDA Pro's export/capture APIs don't work in the web app (2026-03-15).
	];
}
