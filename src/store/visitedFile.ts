import { readTextFile, writeTextFile, mkdir, exists, rename } from "@tauri-apps/plugin-fs";
import { appDataDir } from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import type { HomePoint, RawTimelineImport, VisitedFile } from "../types";

const VISITED_URL = `${import.meta.env.BASE_URL}data/visited.json`;

let lastRead: string | undefined;
let saving = false;
export let fromCache = false;

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

let dataDirCache: string | null = null;
async function getDataDir(): Promise<string> {
  if (dataDirCache) return dataDirCache;
  dataDirCache = await invoke<string>("get_data_dir");
  return dataDirCache;
}

function sanitizeFilename(name: string): string {
  const base = name.replace(/^.*[\\/]/, "");
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_") || "import.json";
  return cleaned.endsWith(".json") ? cleaned : `${cleaned}.json`;
}

// A home pin is only kept if it's well-formed: numeric coords + a string label.
// Anything else (old files, hand-edits) is dropped, leaving `home` undefined.
function normalizeHome(home: unknown): HomePoint | undefined {
  if (!home || typeof home !== "object") return undefined;
  const h = home as Record<string, unknown>;
  if (typeof h.lat !== "number" || !Number.isFinite(h.lat)) return undefined;
  if (typeof h.lon !== "number" || !Number.isFinite(h.lon)) return undefined;
  return { lat: h.lat, lon: h.lon, label: typeof h.label === "string" ? h.label : "" };
}

function normalizeVisitedShape(data: Partial<VisitedFile>): VisitedFile {
  const home = normalizeHome(data.home);
  return {
    countries: Array.isArray(data.countries) ? data.countries : [],
    states: Array.isArray(data.states) ? data.states : [],
    cities: Array.isArray(data.cities) ? data.cities : [],
    ...(home ? { home } : {}),
    updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : 0,
  };
}

function parseSummary(text: string): VisitedFile {
  const data = JSON.parse(text);
  for (const key of ["countries", "states", "cities"]) {
    if (!Array.isArray(data?.[key]) || !data[key].every((id: unknown) => typeof id === "string")) {
      throw new Error("Invalid travel summary");
    }
  }
  return normalizeVisitedShape(data);
}

async function replaceFile(path: string, text: string) {
  const temp = path + ".tmp-" + crypto.randomUUID();
  await writeTextFile(temp, text);
  await rename(temp, path);
}

function confirmRestore(): Promise<boolean> {
  const dialog = document.createElement("dialog");
  dialog.innerHTML = `<form method="dialog">
    <p>Cannot read visited.json. Restore the previous saved version?</p>
    <button value="cancel">Cancel</button>
    <button value="restore">Restore backup</button>
  </form>`;
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === "restore");
    };
    dialog.showModal();
  });
}

export async function loadVisited(): Promise<VisitedFile> {
  if (isTauri()) {
    const dir = await getDataDir();
    const path = dir + "/visited.json";
    if (!(await exists(dir))) throw new Error("Footprint data folder missing. Check ~/Developer/Footprint.");
    try {
      const text = await readTextFile(path);
      const summary = parseSummary(text);
      lastRead = text;
      return summary;
    } catch {
      const backup = (await appDataDir()) + "/visited.backup.json";
      if (!(await exists(backup))) throw new Error("Cannot read visited.json. Restore it before editing.");
      const text = await readTextFile(backup);
      const summary = parseSummary(text);
      if (!(await confirmRestore())) {
        throw new Error("Restore cancelled. Editing paused.");
      }
      if (await exists(path)) {
        const original = await readTextFile(path);
        await replaceFile(backup + ".damaged-" + Date.now(), original);
      }
      await replaceFile(path, text);
      lastRead = text;
      return summary;
    }
  }

  const response = await fetch(VISITED_URL, { cache: "no-store" });
  if (!response.ok) throw new Error("Travel summary unavailable.");
  fromCache = response.headers.has("X-Footprint-Offline");
  return parseSummary(await response.text());
}

export async function saveVisited(merged: Omit<VisitedFile, "updatedAt">): Promise<VisitedFile> {
  if (!isTauri()) {
    throw new Error("Save is not supported in browser mode. Open the Footprint app to save changes.");
  }
  const payload: VisitedFile = {
    countries: Array.from(new Set(merged.countries)).sort(),
    states: Array.from(new Set(merged.states)).sort(),
    cities: Array.from(new Set(merged.cities)).sort(),
    ...(merged.home ? { home: merged.home } : {}),
    updatedAt: Date.now(),
  };
  if (saving) throw new Error("Another save is in progress. Try again.");
  saving = true;
  try {
    const path = (await getDataDir()) + "/visited.json";
    const previous = await readTextFile(path);
    if (previous !== lastRead) throw new Error("The file changed on disk. Reload before saving.");
    const storage = await appDataDir();
    await mkdir(storage, { recursive: true });
    await replaceFile(storage + "/visited.backup.json", previous);
    const text = JSON.stringify(payload, null, 2) + "\n";
    await replaceFile(path, text);
    lastRead = text;
    return payload;
  } finally {
    saving = false;
  }
}

export async function saveRawImport(filename: string, data: RawTimelineImport): Promise<void> {
  if (!isTauri()) {
    throw new Error("Raw import save is not supported in browser mode.");
  }
  const dir = await appDataDir();
  const rawDir = `${dir}/timeline-raw`;
  const safe = crypto.randomUUID() + "-" + sanitizeFilename(filename).slice(-160);
  await mkdir(rawDir, { recursive: true });
  await writeTextFile(`${rawDir}/${safe}`, JSON.stringify(data, null, 2) + "\n");
}

export function mergeVisited(
  base: VisitedFile,
  add: { countries?: Iterable<string>; states?: Iterable<string>; cities?: Iterable<string> },
): Omit<VisitedFile, "updatedAt"> {
  // Carry the existing home through — an import adds places, it must never wipe it.
  return {
    countries: Array.from(new Set([...base.countries, ...(add.countries ?? [])])).sort(),
    states: Array.from(new Set([...base.states, ...(add.states ?? [])])).sort(),
    cities: Array.from(new Set([...base.cities, ...(add.cities ?? [])])).sort(),
    ...(base.home ? { home: base.home } : {}),
  };
}
