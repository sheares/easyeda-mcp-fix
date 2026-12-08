// Pure layer selection for the default Gerber / ODB++ export. No `eda` access,
// so it can be unit-tested outside EasyEDA.

export interface FabLayerInfo {
	id: number;
	type: string;
	layerStatus: number;
}

// EPCB_LayerType values worth fabricating. The earlier list used names such as
// TOP_SILK / TOP_SOLDER_MASK that are not EPCB_LayerType values at all (the real
// ones are SIGNAL, PLANE, SILKSCREEN, SOLDER_MASK, PASTE_MASK, ASSEMBLY, OTHER,
// CUSTOM), so only SIGNAL ever matched and silk, mask, paste and PLANE inner
// layers were silently dropped.
const FAB_LAYER_TYPES = new Set(['SIGNAL', 'PLANE', 'SILKSCREEN', 'SOLDER_MASK', 'PASTE_MASK']);

// The board outline is typed OTHER, so it is picked out by id.
const BOARD_OUTLINE_LAYER_ID = 11;

// EPCB_LayerStatus: 0 NOT_USED, 1 SHOW, 2 HIDDEN. A used layer the user has
// merely hidden in the editor must still be fabricated, so only 0 is skipped.
const LAYER_NOT_USED = 0;

// Layer names EasyEDA's own export dialogue uses (pro-ui `h_` table). 4.1's
// Gerber builder looks up `fileName` for every layer it exports and fails
// silently without one, so entries must carry fileName and layerName.
const LAYER_NAMES: Record<number, string> = {
	11: 'BoardOutline', 1: 'Top', 2: 'Bottom', 3: 'TopSilkscreen', 4: 'BottomSilkscreen',
	5: 'TopSolderMask', 6: 'BottomSolderMask', 7: 'TopPasteMask', 8: 'BottomPasteMask',
	58: 'TopStiffener', 59: 'BottomStiffener', 14: 'Mechanical', 9: 'TopAssembly',
	10: 'BottomAssembly', 56: 'DrillDrawing', 13: 'Document', 48: 'ComponentShape',
	49: 'ComponentMarking', 50: 'PinSoldering', 51: 'PinFloating',
};

export const DRILL_DRAWING_LAYER_ID = 56;

/** Name of a layer as EasyEDA spells it, or undefined for an id outside its table. */
export function fabLayerName(id: number): string | undefined {
	if (id >= 15 && id <= 46) return `Inner:${id - 14}`;
	if (id >= 71 && id <= 270) return `Custom:${id - 70}`;
	return LAYER_NAMES[id];
}

/** Gerber file base name for a layer id: Gerber_TopLayer, Gerber_Inner1Layer, ... */
export function fabLayerFileName(id: number): string {
	const name = fabLayerName(id);
	if (name === undefined) return `Gerber_Layer${id}`;
	const [head, index] = name.split(':');
	return index === undefined ? `Gerber_${head}Layer` : `Gerber_${head}Layer${index}`;
}

function fabLayerDisplayName(id: number): string {
	const name = fabLayerName(id);
	return name === undefined ? `Layer${id}` : name;
}

/**
 * Fill in the fields 4.1's Gerber builder needs (fileName, layerName) on each
 * entry, keeping anything the caller set, and append the drill drawing layer
 * (56) when absent, as EasyEDA's own default list does (3.2.209 added it
 * itself, so this is safe there). An empty list stays empty: that is
 * EasyEDA's own default path.
 *
 * ODB++ shares this helper but does not call it: whether 4.1's ODB++ export
 * has the same need is untested, so its behaviour is unchanged for now.
 */
export function normalizeFabLayers(
	layers: Array<Record<string, unknown>>,
	mirrorKey: 'isMirror' | 'mirror',
): Array<Record<string, unknown>> {
	if (layers.length === 0) return layers;
	const out: Array<Record<string, unknown>> = layers.map((l) => {
		const id = Number(l.layerId);
		return {
			fileName: fabLayerFileName(id),
			layerName: fabLayerDisplayName(id),
			...l,
			[mirrorKey]: l[mirrorKey] ?? false,
		};
	});
	if (!out.some((l) => Number(l.layerId) === DRILL_DRAWING_LAYER_ID)) {
		out.push({
			fileName: fabLayerFileName(DRILL_DRAWING_LAYER_ID),
			layerName: fabLayerDisplayName(DRILL_DRAWING_LAYER_ID),
			layerId: DRILL_DRAWING_LAYER_ID,
			[mirrorKey]: false,
		});
	}
	return out;
}

export function selectFabLayers(
	layers: FabLayerInfo[],
	mirrorKey: 'isMirror' | 'mirror',
	normalise = true,
): Array<Record<string, unknown>> {
	const picked = layers
		.filter((l) => l.layerStatus !== LAYER_NOT_USED && (FAB_LAYER_TYPES.has(l.type) || l.id === BOARD_OUTLINE_LAYER_ID))
		.map((l) => ({ layerId: l.id, [mirrorKey]: false }));
	return normalise ? normalizeFabLayers(picked, mirrorKey) : picked;
}
