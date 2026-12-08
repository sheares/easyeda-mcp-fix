import { csvToRows } from './csv';
import { normalizeFabLayers, selectFabLayers, type FabLayerInfo } from './fab-layers';

async function fileToBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const dataUrl = reader.result as string;
			resolve(dataUrl.split(',')[1] || '');
		};
		reader.onerror = () => reject(new Error('Failed to read file'));
		reader.readAsDataURL(file);
	});
}

function base64ToFile(base64: string, fileName: string, mimeType = 'application/octet-stream'): File {
	const binaryStr = atob(base64);
	const bytes = new Uint8Array(binaryStr.length);
	for (let i = 0; i < binaryStr.length; i++) {
		bytes[i] = binaryStr.charCodeAt(i);
	}
	return new File([bytes], fileName, { type: mimeType });
}

async function exportFile(file: File | undefined): Promise<{ fileName: string; data: string; size: number }> {
	if (!file) throw new Error('Failed to export file');
	const data = await fileToBase64(file);
	return { fileName: file.name, data, size: file.size };
}

// getPdfFile and get3DFile are known to hang forever in the EasyEDA web app
// (the export dialogue's renderer never resolves headlessly). Cap them so the
// caller gets a diagnosis instead of an open-ended stall.
const EXPORT_TIMEOUT_MS = 30_000;

function withExportTimeout<T>(promise: Promise<T>, apiName: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => {
			reject(new Error(
				`${apiName} did not resolve within ${EXPORT_TIMEOUT_MS / 1000}s. ` +
				'This is a known EasyEDA hang in the web app; use the desktop client, ' +
				'or export manually via File menu.',
			));
		}, EXPORT_TIMEOUT_MS);
		promise.then(
			(value) => { clearTimeout(timer); resolve(value); },
			(err) => { clearTimeout(timer); reject(err); },
		);
	});
}

// Default layer list for gerber / ODB++ when the caller supplies none. Older
// EasyEDA builds emitted only Top+Bottom copper without one; an explicit list
// behaves the same on every build. Selection logic lives in fab-layers.ts.
// Gerber entries also get fileName / layerName and the drill drawing layer
// (EasyEDA 4.1 needs them); ODB++ is left as it was (untested on 4.1).
async function defaultEnabledFabLayers(mirrorKey: 'isMirror' | 'mirror'): Promise<Array<Record<string, unknown>>> {
	const all = (await eda.pcb_Layer.getAllLayers()) as FabLayerInfo[];
	return selectFabLayers(all, mirrorKey, mirrorKey === 'isMirror');
}

const NO_FILE_HINT =
	'EasyEDA returned no file. On EasyEDA Pro 4.1+ the host refuses silently when the project\'s cloud history is not ' +
	'synced (its own export dialog then shows "Data synchronization in the cloud has not been completed"), when a layer ' +
	'entry lacks fileName or an exported layer is missing from the list, when the account lacks download permission, or ' +
	'when the active tab is not a PCB. Try File > Export > PCB Fabrication File (Gerber) to see EasyEDA\'s own message, ' +
	'or pass layers: [] for EasyEDA\'s default layer set.';

function exportLayerFile(file: File | undefined, what: string): Promise<{ fileName: string; data: string; size: number }> {
	if (!file) throw new Error(`${what} export failed. ${NO_FILE_HINT}`);
	return exportFile(file);
}

export const manufactureHandlers: Record<string, (params: Record<string, any>) => Promise<any>> = {
	// === Export ===

	'pcb.manufacture.getDsnFile': async (params) => {
		const file = await eda.pcb_ManufactureData.getDsnFile(params.fileName);
		return exportFile(file);
	},

	'pcb.manufacture.getAutoRouteJsonFile': async (params) => {
		const file = await eda.pcb_ManufactureData.getAutoRouteJsonFile(params.fileName);
		return exportFile(file);
	},

	'pcb.manufacture.getAutoLayoutJsonFile': async (params) => {
		const file = await eda.pcb_ManufactureData.getAutoLayoutJsonFile(params.fileName);
		return exportFile(file);
	},

	'pcb.manufacture.getGerberFile': async (params) => {
		// An explicit empty list is EasyEDA's own default path and stays empty.
		const layers: any = Array.isArray(params.layers)
			? normalizeFabLayers(params.layers, 'isMirror')
			: await defaultEnabledFabLayers('isMirror');
		const file = await eda.pcb_ManufactureData.getGerberFile(
			params.fileName,
			params.colorSilkscreen,
			params.unit,
			params.digitalFormat,
			params.other,
			layers,
			params.objects,
		);
		return exportLayerFile(file, 'Gerber');
	},

	'pcb.manufacture.getBomFile': async (params) => {
		const file = await eda.pcb_ManufactureData.getBomFile(
			params.fileName,
			params.fileType,
			params.template,
			params.filterOptions,
			params.statistics,
			params.property,
			params.columns,
		);
		return exportFile(file);
	},

	// Schematic-side BOM, returned as parsed rows rather than a base64 file so
	// the generic filter/fields/limit projection in ws-client.ts applies.
	'sch.manufacture.getBomFile': async (params) => {
		const file = await withExportTimeout(
			eda.sch_ManufactureData.getBomFile(
				params.fileName,
				'csv',
				params.template,
				params.filterOptions,
				params.statistics,
				params.property,
				params.columns,
			),
			'sch_ManufactureData.getBomFile',
		);
		if (!file) throw new Error('getBomFile returned no file');
		return csvToRows(await file.text());
	},

	'pcb.manufacture.getPickAndPlaceFile': async (params) => {
		const file = await eda.pcb_ManufactureData.getPickAndPlaceFile(
			params.fileName,
			params.fileType,
			params.unit,
		);
		return exportFile(file);
	},

	'pcb.manufacture.get3DFile': async (params) => {
		const file = await withExportTimeout(
			eda.pcb_ManufactureData.get3DFile(
				params.fileName,
				params.fileType,
				params.element,
				params.modelMode,
				params.autoGenerateModels,
			),
			'get3DFile',
		);
		return exportFile(file);
	},

	'pcb.manufacture.getPdfFile': async (params) => {
		const file = await withExportTimeout(
			eda.pcb_ManufactureData.getPdfFile(params.fileName),
			'getPdfFile',
		);
		return exportFile(file);
	},

	'pcb.manufacture.getNetlistFile': async (params) => {
		const file = await eda.pcb_ManufactureData.getNetlistFile(params.fileName, params.netlistType);
		return exportFile(file);
	},

	'pcb.manufacture.getDxfFile': async (params) => {
		const file = await eda.pcb_ManufactureData.getDxfFile(params.fileName, params.layers, params.objects);
		return exportFile(file);
	},

	'pcb.manufacture.getAltiumDesignerFile': async (params) => {
		const file = await eda.pcb_ManufactureData.getAltiumDesignerFile(params.fileName);
		return exportFile(file);
	},

	'pcb.manufacture.getPadsFile': async (params) => {
		const file = await eda.pcb_ManufactureData.getPadsFile(params.fileName);
		return exportFile(file);
	},

	'pcb.manufacture.getOpenDatabaseDoublePlusFile': async (params) => {
		// ODB++ layers are passed through as before (untested on 4.1; switch on
		// normalizeFabLayers(..., 'mirror') here if it turns out to need fileName).
		const layers = params.layers ?? (await defaultEnabledFabLayers('mirror'));
		const file = await eda.pcb_ManufactureData.getOpenDatabaseDoublePlusFile(
			params.fileName,
			params.unit,
			params.otherData,
			layers,
			params.objects,
		);
		return exportLayerFile(file, 'ODB++');
	},

	'pcb.manufacture.getIpcD356AFile': async (params) => {
		const file = await eda.pcb_ManufactureData.getIpcD356AFile(params.fileName);
		return exportFile(file);
	},

	'pcb.manufacture.getFlyingProbeTestFile': async (params) => {
		const file = await eda.pcb_ManufactureData.getFlyingProbeTestFile(params.fileName);
		return exportFile(file);
	},

	'pcb.manufacture.getTestPointFile': async (params) => {
		const file = await eda.pcb_ManufactureData.getTestPointFile(params.fileName, params.fileType);
		return exportFile(file);
	},

	// === Import ===

	'pcb.manufacture.importAutoRouteJson': async (params) => {
		const file = base64ToFile(params.data, params.fileName || 'autoroute.json');
		return eda.pcb_Document.importAutoRouteJsonFile(file);
	},

	'pcb.manufacture.importAutoLayoutJson': async (params) => {
		const file = base64ToFile(params.data, params.fileName || 'autolayout.json');
		return eda.pcb_Document.importAutoLayoutJsonFile(file);
	},

	// importAutoRouteSesFile exists at runtime (used by freerouting extension) but not in type definitions
	'pcb.manufacture.importAutoRouteSes': async (params) => {
		const file = base64ToFile(params.data, params.fileName || 'autoroute.ses');
		const doc = eda.pcb_Document as any;
		if (typeof doc.importAutoRouteSesFile !== 'function') {
			throw new Error('importAutoRouteSesFile API is not available in this version');
		}
		return doc.importAutoRouteSesFile(file);
	},
};
