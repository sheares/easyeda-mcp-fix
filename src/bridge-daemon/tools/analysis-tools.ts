import type { ToolDef, ToolContext } from '../types';
import { z } from 'zod';
import { withDocumentParam, withQueryParams, PCB_COORD_NOTE } from './query-params';
import * as ANN from './annotations';

import { backupDocument, formatBackupSummary } from '../backup';

// `force` on importChanges, by build:
// - EasyEDA Pro 3.2.209: the pro-api runtime sends { uuid, force } to the host,
//   but the host's PCB_Document.importChanges (pro-ui 3.2.198) reads only a
//   `source` field and runs the interactive import. It opens the Import Changes
//   dialog when there are changes and answers true as soon as the dialog is up.
// - EasyEDA Pro 4.1+: the host honours force (runForcedImport): no dialog,
//   every change applied. It refuses only on a board mismatch, duplicate
//   components, or the documents being open in another window. `uuid` is
//   still ignored.
const IMPORT_FORCE_NOTE_3 = 'force was passed, but EasyEDA Pro 3.2.209 ignores it. If the schematic had changes, EasyEDA\'s Import Changes dialog is now open and nothing has been applied yet: ask the user to click Apply, then read the board back before relying on it. true means the import ran as far as comparing netlists, not that changes were applied.';
const IMPORT_FORCE_NOTE_4 = 'force was passed. On EasyEDA Pro 4.1+ it applies every change at once with no dialog, so read the board back (pcb_get_all_primitives, pcb_run_drc) before relying on it. EasyEDA refuses a forced import only on a board mismatch, duplicate components, or when the documents are open in another window. The PCB was backed up first (see backup); restore from that SHA if the result is wrong.';
const IMPORT_FORCE_NOTE_ANY = 'force was passed. What it does depends on the EasyEDA build (the editor version is not known here). On 4.1+ it applies every change at once with no dialog: read the board back before relying on it. On 3.2.209 it is ignored: EasyEDA\'s Import Changes dialog opens, nothing has been applied yet, and the user must click Apply; true then means only that the netlists were compared. The PCB was backed up first (see backup); restore from that SHA if the result is wrong.';

/** Note for a force:true import, chosen by the EasyEDA editor version (e.g. "4.1.126"); both cases covered when unknown. */
export function importForceNote(editorVersion: string | undefined): string {
	const major = Number.parseInt(String(editorVersion ?? '').split('.')[0], 10);
	if (Number.isFinite(major) && major >= 4) return IMPORT_FORCE_NOTE_4;
	if (Number.isFinite(major) && major === 3) return IMPORT_FORCE_NOTE_3;
	return IMPORT_FORCE_NOTE_ANY;
}

export function analysisTools(ctx: ToolContext): ToolDef[] {
	return [
		{
			name: 'pcb_highlight_net',
			annotations: ANN.NAV,
			description: 'Highlight a specific net in the PCB editor for visual inspection',
			inputShape: withDocumentParam({
				net: z.string().describe('Net name to highlight'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.net.highlight', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_select_net',
			annotations: ANN.NAV,
			description: 'Select all primitives of a specific net in the PCB editor',
			inputShape: withDocumentParam({
				net: z.string().describe('Net name to select'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.net.select', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_clear_selection',
			annotations: ANN.NAV,
			description: 'Clear all selection in the PCB editor',
			inputShape: withDocumentParam({}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.select.clear', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_navigate_to',
			annotations: ANN.NAV,
			description: `Navigate the PCB editor viewport to specific coordinates. ${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				x: z.number().describe('X coordinate to navigate to'),
				y: z.number().describe('Y coordinate to navigate to'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.document.navigateTo', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_navigate_to_region',
			annotations: ANN.NAV,
			description: `Navigate and zoom the PCB editor viewport to fit a specific region. ${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				left: z.number().describe('Left boundary X'),
				right: z.number().describe('Right boundary X'),
				top: z.number().describe('Top boundary Y'),
				bottom: z.number().describe('Bottom boundary Y'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.document.navigateToRegion', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_zoom_to_board',
			annotations: ANN.NAV,
			description: 'Zoom the viewport to fit the entire board outline',
			inputShape: withDocumentParam({}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.document.zoomToBoardOutline', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_get_primitive_at_point',
			annotations: ANN.READ_ONLY,
			description: `Get the primitive at a specific point on the PCB. ${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				x: z.number().describe('X coordinate'),
				y: z.number().describe('Y coordinate'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.document.getPrimitiveAtPoint', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_get_primitives_in_region',
			annotations: ANN.READ_ONLY,
			description: `Get all primitives within a rectangular region on the PCB. ${PCB_COORD_NOTE}`,
			inputShape: withQueryParams({
				left: z.number().describe('Left boundary X'),
				right: z.number().describe('Right boundary X'),
				top: z.number().describe('Top boundary Y'),
				bottom: z.number().describe('Bottom boundary Y'),
				leftToRight: z
					.boolean()
					.optional()
					.describe('true=must be fully inside, false=intersecting also counts'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.document.getPrimitivesInRegion', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_canvas_origin',
			annotations: ANN.WRITE_MODIFY,
			description: `Get or set the canvas origin offset relative to data origin. ${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				action: z.enum(['get', 'set']).describe('"get" to read, "set" to write'),
				offsetX: z.number().optional().describe('X offset (required for set)'),
				offsetY: z.number().optional().describe('Y offset (required for set)'),
			}),
			handler: async ({ action, ...rest }) => {
				if (action === 'get') {
					const result = await ctx.sendToExtension('pcb.document.getCanvasOrigin', rest);
					return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
				}
				const result = await ctx.sendToExtension('pcb.document.setCanvasOrigin', rest);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_convert_coordinates',
			annotations: ANN.READ_ONLY,
			description: `Convert between canvas coordinates and data coordinates. ${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				direction: z.enum(['canvasToData', 'dataToCanvas']).describe('Conversion direction'),
				x: z.number().describe('X coordinate'),
				y: z.number().describe('Y coordinate'),
			}),
			handler: async ({ direction, ...rest }) => {
				const method =
					direction === 'canvasToData'
						? 'pcb.document.convertCanvasToData'
						: 'pcb.document.convertDataToCanvas';
				const result = await ctx.sendToExtension(method, rest);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_import_changes',
			annotations: ANN.DESTRUCTIVE,
			description:
				'Import changes from schematic into the PCB (sync schematic to PCB). With force: true on EasyEDA Pro 4.1+ every change is applied at once with no dialog (the PCB is backed up first and the backup SHA returned); on 3.2.209 force is ignored and the user must click Apply in the EasyEDA dialog. Warning (upstream EDA bug, pro-api-sdk issue #33): pads of components newly placed by this call can read back with a null pad number until the PCB document is reloaded, and DRC may report an unstructured "Netlist Error". Close and reopen the PCB document (or reload via editor_open_document) before reading pads of freshly placed components.',
			inputShape: withDocumentParam({
				uuid: z.string().optional().describe('Schematic UUID (uses associated schematic if not provided). EasyEDA Pro 3.2.209 and 4.1 ignore it and always use the active board\'s own schematic.'),
				force: z
					.boolean()
					.optional()
					.describe('Asks for EasyEDA\'s non-interactive mode. On EasyEDA Pro 4.1+ it is honoured: no dialog, every change applied at once, so read the board back. On 3.2.209 it is ignored: the Import Changes dialog opens and the call returns true at once, before anything is applied, so the user must click Apply. When force is true the PCB is first backed up to the local backup repo (the result carries the backup SHA) and the result carries a note for the connected build. Without force nothing is backed up.'),
			}),
			handler: async (params) => {
				if (params.force !== true) {
					const result = await ctx.sendToExtension('pcb.document.importChanges', params);
					return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
				}
				// A forced import can apply every change at once (4.1+), so snapshot
				// the PCB first; a failed backup stops the call.
				const backup = await backupDocument(ctx, { instance_id: params.instance_id, document: params.document, toolName: 'pcb_import_changes' });
				const result = await ctx.sendToExtension('pcb.document.importChanges', params);
				const instances = ctx.getConnectedInstances();
				const instance = params.instance_id
					? instances.find((i) => i.instanceId === params.instance_id)
					: instances.length === 1 ? instances[0] : undefined;
				const note = `${importForceNote(instance?.editorVersion)} ${formatBackupSummary(backup)}`;
				const body = { result, backup, note };
				return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }] };
			},
		},
	];
}
