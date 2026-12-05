import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { VideoItem } from '../types/gallery.ts';
import {
  isAllowedMediaDownloadUrl,
  parseAndValidateTikTokUrl,
} from '../utils/tiktokRules.ts';
import {
  COVERS_DIR,
  VIDEOS_DIR,
  findVideoByTikTokId,
  resolveConfinedFile,
  upsertDownloadedVideo,
} from './galleryStore.ts';

const MAX_VIDEO_BYTES = 85 * 1024 * 1024; // 85 MB cap
const MAX_COVER_BYTES = 10 * 1024 * 1024; // 10 MB cap
const MAX_REDIRECT_HOPS = 5;

interface TikWmApiResponse {
  code: number;
  msg?: string;
  data?: {
    id?: string;
    title?: string;
    duration?: number;
    play?: string;
    hdplay?: string;
    wmplay?: string;
    cover?: string;
    origin_cover?: string;
    play_count?: number;
    digg_count?: number;
    music_info?: {
      title?: string;
      author?: string;
    };
    author?: {
      unique_id?: string;
      nickname?: string;
    };
  };
}

/**
 * Fetches a media URL while manually validating every redirect hop against our strict CDN allowlist.
 */
async function safeFetchAllowedMedia(initialUrl: string, timeoutMs = 25000): Promise<Response> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    if (!isAllowedMediaDownloadUrl(currentUrl)) {
      throw new Error('כתובת המדיה החיצונית אינה ברשימת הדומיינים המורשים.');
    }

    const res = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Referer: 'https://www.tiktok.com/',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error('הפניית מדיה חסרה כתובת יעד.');
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    if (!res.ok) {
      throw new Error(`שגיאה בהורדת קובץ המדיה (קוד ${res.status}).`);
    }

    return res;
  }

  throw new Error('חריגה ממספר ההפניות המותר בעת הורדת הסרטון.');
}

async function streamResponseToFile(
  response: Response,
  destinationPath: string,
  maxBytes: number
): Promise<number> {
  if (!response.body) {
    throw new Error('גוף התגובה מהשרת ריק.');
  }

  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new Error('הקובץ גדול מהמגבלה המותרת (85MB).');
    }
  }

  const tempPath = `${destinationPath}.part_${Date.now()}`;
  const writeStream = fs.createWriteStream(tempPath);
  const nodeReadable = Readable.fromWeb(response.body as unknown as WebReadableStream);

  let writtenBytes = 0;

  try {
    for await (const chunk of nodeReadable) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      writtenBytes += buf.length;
      if (writtenBytes > maxBytes) {
        throw new Error('הקובץ חרג ממגבלת הגודל המותרת בעת ההורדה.');
      }
      if (!writeStream.write(buf)) {
        await new Promise<void>((resolve) => writeStream.once('drain', resolve));
      }
    }

    await new Promise<void>((resolve, reject) => {
      writeStream.end(() => resolve());
      writeStream.once('error', reject);
    });

    if (writtenBytes < 1024) {
      throw new Error('קובץ המדיה שהתקבל קטן מדי או פגום.');
    }

    await fsp.rename(tempPath, destinationPath);
    return writtenBytes;
  } catch (err) {
    writeStream.destroy();
    await fsp.unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

function resolveTikWmUrl(rawCandidate: string | undefined): string | null {
  if (!rawCandidate) return null;
  if (rawCandidate.startsWith('https://')) return rawCandidate;
  if (rawCandidate.startsWith('http://')) {
    return `https://${rawCandidate.slice('http://'.length)}`;
  }
  if (rawCandidate.startsWith('/')) {
    return `https://www.tikwm.com${rawCandidate}`;
  }
  return null;
}

export interface DownloadTikTokOptions {
  rawUrl: string;
  collectionId?: string;
  notes?: string;
}

export interface DownloadTikTokResult {
  item: VideoItem;
  alreadyExisted: boolean;
}

export async function downloadTikTokVideoToGallery(
  options: DownloadTikTokOptions
): Promise<DownloadTikTokResult> {
  const parsedCheck = parseAndValidateTikTokUrl(options.rawUrl);
  if (!parsedCheck.valid || !parsedCheck.normalizedUrl) {
    throw new Error(parsedCheck.error || 'כתובת טיקטוק לא תקינה.');
  }

  const normalizedUrl = parsedCheck.normalizedUrl;

  // Query TikWM resolution endpoint using strict hardcoded HTTPS origin + encoded query parameter
  const resolverEndpoint = new URL('https://www.tikwm.com/api/');
  resolverEndpoint.searchParams.set('url', normalizedUrl);
  resolverEndpoint.searchParams.set('hd', '1');

  let resolverJson: TikWmApiResponse;
  try {
    const apiRes = await fetch(resolverEndpoint.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; ReelsVault/1.0)',
      },
      signal: AbortSignal.timeout(18000),
    });

    if (!apiRes.ok) {
      throw new Error(`שירות החילוץ החזיר שגיאה (${apiRes.status}).`);
    }

    resolverJson = (await apiRes.json()) as TikWmApiResponse;
  } catch (err) {
    const detail = err instanceof Error ? err.message : '';
    throw new Error(
      `לא הצלחנו להתחבר לשירות ההורדה כרגע. נסה שוב בעוד מספר שניות. ${detail}`.trim()
    );
  }

  if (resolverJson.code !== 0 || !resolverJson.data) {
    throw new Error(
      'לא ניתן לחלץ סרטון מהקישור הזה. ודא שהסרטון ציבורי ושהקישור תקין.'
    );
  }

  const meta = resolverJson.data;
  const rawTikTokId = String(meta.id || Date.now()).replace(/[^0-9a-zA-Z_-]/g, '').slice(0, 40);
  if (!rawTikTokId) {
    throw new Error('לא נמצא מזהה סרטון תקין בקישור שהוזן.');
  }

  // Check if this TikTok video was already downloaded and still has its local MP4 file
  const existing = await findVideoByTikTokId(rawTikTokId);
  if (existing) {
    const existingMp4Path = resolveConfinedFile(VIDEOS_DIR, existing.id, '.mp4');
    if (fs.existsSync(existingMp4Path)) {
      return {
        item: existing,
        alreadyExisted: true,
      };
    }
  }

  const safeItemId = `tt_${rawTikTokId}`;
  const videoCandidates = [
    resolveTikWmUrl(meta.play),
    resolveTikWmUrl(meta.hdplay),
    resolveTikWmUrl(meta.wmplay),
  ].filter((u): u is string => Boolean(u));

  if (videoCandidates.length === 0) {
    throw new Error('לא נמצא קובץ וידאו להורדה עבור קישור זה (ייתכן שמדובר בפוסט תמונות בלבד).');
  }

  const destVideoPath = resolveConfinedFile(VIDEOS_DIR, safeItemId, '.mp4');
  let downloadedBytes = 0;
  let lastDownloadError: Error | null = null;

  for (const candidateUrl of videoCandidates) {
    try {
      const mediaRes = await safeFetchAllowedMedia(candidateUrl, 30000);
      downloadedBytes = await streamResponseToFile(mediaRes, destVideoPath, MAX_VIDEO_BYTES);
      if (downloadedBytes > 0) {
        break;
      }
    } catch (err) {
      lastDownloadError = err instanceof Error ? err : new Error('שגיאת הורדה');
    }
  }

  if (downloadedBytes === 0) {
    throw new Error(
      lastDownloadError?.message || 'הורדת קובץ הווידאו נכשלה. נסה קישור אחר.'
    );
  }

  // Download cover thumbnail (best-effort)
  const coverCandidates = [
    resolveTikWmUrl(meta.origin_cover),
    resolveTikWmUrl(meta.cover),
  ].filter((u): u is string => Boolean(u));

  const destCoverPath = resolveConfinedFile(COVERS_DIR, safeItemId, '.jpg');
  let hasLocalCover = false;

  for (const coverCandidate of coverCandidates) {
    try {
      const coverRes = await safeFetchAllowedMedia(coverCandidate, 12000);
      await streamResponseToFile(coverRes, destCoverPath, MAX_COVER_BYTES);
      hasLocalCover = true;
      break;
    } catch {
      // Continue to next cover candidate
    }
  }

  const authorHandle = (meta.author?.unique_id || 'tiktok_creator').replace(/^@/, '').slice(0, 60);
  const authorName = (meta.author?.nickname || authorHandle).slice(0, 80);
  const cleanTitle =
    (meta.title || '').trim().slice(0, 280) || `סרטון טיקטוק מאת @${authorHandle}`;
  const musicTitle = meta.music_info?.title
    ? `${meta.music_info.title}${meta.music_info.author ? ` — ${meta.music_info.author}` : ''}`.slice(
        0,
        140
      )
    : 'שמע מקורי';

  const newItem: VideoItem = {
    id: safeItemId,
    tiktokId: rawTikTokId,
    sourceUrl: normalizedUrl,
    title: cleanTitle,
    authorHandle,
    authorName,
    durationSec: Math.max(1, Math.round(Number(meta.duration) || 15)),
    fileSizeBytes: downloadedBytes,
    playCount: Math.max(0, Number(meta.play_count) || 0),
    likeCount: Math.max(0, Number(meta.digg_count) || 0),
    musicTitle,
    videoUrl: `/api/media/video/${safeItemId}`,
    coverUrl: hasLocalCover ? `/api/media/cover/${safeItemId}` : '',
    collectionId: options.collectionId?.trim() || 'inspiration',
    favorite: false,
    notes: (options.notes || '').trim().slice(0, 1000),
    createdAt: new Date().toISOString(),
  };

  await upsertDownloadedVideo(newItem);

  return {
    item: newItem,
    alreadyExisted: false,
  };
}
