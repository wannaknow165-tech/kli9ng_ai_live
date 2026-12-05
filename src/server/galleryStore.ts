import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { GalleryCollection, GalleryResponse, VideoItem } from '../types/gallery.ts';
import { isValidSafeId } from '../utils/tiktokRules.ts';

const ROOT_DIR = process.cwd();
export const STORAGE_DIR = path.resolve(ROOT_DIR, 'storage');
export const VIDEOS_DIR = path.resolve(STORAGE_DIR, 'videos');
export const COVERS_DIR = path.resolve(STORAGE_DIR, 'covers');
const DB_FILE = path.resolve(STORAGE_DIR, 'gallery.json');

interface PersistedGalleryData {
  schemaVersion?: number;
  collections: GalleryCollection[];
  videos: VideoItem[];
}

const GALLERY_SCHEMA_VERSION = 2;

/**
 * The 3 predefined categories defined by the user specification:
 * 1. החלפת דמות (replace)
 * 2. צירוף דמות (join)
 * 3. רכיבה על יצור או עצם (ride)
 */
export const PREDEFINED_CATEGORIES: GalleryCollection[] = [
  { id: 'replace', name: 'החלפת דמות' },
  { id: 'join', name: 'צירוף דמות' },
  { id: 'ride', name: 'רכיבה על יצור או עצם' },
];

const KNOWN_CATEGORY_BY_VIDEO_ID: Record<string, string> = {
  tt_7710208570800868626: 'replace',
  tt_7698944862556671239: 'replace',
  tt_7676745427953126664: 'ride',
  tt_7710413970569579809: 'join',
  tt_7694742247312510222: 'join',
};

const VALID_CATEGORY_IDS = new Set(PREDEFINED_CATEGORIES.map((c) => c.id));

export function resolveConfinedFile(
  baseDir: string,
  safeId: string,
  ext: '.mp4' | '.jpg'
): string {
  if (!isValidSafeId(safeId)) {
    throw new Error('מזהה קובץ לא תקין.');
  }
  const resolved = path.resolve(baseDir, `${safeId}${ext}`);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('נתיב קובץ חורג מתיקיית האחסון המורשית.');
  }
  return resolved;
}

let initPromise: Promise<void> | null = null;

export async function ensureGalleryInitialized(): Promise<void> {
  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    await fsp.mkdir(VIDEOS_DIR, { recursive: true });
    await fsp.mkdir(COVERS_DIR, { recursive: true });

    if (!fs.existsSync(DB_FILE)) {
      await saveRawData({
        schemaVersion: GALLERY_SCHEMA_VERSION,
        collections: PREDEFINED_CATEGORIES,
        videos: [],
      });
      return;
    }

    try {
      const parsed = JSON.parse(
        await fsp.readFile(DB_FILE, 'utf-8')
      ) as PersistedGalleryData;

      if (parsed.schemaVersion === GALLERY_SCHEMA_VERSION) {
        return;
      }

      const rawVideos = Array.isArray(parsed.videos) ? parsed.videos : [];
      const cleanedVideos: VideoItem[] = [];

      for (const video of rawVideos) {
        if (video.isSeed || video.id.startsWith('seed_')) {
          if (isValidSafeId(video.id)) {
            await fsp
              .unlink(resolveConfinedFile(VIDEOS_DIR, video.id, '.mp4'))
              .catch(() => undefined);
            await fsp
              .unlink(resolveConfinedFile(COVERS_DIR, video.id, '.jpg'))
              .catch(() => undefined);
          }
          continue;
        }

        const mappedCat =
          KNOWN_CATEGORY_BY_VIDEO_ID[video.id] ||
          (VALID_CATEGORY_IDS.has(video.collectionId) ? video.collectionId : 'replace');

        cleanedVideos.push({
          ...video,
          collectionId: mappedCat,
        });
      }

      await saveRawData({
        schemaVersion: GALLERY_SCHEMA_VERSION,
        collections: PREDEFINED_CATEGORIES,
        videos: cleanedVideos,
      });
    } catch {
      await saveRawData({
        schemaVersion: GALLERY_SCHEMA_VERSION,
        collections: PREDEFINED_CATEGORIES,
        videos: [],
      });
    }
  })();

  return initPromise;
}

async function readRawData(): Promise<PersistedGalleryData> {
  await ensureGalleryInitialized();
  try {
    const raw = await fsp.readFile(DB_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as PersistedGalleryData;
    return {
      schemaVersion: GALLERY_SCHEMA_VERSION,
      collections: PREDEFINED_CATEGORIES,
      videos: Array.isArray(parsed.videos) ? parsed.videos : [],
    };
  } catch {
    return {
      schemaVersion: GALLERY_SCHEMA_VERSION,
      collections: PREDEFINED_CATEGORIES,
      videos: [],
    };
  }
}

async function saveRawData(data: PersistedGalleryData): Promise<void> {
  const payload: PersistedGalleryData = {
    schemaVersion: GALLERY_SCHEMA_VERSION,
    collections: PREDEFINED_CATEGORIES,
    videos: data.videos,
  };
  const tempFile = `${DB_FILE}.tmp`;
  await fsp.writeFile(tempFile, JSON.stringify(payload, null, 2), 'utf-8');
  await fsp.rename(tempFile, DB_FILE);
}

export async function getGallerySnapshot(): Promise<GalleryResponse> {
  const data = await readRawData();
  const totalBytes = data.videos.reduce((sum, item) => sum + (item.fileSizeBytes || 0), 0);
  const favoritesCount = data.videos.filter((item) => item.favorite).length;

  return {
    videos: data.videos,
    collections: PREDEFINED_CATEGORIES,
    stats: {
      totalVideos: data.videos.length,
      totalBytes,
      favoritesCount,
    },
  };
}

export async function findVideoByTikTokId(
  tiktokId: string
): Promise<VideoItem | undefined> {
  const data = await readRawData();
  return data.videos.find((v) => v.tiktokId === tiktokId && !v.isSeed);
}

export async function getVideoById(id: string): Promise<VideoItem | undefined> {
  if (!isValidSafeId(id)) return undefined;
  const data = await readRawData();
  return data.videos.find((v) => v.id === id);
}

export async function upsertDownloadedVideo(item: VideoItem): Promise<VideoItem> {
  const data = await readRawData();
  const normalizedCategory = VALID_CATEGORY_IDS.has(item.collectionId)
    ? item.collectionId
    : KNOWN_CATEGORY_BY_VIDEO_ID[item.id] || 'replace';
  const normalizedItem: VideoItem = {
    ...item,
    collectionId: normalizedCategory,
  };

  const existingIdx = data.videos.findIndex((v) => v.id === normalizedItem.id);
  if (existingIdx >= 0) {
    data.videos[existingIdx] = normalizedItem;
  } else {
    data.videos.unshift(normalizedItem);
  }
  await saveRawData(data);
  return normalizedItem;
}

export async function updateVideoMetadata(
  id: string,
  patch: Partial<Pick<VideoItem, 'title' | 'collectionId' | 'favorite' | 'notes'>>
): Promise<VideoItem | null> {
  if (!isValidSafeId(id)) return null;
  const data = await readRawData();
  const target = data.videos.find((v) => v.id === id);
  if (!target) return null;

  if (typeof patch.title === 'string') {
    const cleanTitle = patch.title.trim().slice(0, 280);
    if (cleanTitle) target.title = cleanTitle;
  }
  if (typeof patch.collectionId === 'string' && VALID_CATEGORY_IDS.has(patch.collectionId)) {
    target.collectionId = patch.collectionId;
  }
  if (typeof patch.favorite === 'boolean') {
    target.favorite = patch.favorite;
  }
  if (typeof patch.notes === 'string') {
    target.notes = patch.notes.slice(0, 1000);
  }

  await saveRawData(data);
  return target;
}

export async function deleteVideoById(id: string): Promise<boolean> {
  if (!isValidSafeId(id)) return false;
  const data = await readRawData();
  const idx = data.videos.findIndex((v) => v.id === id);
  if (idx === -1) return false;

  data.videos.splice(idx, 1);
  await saveRawData(data);

  const videoPath = resolveConfinedFile(VIDEOS_DIR, id, '.mp4');
  const coverPath = resolveConfinedFile(COVERS_DIR, id, '.jpg');

  await fsp.unlink(videoPath).catch(() => undefined);
  await fsp.unlink(coverPath).catch(() => undefined);

  return true;
}

export async function createCollection(_name: string): Promise<GalleryCollection> {
  return PREDEFINED_CATEGORIES[0];
}

export async function removeCollection(_id: string): Promise<boolean> {
  return false;
}
