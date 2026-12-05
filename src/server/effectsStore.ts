import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AdaptationMode,
  DetectedSceneTarget,
  EffectShotSegment,
  EffectTemplate,
  EffectsStudioSnapshot,
  LiveParticipant,
  MaskMarkerPoint,
  OverlayMaskSettings,
  ParticipantRoleAssignment,
  PipelineJob,
  PipelineStageId,
  SavedPersonalizedGift,
  SmartShotPlan,
} from '../types/effects.ts';
import {
  buildSmartShotPlan,
  detectSafeImageMime,
  detectSafeVideoMime,
  normalizeShotSegments,
  splitShotsForKlingLimit,
} from '../utils/effectRules.ts';
import { isValidSafeId } from '../utils/tiktokRules.ts';
import {
  generateCharacterRoleImageWithOpenAI,
  getEffectiveKlingMaxSec,
  getProvidersConfigurationStatus,
  pollKlingShotEditTask,
  submitKlingShotEditTask,
} from './aiProviders.ts';
import { STORAGE_DIR, VIDEOS_DIR, getVideoById } from './galleryStore.ts';
import { downloadTikTokVideoToGallery } from './tiktokDownloader.ts';
import {
  analyzeVideoCleanGiftBounds,
  assembleMultiShotEditedTimeline,
  extractReferenceFrame,
  inspectAndPrepareKlingSegment,
  prepareCleanTemplateMedia,
  renderTransparentAnimatedWebp,
} from './webpAlphaEngine.ts';
import {
  dispatchMp4ToLiveRtmpAndRecord,
  generatePlayerSpinningPreparingWebp,
  ingestExternalAvatarToPng,
  previewSmartOfferForPlayer,
  readPlayerLedgerState,
  recordPlayerOfferStarted,
  updatePlayerLedgerOnJobSettled,
} from './playerLedgerStore.ts';
import type { PlayerTrackingRecord, RtmpBroadcastRecord } from '../types/effects.ts';

const execFileAsync = promisify(execFile);

const ROOT_DIR = process.cwd();
export const EFFECTS_DIR = path.resolve(STORAGE_DIR, 'effects');
export const RAW_UPLOADS_DIR = path.resolve(EFFECTS_DIR, 'raw_uploads');
export const CLEAN_VIDEOS_DIR = path.resolve(EFFECTS_DIR, 'clean_videos');
export const PREPARED_SEGMENTS_DIR = path.resolve(EFFECTS_DIR, 'prepared_segments');
export const REF_FRAMES_DIR = path.resolve(EFFECTS_DIR, 'ref_frames');
export const AVATARS_DIR = path.resolve(EFFECTS_DIR, 'avatars');
export const CHARACTERS_DIR = path.resolve(EFFECTS_DIR, 'characters');
export const EDITED_VIDEOS_DIR = path.resolve(EFFECTS_DIR, 'edited_videos');
export const WEBP_OVERLAYS_DIR = path.resolve(EFFECTS_DIR, 'webp_overlays');
const WORK_TMP_DIR = path.resolve(EFFECTS_DIR, 'tmp');
const EFFECTS_DB_FILE = path.resolve(EFFECTS_DIR, 'effects_db.json');
const JOBS_DB_FILE = path.resolve(EFFECTS_DIR, 'jobs_db.json');

interface PersistedEffectsData {
  schemaVersion: number;
  templates: EffectTemplate[];
  participants: LiveParticipant[];
  personalizedGifts: SavedPersonalizedGift[];
}

const CURRENT_SCHEMA_VERSION = 3;
const jobsMap = new Map<string, PipelineJob>();

export function resolveEffectsFile(
  baseDir: string,
  safeId: string,
  ext: '.mp4' | '.jpg' | '.png' | '.webp'
): string {
  if (!isValidSafeId(safeId)) {
    throw new Error('מזהה משאב מתנה לא תקין.');
  }
  const resolved = path.resolve(baseDir, `${safeId}${ext}`);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('גישה לנתיב קובץ מחוץ לתיקייה המורשית נחסמה.');
  }
  return resolved;
}

async function prepareParticipantAvatarPng(params: {
  avatarOutPath: string;
  generatedAssetRelPath: string;
  fallbackBgHex: string;
  fallbackFgHex: string;
}): Promise<void> {
  if (fs.existsSync(params.avatarOutPath)) return;

  const assetAbsPath = path.resolve(ROOT_DIR, params.generatedAssetRelPath);
  if (fs.existsSync(assetAbsPath)) {
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      assetAbsPath,
      '-vf',
      'scale=512:512:force_original_aspect_ratio=increase,crop=512:512',
      '-frames:v',
      '1',
      params.avatarOutPath,
    ]);
    return;
  }

  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=0x${params.fallbackBgHex}:s=256x256:d=1,drawbox=x=88:y=52:w=80:h=84:color=0x${params.fallbackFgHex}:t=fill,drawbox=x=56:y=152:w=144:h=104:color=0x${params.fallbackFgHex}:t=fill`,
    '-frames:v',
    '1',
    params.avatarOutPath,
  ]);
}

async function resolveTikTokGiftVideoPath(
  knownGalleryId: string,
  tiktokShortUrl: string
): Promise<string> {
  const existingPath = path.resolve(VIDEOS_DIR, `${knownGalleryId}.mp4`);
  if (fs.existsSync(existingPath)) {
    return existingPath;
  }
  const downloaded = await downloadTikTokVideoToGallery({
    rawUrl: tiktokShortUrl,
    collectionId: 'replace',
  });
  return path.resolve(VIDEOS_DIR, `${downloaded.item.id}.mp4`);
}

function resolveRawVideoPathForTemplate(tpl: EffectTemplate): string | null {
  if (tpl.sourceOrigin === 'uploaded_video') {
    const uploadedPath = resolveEffectsFile(RAW_UPLOADS_DIR, tpl.id, '.mp4');
    if (fs.existsSync(uploadedPath)) return uploadedPath;
  }
  if (tpl.sourceOrigin === 'attached_m4v') {
    const cleanRel = tpl.rawSourceUrl.replace(/^\/+/, '');
    const abs = path.resolve(ROOT_DIR, 'public', cleanRel.replace(/^public\//, ''));
    if (abs.startsWith(path.resolve(ROOT_DIR, 'public') + path.sep) && fs.existsSync(abs)) {
      return abs;
    }
  }
  // Check known TikTok gift mapping or gallery match
  const knownUrlMap: Record<string, string> = {
    'https://vt.tiktok.com/ZSstNm9mM/': 'tt_7710208570800868626',
    'https://vt.tiktok.com/ZSstNPeS8/': 'tt_7698944862556671239',
    'https://vt.tiktok.com/ZSstNyjxt/': 'tt_7676745427953126664',
    'https://vt.tiktok.com/ZSstLp1J4/': 'tt_7710413970569579809',
    'https://vt.tiktok.com/ZSstLGMu1/': 'tt_7694742247312510222',
  };
  const mappedId = knownUrlMap[tpl.rawSourceUrl];
  if (mappedId) {
    const p = path.resolve(VIDEOS_DIR, `${mappedId}.mp4`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

interface InitialGiftSpec {
  id: string;
  name: string;
  giftGroup: EffectTemplate['giftGroup'];
  knownGalleryId: string;
  tiktokUrl: string;
  trimStartSec: number;
  trimEndSec: number;
  cropTopPercent: number;
  referenceTimestampSec: number;
  colorTolerance: number;
  defaultInstructions: Record<AdaptationMode, string>;
  detectedTargets: DetectedSceneTarget[];
  shots: EffectShotSegment[];
  overlayElements: string[];
}

const INITIAL_IMPORTED_GIFTS: InitialGiftSpec[] = [
  {
    id: 'gift_1_sea_titan',
    name: 'מתנה 1: גאות אל הים — פוסידון והקלשון',
    giftGroup: 'primary_gift',
    knownGalleryId: 'tt_7710208570800868626',
    tiktokUrl: 'https://vt.tiktok.com/ZSstNm9mM/',
    trimStartSec: 1.8,
    trimEndSec: 7.2,
    cropTopPercent: 0,
    referenceTimestampSec: 2.2,
    colorTolerance: 32,
    defaultInstructions: {
      replace:
        'החלף את אל הים עם הקלשון במשתתף. כשהוא מרים את הקלשון מעל הגלים, שגם המשתתף ירים אותו באותו תזמון.',
      join:
        'כשאל הים מזנק מתוך המים, צרף את המשתתף מימין על פני הגלים בשריון מים זהוב תואם.',
      ride:
        'הושב את המשתתף ברכיבה על נחשול הענק והמנטה המעופפת לצד אל הים והתאם את תנועת הגוף לגלים.',
    },
    detectedTargets: [
      {
        id: 't_poseidon',
        label: 'אל הים עם הקלשון והגלימה',
        kind: 'character',
        shotId: 'g1_s2',
        x: 0.54,
        y: 0.49,
        width: 0.58,
        height: 0.78,
        recommendedMode: 'replace',
        motionSummary: 'עלייה מהמים, הנפת קלשון וריחוף מעל הגלים',
      },
      {
        id: 't_wave_crest',
        label: 'רכס הגל והמנטה המעופפת',
        kind: 'creature',
        shotId: 'g1_s2',
        x: 0.74,
        y: 0.58,
        width: 0.34,
        height: 0.3,
        recommendedMode: 'ride',
        motionSummary: 'גלישה מהירה ימינה מעל פני האוקיינוס',
      },
    ],
    shots: [
      {
        id: 'g1_s1',
        label: 'פתיח התפרצות הקלשון (מועתק מהמקור)',
        startSec: 0,
        endSec: 0.9,
        hasCharacter: false,
      },
      {
        id: 'g1_s2',
        label: 'אל הים מניף את הקלשון מעל הגלים',
        startSec: 0.9,
        endSec: 3.9,
        hasCharacter: true,
        referenceTimestampSec: 2.2,
      },
      {
        id: 'g1_s3',
        label: 'סיום שונית אלמוגים וגלים (מועתק מהמקור)',
        startSec: 3.9,
        endSec: 5.4,
        hasCharacter: false,
      },
    ],
    overlayElements: ['דמות אל הים', 'כתר ושיער', 'שריון וגלימה', 'קלשון זוהר', 'נתזי מים והילה'],
  },
  {
    id: 'gift_2_fair_king',
    name: 'מתנה 2: המלך הלוחם והדרקון הסגול',
    giftGroup: 'primary_gift',
    knownGalleryId: 'tt_7698944862556671239',
    tiktokUrl: 'https://vt.tiktok.com/ZSstNPeS8/',
    trimStartSec: 1.8,
    trimEndSec: 7.5,
    cropTopPercent: 0,
    referenceTimestampSec: 4.2,
    colorTolerance: 30,
    defaultInstructions: {
      replace:
        'החלף את המלך הלוחם עם הגלימה במשתתף. כשהוא מרים את החרב מול הדרקון הסגול, שגם המשתתף ירים אותה.',
      join:
        'כשהמלך ניצב מול הדרקון הסגול, צרף את המשתתף משמאל כלוחם נוסף עם שריון וגלימה.',
      ride:
        'הושב את המשתתף ברכיבה על גב הדרקון הסגול והתאם את תנועת הגוף והגלימה למעוף שלו.',
    },
    detectedTargets: [
      {
        id: 't_king',
        label: 'המלך הלוחם בשריון עם החרב הזוהרת',
        kind: 'character',
        shotId: 'g2_s2',
        x: 0.5,
        y: 0.5,
        width: 0.58,
        height: 0.78,
        recommendedMode: 'replace',
        motionSummary: 'עמידת קרב והנפת חרב סגולה זוהרת',
      },
      {
        id: 't_purple_dragon',
        label: 'הדרקון הסגול המשוריין',
        kind: 'creature',
        shotId: 'g2_s1',
        x: 0.52,
        y: 0.46,
        width: 0.68,
        height: 0.56,
        recommendedMode: 'ride',
        motionSummary: 'זינוק הדרקון הסגול עם ברקים ועשן',
      },
    ],
    shots: [
      {
        id: 'g2_s1',
        label: 'התפרצות אנרגיה והסתערות הדרקון הסגול',
        startSec: 0,
        endSec: 2.8,
        hasCharacter: true,
        referenceTimestampSec: 2.1,
      },
      {
        id: 'g2_s2',
        label: 'המלך הלוחם מרים את החרב הזוהרת',
        startSec: 2.8,
        endSec: 5.7,
        hasCharacter: true,
        referenceTimestampSec: 4.2,
      },
    ],
    overlayElements: ['המלך הלוחם', 'גלימה ושריון', 'חרב סגולה זוהרת', 'הדרקון הסגול', 'ברקים ועשן'],
  },
  {
    id: 'gift_3_snow_wolf',
    name: 'מתנה 3: מלכת השלג וחיית הקרח הלבנה',
    giftGroup: 'primary_gift',
    knownGalleryId: 'tt_7676745427953126664',
    tiktokUrl: 'https://vt.tiktok.com/ZSstNyjxt/',
    trimStartSec: 3.2,
    trimEndSec: 12.8,
    cropTopPercent: 0,
    referenceTimestampSec: 4.8,
    colorTolerance: 31,
    defaultInstructions: {
      replace:
        'החלף את מלכת השלג בגלימת הפרווה הלבנה במשתתפת לאורך סיבוב השוט בארמון הקרח.',
      join:
        'כשחיית השלג הלבנה שואגת ונעצרת בשלג, צרף את המשתתף משמאל ותן לו לעמוד לצדה.',
      ride:
        'הושב את המשתתפת על חיית השלג הלבנה. כשהיא פונה בשלג, הגוף וגלימת הפרווה פונים איתה.',
    },
    detectedTargets: [
      {
        id: 't_snow_lady',
        label: 'מלכת השלג בגלימת פרווה לבנה',
        kind: 'character',
        shotId: 'g3_s2',
        x: 0.5,
        y: 0.5,
        width: 0.58,
        height: 0.78,
        recommendedMode: 'replace',
        motionSummary: 'סיבוב מלכותי בגלימת פרווה לבנה עם פתיתי שלג',
      },
      {
        id: 't_snow_wolf',
        label: 'חיית השלג הלבנה הענקית',
        kind: 'creature',
        shotId: 'g3_s1',
        x: 0.5,
        y: 0.56,
        width: 0.52,
        height: 0.56,
        recommendedMode: 'ride',
        motionSummary: 'ריצה ושאגה בשלג מול כס הקרח והירח המלא',
      },
    ],
    shots: [
      {
        id: 'g3_s1',
        label: 'כס הקרח ושאגת חיית השלג הלבנה',
        startSec: 0,
        endSec: 4.2,
        hasCharacter: true,
        referenceTimestampSec: 3.6,
      },
      {
        id: 'g3_s2',
        label: 'מלכת השלג בגלימת פרווה לבנה על מדרגות הקרח',
        startSec: 4.2,
        endSec: 9.6,
        hasCharacter: true,
        referenceTimestampSec: 4.8,
      },
    ],
    overlayElements: ['מלכת השלג', 'שיער ופרווה לבנה', 'חיית השלג הלבנה', 'פתיתי שלג והילת ירח'],
  },
  {
    id: 'join_ex_1_whale',
    name: 'דוגמה 1 (צירוף דמויות): לווייתן המעמקים הזוהר',
    giftGroup: 'join_example',
    knownGalleryId: 'tt_7710413970569579809',
    tiktokUrl: 'https://vt.tiktok.com/ZSstLp1J4/',
    trimStartSec: 0.3,
    trimEndSec: 12.2,
    cropTopPercent: 44,
    referenceTimestampSec: 6.7,
    colorTolerance: 33,
    defaultInstructions: {
      join:
        'כשהלווייתן הזוהר מרחף מעל פני האוקיינוס והאיים, צרף את המשתתפים משני צידי הסצנה על המים המוארים.',
      ride:
        'הושב את המשתתף ברכיבה על גב הלווייתן הזוהר בזמן המעוף מעל הגלים.',
      replace:
        'החלף את הדמות המרכזית בסצנת הלווייתן הזוהר במשתתף.',
    },
    detectedTargets: [
      {
        id: 't_whale',
        label: 'הלווייתן הזוהר מעל איי האוקיינוס',
        kind: 'creature',
        shotId: 'jx1_s1',
        x: 0.52,
        y: 0.46,
        width: 0.68,
        height: 0.44,
        recommendedMode: 'join',
        motionSummary: 'שחייה ומעוף קשתי עם שובל כוכבים ומים זוהרים',
      },
      {
        id: 't_water_left',
        label: 'משטח המים הזוהר משמאל ללווייתן',
        kind: 'open_spot',
        shotId: 'jx1_s1',
        x: 0.25,
        y: 0.68,
        width: 0.28,
        height: 0.42,
        recommendedMode: 'join',
        motionSummary: 'עמידה יציבה על פני המים המוארים לצד הלווייתן',
      },
    ],
    shots: [
      {
        id: 'jx1_s1',
        label: 'מעוף הלווייתן הזוהר ושובל האור מעל המים',
        startSec: 0,
        endSec: 11.9,
        hasCharacter: true,
        referenceTimestampSec: 6.7,
      },
    ],
    overlayElements: ['הלווייתן הזוהר', 'דמויות המשתתפים המצורפות', 'נתזי מים זוהרים', 'ניצוצות אור'],
  },
  {
    id: 'join_ex_2_white_creature',
    name: 'דוגמה 2 (צירוף דמויות): היצור הלבן בשלג',
    giftGroup: 'join_example',
    knownGalleryId: 'tt_7694742247312510222',
    tiktokUrl: 'https://vt.tiktok.com/ZSstLGMu1/',
    trimStartSec: 10.4,
    trimEndSec: 17.4,
    cropTopPercent: 52,
    referenceTimestampSec: 3.6,
    colorTolerance: 31,
    defaultInstructions: {
      join:
        'כשהיצור הלבן נעצר בשלג, צרף את המשתתף משמאל ותן לו לעצור לידו.',
      ride:
        'הושב את המשתתף ברכיבה על גב היצור הלבן הפרוותי בזמן הריצה בשלג.',
      replace:
        'החלף את היצור הלבן בשלג בדמות המשתתף בחליפת שלג פרוותית.',
    },
    detectedTargets: [
      {
        id: 't_white_creature',
        label: 'היצור הלבן הפרוותי בשלג',
        kind: 'creature',
        shotId: 'jx2_s1',
        x: 0.54,
        y: 0.56,
        width: 0.48,
        height: 0.66,
        recommendedMode: 'join',
        motionSummary: 'ריצה קדימה בשלג ועצירה מול המצלמה',
      },
      {
        id: 't_snow_left_spot',
        label: 'השביל המושלג משמאל ליצור הלבן',
        kind: 'open_spot',
        shotId: 'jx2_s1',
        x: 0.24,
        y: 0.58,
        width: 0.3,
        height: 0.56,
        recommendedMode: 'join',
        motionSummary: 'כניסה משמאל ועצירה מסונכרנת לצד היצור הלבן',
      },
    ],
    shots: [
      {
        id: 'jx2_s1',
        label: 'היצור הלבן רץ ונעצר בשלג',
        startSec: 0,
        endSec: 7.0,
        hasCharacter: true,
        referenceTimestampSec: 3.6,
      },
    ],
    overlayElements: ['היצור הלבן הפרוותי', 'דמות המשתתף המצורפת', 'פרווה ופתיתי שלג', 'אדי קור'],
  },
];

let effectsInitPromise: Promise<void> | null = null;

export async function ensureEffectsInitialized(): Promise<void> {
  if (effectsInitPromise) return effectsInitPromise;

  effectsInitPromise = (async () => {
    await Promise.all([
      fsp.mkdir(RAW_UPLOADS_DIR, { recursive: true }),
      fsp.mkdir(CLEAN_VIDEOS_DIR, { recursive: true }),
      fsp.mkdir(PREPARED_SEGMENTS_DIR, { recursive: true }),
      fsp.mkdir(REF_FRAMES_DIR, { recursive: true }),
      fsp.mkdir(AVATARS_DIR, { recursive: true }),
      fsp.mkdir(CHARACTERS_DIR, { recursive: true }),
      fsp.mkdir(EDITED_VIDEOS_DIR, { recursive: true }),
      fsp.mkdir(WEBP_OVERLAYS_DIR, { recursive: true }),
      fsp.mkdir(WORK_TMP_DIR, { recursive: true }),
    ]);

    // Load persisted jobs from disk so reloads/restarts never lose Kling task_ids or saved stage files
    await loadPersistedJobsFromDisk();

    if (fs.existsSync(EFFECTS_DB_FILE)) {
      try {
        const raw = JSON.parse(await fsp.readFile(EFFECTS_DB_FILE, 'utf-8')) as PersistedEffectsData;
        if (raw.schemaVersion === CURRENT_SCHEMA_VERSION && Array.isArray(raw.templates) && raw.templates.length >= 3) {
          resumeRunningJobsOnBoot();
          return;
        }
      } catch {
        // Rebuild cleanly if schema outdated
      }
    }

    // 1. Seed Live Room Participants with realistic studio portraits served via Live Avatar API
    const participantDefs = [
      {
        id: 'part_noa',
        name: 'נועה כהן',
        handle: 'noa.live',
        asset: 'src/assets/images/avatar_noa_live_1796434055846.jpg',
        bg: '18181B',
        fg: 'E11D48',
      },
      {
        id: 'part_ido',
        name: 'עידו לוי',
        handle: 'ido_streams',
        asset: 'src/assets/images/avatar_ido_live_1796434056590.jpg',
        bg: '0F172A',
        fg: '38BDF8',
      },
      {
        id: 'part_maya',
        name: 'מאיה מזרחי',
        handle: 'maya.vfx',
        asset: 'src/assets/images/avatar_maya_live_1796434057576.jpg',
        bg: '1E1B4B',
        fg: 'A78BFA',
      },
      {
        id: 'part_daniel',
        name: 'דניאל אברהם',
        handle: 'daniel_show',
        asset: 'src/assets/images/avatar_daniel_live_1796434058517.jpg',
        bg: '064E3B',
        fg: '34D399',
      },
    ];

    const participants: LiveParticipant[] = [];
    for (const p of participantDefs) {
      const avPath = resolveEffectsFile(AVATARS_DIR, p.id, '.png');
      await prepareParticipantAvatarPng({
        avatarOutPath: avPath,
        generatedAssetRelPath: p.asset,
        fallbackBgHex: p.bg,
        fallbackFgHex: p.fg,
      });
      participants.push({
        id: p.id,
        name: p.name,
        handle: p.handle,
        avatarUrl: `/api/live/participants/${p.id}/avatar`,
        joinedAt: new Date().toISOString(),
      });
    }

    // 2. Import & extract clean 720x1280 H.264 base videos + transparent WebP previews for all 5 TikTok sources
    const templates: EffectTemplate[] = [];

    for (const spec of INITIAL_IMPORTED_GIFTS) {
      const rawVideoPath = await resolveTikTokGiftVideoPath(
        spec.knownGalleryId,
        spec.tiktokUrl
      );
      const cleanPath = resolveEffectsFile(CLEAN_VIDEOS_DIR, spec.id, '.mp4');
      const refPath = resolveEffectsFile(REF_FRAMES_DIR, spec.id, '.jpg');
      const webpPreviewPath = resolveEffectsFile(
        WEBP_OVERLAYS_DIR,
        `preview_${spec.id}`,
        '.webp'
      );

      const prep = await prepareCleanTemplateMedia({
        inputVideoPath: rawVideoPath,
        cleanVideoOutPath: cleanPath,
        referenceFrameOutPath: refPath,
        trimStartSec: spec.trimStartSec,
        trimEndSec: spec.trimEndSec,
        cropTopPercent: spec.cropTopPercent,
        cropBottomPercent: 0,
        referenceTimestampSec: spec.referenceTimestampSec,
      });

      const maskSettings: OverlayMaskSettings = {
        colorTolerance: spec.colorTolerance,
        featherPx: 1,
        stageAnchorX: 0.5,
        stageAnchorY: 0.52,
        stageScalePercent: 95,
        markers: [],
      };

      await renderTransparentAnimatedWebp({
        inputVideoPath: cleanPath,
        outputWebpPath: webpPreviewPath,
        maskSettings,
        maxDurationSec: Math.min(5.5, prep.durationSec),
      });

      const normalizedShots = normalizeShotSegments(spec.shots, prep.durationSec);

      templates.push({
        id: spec.id,
        name: spec.name,
        giftGroup: spec.giftGroup,
        sourceOrigin: 'tiktok_link',
        rawSourceUrl: spec.tiktokUrl,
        rawDurationSec: prep.rawDurationSec,
        cleanVideoUrl: `/api/effects/media/clean/${spec.id}`,
        referenceFrameUrl: `/api/effects/media/ref/${spec.id}`,
        previewWebpUrl: `/api/effects/media/webp/preview_${spec.id}`,
        durationSec: prep.durationSec,
        width: prep.width,
        height: prep.height,
        trimStartSec: spec.trimStartSec,
        trimEndSec: spec.trimEndSec,
        cropTopPercent: spec.cropTopPercent,
        cropBottomPercent: 0,
        referenceTimestampSec: spec.referenceTimestampSec,
        defaultInstructions: spec.defaultInstructions,
        detectedTargets: spec.detectedTargets,
        shots: normalizedShots,
        overlayElements: spec.overlayElements,
        maskSettings,
        createdAt: new Date().toISOString(),
      });
    }

    // Strict honesty: personalizedGifts starts empty until real OpenAI -> Kling -> WebP completes!
    await saveEffectsData({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      templates,
      participants,
      personalizedGifts: [],
    });

    resumeRunningJobsOnBoot();
  })();

  return effectsInitPromise;
}

async function loadPersistedJobsFromDisk(): Promise<void> {
  if (!fs.existsSync(JOBS_DB_FILE)) return;
  try {
    const parsed = JSON.parse(await fsp.readFile(JOBS_DB_FILE, 'utf-8')) as PipelineJob[];
    if (Array.isArray(parsed)) {
      for (const j of parsed) {
        if (j && typeof j.id === 'string') {
          jobsMap.set(j.id, j);
        }
      }
    }
  } catch {
    // Ignore malformed jobs cache
  }
}

async function persistJobsToDisk(): Promise<void> {
  const all = Array.from(jobsMap.values()).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
  const tmp = `${JOBS_DB_FILE}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(all, null, 2), 'utf-8');
  await fsp.rename(tmp, JOBS_DB_FILE);
}

function resumeRunningJobsOnBoot(): void {
  for (const job of jobsMap.values()) {
    if (job.status === 'running') {
      // Resume background pipeline from saved stage/task_ids!
      const fallbackBase = process.env.APP_URL?.trim() || 'http://localhost:3000';
      void executePipelineJob(job.id, fallbackBase);
    }
  }
}

async function readEffectsData(): Promise<PersistedEffectsData> {
  await ensureEffectsInitialized();
  try {
    const raw = await fsp.readFile(EFFECTS_DB_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as PersistedEffectsData;
    return {
      schemaVersion: parsed.schemaVersion || CURRENT_SCHEMA_VERSION,
      templates: Array.isArray(parsed.templates) ? parsed.templates : [],
      participants: Array.isArray(parsed.participants) ? parsed.participants : [],
      personalizedGifts: Array.isArray(parsed.personalizedGifts)
        ? parsed.personalizedGifts.filter((g) => {
            // Double-verify on read: only readyForLive if the final .webp file genuinely exists on disk!
            if (!isValidSafeId(g.id)) return false;
            const webpPath = path.resolve(WEBP_OVERLAYS_DIR, `${g.id}.webp`);
            return fs.existsSync(webpPath);
          })
        : [],
    };
  } catch {
    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      templates: [],
      participants: [],
      personalizedGifts: [],
    };
  }
}

async function saveEffectsData(data: PersistedEffectsData): Promise<void> {
  const tmp = `${EFFECTS_DB_FILE}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8');
  await fsp.rename(tmp, EFFECTS_DB_FILE);
}

export async function getLiveParticipantsList(): Promise<LiveParticipant[]> {
  const data = await readEffectsData();
  return data.participants;
}

export async function getEffectsStudioSnapshot(): Promise<EffectsStudioSnapshot> {
  const data = await readEffectsData();
  const ledgerState = await readPlayerLedgerState(data.participants);
  const jobs = Array.from(jobsMap.values()).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );
  return {
    templates: data.templates,
    participants: data.participants,
    personalizedGifts: data.personalizedGifts,
    jobs,
    providers: getProvidersConfigurationStatus(),
    playerLedger: ledgerState.playerLedger,
    rtmpBroadcasts: ledgerState.rtmpBroadcasts,
  };
}

export interface CreateTemplateFromSourceInput {
  name: string;
  category?: AdaptationMode;
  tiktokUrl?: string;
  galleryVideoId?: string;
  uploadedVideoDataUrl?: string;
  trimStartSec?: number;
  trimEndSec?: number;
  cropTopPercent?: number;
  cropBottomPercent?: number;
  referenceTimestampSec?: number;
  overlayElements?: string[];
}

/**
 * Creates a new Gift Template from:
 * 1. A TikTok URL (using existing TikTok downloader)
 * 2. A manually uploaded MP4/MOV video file (`uploadedVideoDataUrl`)
 * 3. An existing Gallery Video
 * Automatically scans the full video duration to isolate the clean gift animation when bounds are omitted.
 */
export async function createEffectTemplateFromVideoSource(
  input: CreateTemplateFromSourceInput
): Promise<EffectTemplate> {
  const tplId = `gift_${Date.now().toString(36)}`;
  let sourceVideoPath = '';
  let rawSourceUrl = '';
  let sourceOrigin: EffectTemplate['sourceOrigin'] = 'tiktok_link';
  let fallbackName = input.name.trim();

  if (input.uploadedVideoDataUrl?.trim()) {
    const match = input.uploadedVideoDataUrl.match(
      /^data:video\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/
    );
    if (!match) {
      throw new Error('פורמט קובץ הווידאו אינו תקין. נא להעלות קובץ MP4 או MOV.');
    }
    const rawBuf = Buffer.from(match[1], 'base64');
    if (rawBuf.length > 45 * 1024 * 1024) {
      throw new Error('קובץ הווידאו גדול מדי (מקסימום 45MB).');
    }
    if (!detectSafeVideoMime(rawBuf)) {
      throw new Error('קובץ הווידאו לא זוהה כקובץ MP4/MOV תקין.');
    }
    const savedRaw = resolveEffectsFile(RAW_UPLOADS_DIR, tplId, '.mp4');
    await fsp.writeFile(savedRaw, rawBuf);
    sourceVideoPath = savedRaw;
    rawSourceUrl = `uploaded://${tplId}.mp4`;
    sourceOrigin = 'uploaded_video';
    if (!fallbackName) fallbackName = 'מתנה מהעלאה ידנית';
  } else if (input.tiktokUrl?.trim()) {
    const safeCategory: AdaptationMode =
      input.category === 'join' || input.category === 'ride' ? input.category : 'replace';
    const dl = await downloadTikTokVideoToGallery({
      rawUrl: input.tiktokUrl.trim(),
      collectionId: safeCategory,
    });
    sourceVideoPath = path.resolve(VIDEOS_DIR, `${dl.item.id}.mp4`);
    rawSourceUrl = dl.item.sourceUrl;
    sourceOrigin = 'tiktok_link';
    if (!fallbackName) fallbackName = dl.item.title.slice(0, 55);
  } else if (input.galleryVideoId?.trim()) {
    const vid = await getVideoById(input.galleryVideoId.trim());
    if (!vid) {
      throw new Error('הסרטון שנבחר מהגלריה לא נמצא.');
    }
    sourceVideoPath = path.resolve(VIDEOS_DIR, `${vid.id}.mp4`);
    rawSourceUrl = vid.sourceUrl;
    sourceOrigin = 'tiktok_link';
    if (!fallbackName) fallbackName = vid.title.slice(0, 55);
  } else {
    throw new Error('יש להזין קישור טיקטוק, להעלות קובץ וידאו או לבחור סרטון מהגלריה.');
  }

  if (!fs.existsSync(sourceVideoPath)) {
    throw new Error('קובץ הווידאו המקורי אינו קיים באחסון השרת.');
  }

  // Scan full video duration to detect clean full-screen gift animation bounds automatically
  const autoBounds = await analyzeVideoCleanGiftBounds(sourceVideoPath);

  const trimStartSec =
    typeof input.trimStartSec === 'number' && input.trimStartSec >= 0
      ? input.trimStartSec
      : autoBounds.suggestedStartSec;
  const trimEndSec =
    typeof input.trimEndSec === 'number' && input.trimEndSec > trimStartSec
      ? input.trimEndSec
      : autoBounds.suggestedEndSec;
  const cropTopPercent =
    typeof input.cropTopPercent === 'number' && input.cropTopPercent >= 0
      ? Math.min(55, input.cropTopPercent)
      : autoBounds.suggestedCropTopPercent;
  const cropBottomPercent = Math.max(0, Math.min(45, Number(input.cropBottomPercent) || 0));
  const referenceTimestampSec =
    typeof input.referenceTimestampSec === 'number' && input.referenceTimestampSec >= 0
      ? input.referenceTimestampSec
      : autoBounds.suggestedRefTimestampSec;

  const cleanPath = resolveEffectsFile(CLEAN_VIDEOS_DIR, tplId, '.mp4');
  const refPath = resolveEffectsFile(REF_FRAMES_DIR, tplId, '.jpg');
  const webpPreviewPath = resolveEffectsFile(WEBP_OVERLAYS_DIR, `preview_${tplId}`, '.webp');

  const prep = await prepareCleanTemplateMedia({
    inputVideoPath: sourceVideoPath,
    cleanVideoOutPath: cleanPath,
    referenceFrameOutPath: refPath,
    trimStartSec,
    trimEndSec,
    cropTopPercent,
    cropBottomPercent,
    referenceTimestampSec,
  });

  const maskSettings: OverlayMaskSettings = {
    colorTolerance: 32,
    featherPx: 1,
    stageAnchorX: 0.5,
    stageAnchorY: 0.52,
    stageScalePercent: 95,
    markers: [],
  };

  await renderTransparentAnimatedWebp({
    inputVideoPath: cleanPath,
    outputWebpPath: webpPreviewPath,
    maskSettings,
    maxDurationSec: Math.min(6, prep.durationSec),
  });

  const shotId = `${tplId}_s1`;
  const detectedMain: DetectedSceneTarget = {
    ...prep.autoTarget,
    shotId,
  };
  const detectedSide: DetectedSceneTarget = {
    id: `${tplId}_side`,
    label: 'מיקום פנוי לצד הדמות בשוט',
    kind: 'open_spot',
    shotId,
    x: detectedMain.x > 0.5 ? 0.26 : 0.74,
    y: Math.min(0.7, detectedMain.y + 0.06),
    width: 0.3,
    height: 0.55,
    recommendedMode: 'join',
    motionSummary: 'כניסה מסונכרנת לצד ההתרחשות המרכזית',
  };

  const chosenCategory: AdaptationMode =
    input.category === 'join' || input.category === 'ride' ? input.category : 'replace';

  const newTemplate: EffectTemplate = {
    id: tplId,
    name: fallbackName || 'מתנה מותאמת חדשה',
    category: chosenCategory,
    giftGroup: 'custom_gift',
    sourceOrigin,
    rawSourceUrl,
    rawDurationSec: prep.rawDurationSec,
    cleanVideoUrl: `/api/effects/media/clean/${tplId}?v=${Date.now()}`,
    referenceFrameUrl: `/api/effects/media/ref/${tplId}?v=${Date.now()}`,
    previewWebpUrl: `/api/effects/media/webp/preview_${tplId}?v=${Date.now()}`,
    durationSec: prep.durationSec,
    width: prep.width,
    height: prep.height,
    trimStartSec,
    trimEndSec: Number((trimStartSec + prep.durationSec).toFixed(2)),
    cropTopPercent,
    cropBottomPercent,
    referenceTimestampSec,
    defaultInstructions: {
      replace: 'החלף את הדמות הראשית בשוט במשתתף ושמור על אותה תנועה ותזמון.',
      join: 'צרף את המשתתף משמאל לצד הדמות הקיימת בשוט והתאם את קצב התנועה.',
      ride: 'הושב את המשתתף ברכיבה על היצור או העצם המרכזי והתאם את תנועת הגוף למצלמה.',
    },
    detectedTargets: [detectedMain, detectedSide],
    shots: [
      {
        id: shotId,
        label: 'שוט מתנה מרכזי',
        startSec: 0,
        endSec: prep.durationSec,
        hasCharacter: true,
        referenceTimestampSec,
      },
    ],
    overlayElements:
      input.overlayElements && input.overlayElements.length > 0
        ? input.overlayElements
        : ['הדמות הראשית', 'שיער ומתאר ראש', 'לבוש וגלימה', 'אפקטים סביב הדמות'],
    maskSettings,
    createdAt: new Date().toISOString(),
  };

  const data = await readEffectsData();
  data.templates.unshift(newTemplate);
  await saveEffectsData(data);
  return newTemplate;
}

export interface UpdateTemplatePatch {
  name?: string;
  trimStartSec?: number;
  trimEndSec?: number;
  cropTopPercent?: number;
  cropBottomPercent?: number;
  referenceTimestampSec?: number;
  defaultInstructions?: Partial<Record<AdaptationMode, string>>;
  detectedTargets?: DetectedSceneTarget[];
  shots?: EffectShotSegment[];
  overlayElements?: string[];
  maskSettings?: OverlayMaskSettings;
  rebuildPreviewWebp?: boolean;
}

export async function updateEffectTemplate(
  id: string,
  patch: UpdateTemplatePatch
): Promise<EffectTemplate | null> {
  if (!isValidSafeId(id)) return null;
  const data = await readEffectsData();
  const tpl = data.templates.find((t) => t.id === id);
  if (!tpl) return null;

  if (typeof patch.name === 'string' && patch.name.trim()) {
    tpl.name = patch.name.trim().slice(0, 80);
  }

  if (patch.defaultInstructions) {
    tpl.defaultInstructions = {
      replace:
        typeof patch.defaultInstructions.replace === 'string'
          ? patch.defaultInstructions.replace.slice(0, 300)
          : tpl.defaultInstructions.replace,
      join:
        typeof patch.defaultInstructions.join === 'string'
          ? patch.defaultInstructions.join.slice(0, 300)
          : tpl.defaultInstructions.join,
      ride:
        typeof patch.defaultInstructions.ride === 'string'
          ? patch.defaultInstructions.ride.slice(0, 300)
          : tpl.defaultInstructions.ride,
    };
  }

  const cleanPath = resolveEffectsFile(CLEAN_VIDEOS_DIR, tpl.id, '.mp4');
  const refPath = resolveEffectsFile(REF_FRAMES_DIR, tpl.id, '.jpg');

  // Re-cut clean 720x1280 video from raw source if operator changed start/end trim or crop
  const trimChanged =
    (typeof patch.trimStartSec === 'number' &&
      Math.abs(patch.trimStartSec - tpl.trimStartSec) > 0.04) ||
    (typeof patch.trimEndSec === 'number' &&
      Math.abs(patch.trimEndSec - tpl.trimEndSec) > 0.04) ||
    (typeof patch.cropTopPercent === 'number' &&
      patch.cropTopPercent !== tpl.cropTopPercent) ||
    (typeof patch.cropBottomPercent === 'number' &&
      patch.cropBottomPercent !== tpl.cropBottomPercent);

  if (trimChanged) {
    const rawPath = resolveRawVideoPathForTemplate(tpl);
    if (rawPath && fs.existsSync(rawPath)) {
      const nextStart =
        typeof patch.trimStartSec === 'number' ? Math.max(0, patch.trimStartSec) : tpl.trimStartSec;
      const nextEnd =
        typeof patch.trimEndSec === 'number'
          ? Math.max(nextStart + 0.5, patch.trimEndSec)
          : tpl.trimEndSec;
      const nextCropTop =
        typeof patch.cropTopPercent === 'number'
          ? Math.max(0, Math.min(55, patch.cropTopPercent))
          : tpl.cropTopPercent;
      const nextCropBot =
        typeof patch.cropBottomPercent === 'number'
          ? Math.max(0, Math.min(45, patch.cropBottomPercent))
          : tpl.cropBottomPercent;
      const nextRef =
        typeof patch.referenceTimestampSec === 'number'
          ? patch.referenceTimestampSec
          : Math.min(tpl.referenceTimestampSec, nextEnd - nextStart - 0.2);

      const prep = await prepareCleanTemplateMedia({
        inputVideoPath: rawPath,
        cleanVideoOutPath: cleanPath,
        referenceFrameOutPath: refPath,
        trimStartSec: nextStart,
        trimEndSec: nextEnd,
        cropTopPercent: nextCropTop,
        cropBottomPercent: nextCropBot,
        referenceTimestampSec: Math.max(0, nextRef),
      });

      tpl.trimStartSec = nextStart;
      tpl.trimEndSec = nextEnd;
      tpl.cropTopPercent = nextCropTop;
      tpl.cropBottomPercent = nextCropBot;
      tpl.durationSec = prep.durationSec;
      tpl.width = prep.width;
      tpl.height = prep.height;
      tpl.cleanVideoUrl = `/api/effects/media/clean/${tpl.id}?v=${Date.now()}`;
      tpl.referenceFrameUrl = `/api/effects/media/ref/${tpl.id}?v=${Date.now()}`;
    }
  } else if (
    typeof patch.referenceTimestampSec === 'number' &&
    Number.isFinite(patch.referenceTimestampSec)
  ) {
    tpl.referenceTimestampSec = Math.max(
      0,
      Math.min(Math.max(0, tpl.durationSec - 0.1), patch.referenceTimestampSec)
    );
    if (fs.existsSync(cleanPath)) {
      await extractReferenceFrame(cleanPath, refPath, tpl.referenceTimestampSec);
      tpl.referenceFrameUrl = `/api/effects/media/ref/${tpl.id}?v=${Date.now()}`;
    }
  }

  if (Array.isArray(patch.detectedTargets) && patch.detectedTargets.length > 0) {
    tpl.detectedTargets = patch.detectedTargets.slice(0, 8);
  }

  if (Array.isArray(patch.shots)) {
    tpl.shots = normalizeShotSegments(patch.shots, tpl.durationSec);
  }

  if (Array.isArray(patch.overlayElements)) {
    tpl.overlayElements = patch.overlayElements
      .map((el) => String(el).trim().slice(0, 50))
      .filter(Boolean)
      .slice(0, 14);
  }

  if (patch.maskSettings) {
    const cleanMarkers: MaskMarkerPoint[] = Array.isArray(patch.maskSettings.markers)
      ? patch.maskSettings.markers.slice(0, 24).map((m, idx) => ({
          id: m.id || `mk_${idx}`,
          x: Math.max(0, Math.min(1, Number(m.x) || 0.5)),
          y: Math.max(0, Math.min(1, Number(m.y) || 0.5)),
          kind: m.kind === 'exclude' ? 'exclude' : 'include',
        }))
      : tpl.maskSettings.markers || [];

    tpl.maskSettings = {
      colorTolerance: Math.max(
        14,
        Math.min(80, Number(patch.maskSettings.colorTolerance) || 32)
      ),
      featherPx: Math.max(0, Math.min(3, Math.round(Number(patch.maskSettings.featherPx) ?? 1))),
      stageAnchorX: Math.max(0.1, Math.min(0.9, Number(patch.maskSettings.stageAnchorX) || 0.5)),
      stageAnchorY: Math.max(0.1, Math.min(0.9, Number(patch.maskSettings.stageAnchorY) || 0.52)),
      stageScalePercent: Math.max(
        50,
        Math.min(130, Number(patch.maskSettings.stageScalePercent) || 95)
      ),
      markers: cleanMarkers,
    };
  }

  if ((patch.rebuildPreviewWebp || trimChanged) && fs.existsSync(cleanPath)) {
    const webpPreviewPath = resolveEffectsFile(
      WEBP_OVERLAYS_DIR,
      `preview_${tpl.id}`,
      '.webp'
    );
    await renderTransparentAnimatedWebp({
      inputVideoPath: cleanPath,
      outputWebpPath: webpPreviewPath,
      maskSettings: tpl.maskSettings,
      maxDurationSec: Math.min(6.0, tpl.durationSec),
    });
    tpl.previewWebpUrl = `/api/effects/media/webp/preview_${tpl.id}?v=${Date.now()}`;
  }

  await saveEffectsData(data);
  return tpl;
}

export async function uploadManualParticipantPhoto(params: {
  name: string;
  dataUrl: string;
}): Promise<LiveParticipant> {
  const match = params.dataUrl.match(
    /^data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/
  );
  if (!match) {
    throw new Error('פורמט התמונה אינו תקין. נא להעלות קובץ PNG, JPG או WebP.');
  }

  const rawBuf = Buffer.from(match[1], 'base64');
  if (rawBuf.length > 8 * 1024 * 1024) {
    throw new Error('התמונה גדולה מדי (מקסימום 8MB).');
  }

  const detectedMime = detectSafeImageMime(rawBuf);
  if (!detectedMime) {
    throw new Error('קובץ התמונה לא זוהה כתמונת PNG/JPG/WebP תקינה.');
  }

  const partId = `manual_${Date.now().toString(36)}`;
  const tempExt =
    detectedMime === 'image/png'
      ? '.png'
      : detectedMime === 'image/webp'
      ? '.webp'
      : '.jpg';
  const tempIn = path.resolve(WORK_TMP_DIR, `${partId}_in${tempExt}`);
  const finalPng = resolveEffectsFile(AVATARS_DIR, partId, '.png');

  try {
    await fsp.writeFile(tempIn, rawBuf);
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      tempIn,
      '-vf',
      'scale=512:512:force_original_aspect_ratio=increase,crop=512:512',
      '-frames:v',
      '1',
      finalPng,
    ]);
  } finally {
    await fsp.unlink(tempIn).catch(() => undefined);
  }

  const cleanName = params.name.trim().slice(0, 50) || 'משתתף ידני';
  const participant: LiveParticipant = {
    id: partId,
    name: cleanName,
    handle: 'manual_upload',
    avatarUrl: `/api/live/participants/${partId}/avatar`,
    isManualUpload: true,
    joinedAt: new Date().toISOString(),
  };

  const data = await readEffectsData();
  data.participants.unshift(participant);
  await saveEffectsData(data);
  return participant;
}

export function getJobById(jobId: string): PipelineJob | null {
  return jobsMap.get(jobId) || null;
}

export function resolveParticipantAvatarFile(participantId: string): string | null {
  if (!isValidSafeId(participantId)) return null;
  const pngPath = resolveEffectsFile(AVATARS_DIR, participantId, '.png');
  if (fs.existsSync(pngPath)) return pngPath;
  const jpgPath = resolveEffectsFile(AVATARS_DIR, participantId, '.jpg');
  if (fs.existsSync(jpgPath)) return jpgPath;
  return null;
}

export interface StartPersonalizedGiftJobParams {
  giftId: string;
  primaryParticipantId: string;
  roleAssignments?: ParticipantRoleAssignment[];
  adaptationMode: AdaptationMode;
  operatorInstruction: string;
  controlMode: 'auto' | 'manual';
  manualPlanOverride?: Partial<SmartShotPlan>;
  preparingWebpUrl?: string;
  autoPushRtmp?: boolean;
  publicBaseUrl: string;
}

/**
 * Starts the 5-stage Personalized Gift pipeline:
 * 1. מכין קטע (`preparing_segment`)
 * 2. יוצר דמות ב־OpenAI (`creating_character_openai`) — pauses for approval in manual mode!
 * 3. עורך ב־Kling (`editing_kling`)
 * 4. מייצא WebP שקוף (`exporting_webp`)
 * 5. מוכן ללייב (`ready_for_live`) — marked ONLY when final .webp exists & plays
 */
export async function startPersonalizedGiftJob(
  params: StartPersonalizedGiftJobParams
): Promise<PipelineJob> {
  const data = await readEffectsData();
  const template = data.templates.find((t) => t.id === params.giftId);
  if (!template) {
    throw new Error('המתנה שנבחרה לא נמצאה.');
  }

  const primaryParticipant = data.participants.find(
    (p) => p.id === params.primaryParticipantId
  );
  if (!primaryParticipant) {
    throw new Error('המשתתף שנבחר לא נמצא.');
  }

  const autoPlan = buildSmartShotPlan({
    template,
    mode: params.adaptationMode,
    instruction:
      params.operatorInstruction.trim() ||
      template.defaultInstructions[params.adaptationMode],
    preferredTargetId: params.manualPlanOverride?.targetId,
  });

  const mergedPlan: SmartShotPlan = {
    ...autoPlan,
    ...(params.manualPlanOverride
      ? {
          targetId: params.manualPlanOverride.targetId || autoPlan.targetId,
          shotId: params.manualPlanOverride.shotId || autoPlan.shotId,
          enterSec:
            typeof params.manualPlanOverride.enterSec === 'number'
              ? params.manualPlanOverride.enterSec
              : autoPlan.enterSec,
          exitSec:
            typeof params.manualPlanOverride.exitSec === 'number'
              ? params.manualPlanOverride.exitSec
              : autoPlan.exitSec,
          positionX:
            typeof params.manualPlanOverride.positionX === 'number'
              ? params.manualPlanOverride.positionX
              : autoPlan.positionX,
          positionY:
            typeof params.manualPlanOverride.positionY === 'number'
              ? params.manualPlanOverride.positionY
              : autoPlan.positionY,
          scalePercent:
            typeof params.manualPlanOverride.scalePercent === 'number'
              ? params.manualPlanOverride.scalePercent
              : autoPlan.scalePercent,
          gazeDirection:
            params.manualPlanOverride.gazeDirection || autoPlan.gazeDirection,
          layerOrder: params.manualPlanOverride.layerOrder || autoPlan.layerOrder,
        }
      : {}),
  };

  const validAssignments: ParticipantRoleAssignment[] =
    Array.isArray(params.roleAssignments) && params.roleAssignments.length > 0
      ? params.roleAssignments.filter(
          (r) =>
            isValidSafeId(r.participantId) &&
            data.participants.some((p) => p.id === r.participantId)
        )
      : [
          {
            participantId: primaryParticipant.id,
            roleLabel:
              params.adaptationMode === 'ride'
                ? 'רוכב ראשי'
                : params.adaptationMode === 'join'
                ? 'משתתף מצורף 1'
                : 'הדמות הראשית',
            positionX: mergedPlan.positionX,
            positionY: mergedPlan.positionY,
            enterSec: mergedPlan.enterSec,
            exitSec: mergedPlan.exitSec,
          },
        ];

  const jobId = `job_${Date.now().toString(36)}`;
  const nowIso = new Date().toISOString();

  const job: PipelineJob = {
    id: jobId,
    giftId: template.id,
    primaryParticipantId: primaryParticipant.id,
    roleAssignments: validAssignments,
    adaptationMode: params.adaptationMode,
    operatorInstruction:
      params.operatorInstruction.trim() ||
      template.defaultInstructions[params.adaptationMode],
    controlMode: params.controlMode === 'manual' ? 'manual' : 'auto',
    shotPlan: mergedPlan,
    stage: 'preparing_segment',
    status: 'running',
    klingTaskIds: {},
    savedPreparedSegmentPaths: {},
    savedEditedShotPaths: {},
    preparingWebpUrl: params.preparingWebpUrl,
    autoPushRtmp: Boolean(params.autoPushRtmp),
    rtmpStatus: params.autoPushRtmp ? 'queued' : 'idle',
    stepLog: 'מכין ומאמת קטע וידאו נקי (720×1280 H.264, עד 15 שניות)...',
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  jobsMap.set(jobId, job);
  await persistJobsToDisk();

  void executePipelineJob(jobId, params.publicBaseUrl);
  return job;
}

/**
 * Resumes a manual-mode job after the operator inspects OpenAI's generated character image
 * and clicks "אשר והמשך".
 */
export async function approveJobCharacterAndContinue(
  jobId: string,
  publicBaseUrl: string
): Promise<PipelineJob> {
  const job = jobsMap.get(jobId);
  if (!job) {
    throw new Error('המשימה המבוקשת לא נמצאה.');
  }
  if (!job.savedCharacterImagePath || !fs.existsSync(job.savedCharacterImagePath)) {
    throw new Error('תמונת הדמות מ־OpenAI טרם נשמרה בשרת.');
  }

  job.status = 'running';
  job.stage = 'editing_kling';
  job.failedStage = undefined;
  job.errorMessage = undefined;
  job.stepLog = 'תמונת הדמות אושרה — שולח את הקטע הנקי ותמונת הדמות ל־Kling...';
  job.updatedAt = new Date().toISOString();
  await persistJobsToDisk();

  void executePipelineJob(jobId, publicBaseUrl, { skipCharacterApprovalGate: true });
  return job;
}

/**
 * Retries a failed job from the exact stage that failed (`failedStage`), reusing all already-saved
 * files from previous stages (`savedPreparedSegmentPaths`, `savedCharacterImagePath`, `savedEditedShotPaths`),
 * or regenerates OpenAI's character image when `regenerateCharacter` is true.
 */
export async function retryFailedPipelineJob(
  jobId: string,
  publicBaseUrl: string,
  opts?: { regenerateCharacter?: boolean }
): Promise<PipelineJob> {
  const job = jobsMap.get(jobId);
  if (!job) {
    throw new Error('המשימה המבוקשת לא נמצאה.');
  }

  if (opts?.regenerateCharacter && job.savedCharacterImagePath) {
    await fsp.unlink(job.savedCharacterImagePath).catch(() => undefined);
    job.savedCharacterImagePath = undefined;
    job.characterImageUrl = undefined;
    job.stage = 'creating_character_openai';
  } else if (job.failedStage) {
    job.stage = job.failedStage;
  }

  job.status = 'running';
  job.failedStage = undefined;
  job.errorMessage = undefined;
  job.stepLog = 'מחדש את השלב מהקבצים שכבר נשמרו בשרת...';
  job.updatedAt = new Date().toISOString();
  await persistJobsToDisk();

  void executePipelineJob(jobId, publicBaseUrl, {
    skipCharacterApprovalGate: !opts?.regenerateCharacter && job.controlMode === 'manual' && Boolean(job.savedCharacterImagePath),
  });
  return job;
}

async function executePipelineJob(
  jobId: string,
  publicBaseUrl: string,
  opts?: { skipCharacterApprovalGate?: boolean }
): Promise<void> {
  const job = jobsMap.get(jobId);
  if (!job) return;

  let activeStage: PipelineStageId = job.stage;

  try {
    const data = await readEffectsData();
    const template = data.templates.find((t) => t.id === job.giftId);
    if (!template) throw new Error('תבנית המתנה לא נמצאה.');

    const cleanVideoPath = resolveEffectsFile(CLEAN_VIDEOS_DIR, template.id, '.mp4');
    if (!fs.existsSync(cleanVideoPath)) {
      throw new Error('קובץ הווידאו הנקי של המתנה אינו קיים בשרת.');
    }

    const participantSuffix = job.roleAssignments
      .map((r) => r.participantId)
      .join('_')
      .slice(0, 28);
    const giftArtifactId = `pg_${job.giftId}_${job.adaptationMode}_${participantSuffix}`
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 62);

    const maxKlingSec = getEffectiveKlingMaxSec();
    const boundedShots = splitShotsForKlingLimit(
      template.shots,
      template.durationSec,
      maxKlingSec
    );
    const participantShots = boundedShots.filter((s) => s.hasCharacter);
    if (participantShots.length === 0 && boundedShots.length > 0) {
      boundedShots[0].hasCharacter = true;
      participantShots.push(boundedShots[0]);
    }

    // =========================================================================
    // STAGE 1: מכין קטע (`preparing_segment`) — <= 15s cap + 720x1280 H.264 ffprobe check
    // =========================================================================
    activeStage = 'preparing_segment';
    job.stage = 'preparing_segment';
    job.updatedAt = new Date().toISOString();
    await persistJobsToDisk();

    for (const shot of participantShots) {
      const segSafeId = `${job.id}_${shot.id}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 62);
      const existingSegPath = job.savedPreparedSegmentPaths[shot.id];
      if (existingSegPath && fs.existsSync(existingSegPath) && job.encodedSpec) {
        continue;
      }

      const segOutPath = resolveEffectsFile(PREPARED_SEGMENTS_DIR, segSafeId, '.mp4');
      const spec = await inspectAndPrepareKlingSegment({
        inputCleanVideoPath: cleanVideoPath,
        outputSegmentMp4Path: segOutPath,
        startSec: shot.startSec,
        endSec: shot.endSec,
        maxAllowedSec: maxKlingSec,
        segmentsCount: participantShots.length,
      });

      job.savedPreparedSegmentPaths[shot.id] = segOutPath;
      job.encodedSpec = spec;
    }

    // Extract exact shot-specific reference frame so OpenAI sees the exact target shot angle
    const shotRefSafeId = `shotref_${job.id}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    const shotRefFramePath = resolveEffectsFile(REF_FRAMES_DIR, shotRefSafeId, '.jpg');
    if (!fs.existsSync(shotRefFramePath)) {
      await extractReferenceFrame(
        cleanVideoPath,
        shotRefFramePath,
        job.shotPlan.referenceTimestampSec
      );
    }

    // =========================================================================
    // STAGE 2: יוצר דמות ב־OpenAI (`creating_character_openai`) — MANDATORY
    // =========================================================================
    activeStage = 'creating_character_openai';
    job.stage = 'creating_character_openai';
    job.stepLog = 'שולח אווטאר משתתף + פריים ייחוס + הנחיית תפקיד ל־OpenAI ליצירת הדמות...';
    job.updatedAt = new Date().toISOString();
    await persistJobsToDisk();

    const charSafeId = `char_${job.id}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    const charPngPath =
      job.savedCharacterImagePath && fs.existsSync(job.savedCharacterImagePath)
        ? job.savedCharacterImagePath
        : resolveEffectsFile(CHARACTERS_DIR, charSafeId, '.png');

    if (!fs.existsSync(charPngPath)) {
      const avatarPaths: string[] = [];
      const roleSummaries: string[] = [];
      for (const assign of job.roleAssignments) {
        const pObj = data.participants.find((p) => p.id === assign.participantId);
        const avFile = resolveParticipantAvatarFile(assign.participantId);
        if (!avFile || !pObj) {
          throw new Error('קובץ האווטאר של המשתתף חסר בשרת.');
        }
        avatarPaths.push(avFile);
        roleSummaries.push(`${pObj.name} (${assign.roleLabel})`);
      }

      await generateCharacterRoleImageWithOpenAI({
        participantImagePaths: avatarPaths,
        referenceFramePath: shotRefFramePath,
        template,
        shotPlan: job.shotPlan,
        adaptationMode: job.adaptationMode,
        operatorInstruction: job.operatorInstruction,
        roleSummary: roleSummaries.join(', '),
        outputPngPath: charPngPath,
      });
    }

    job.savedCharacterImagePath = charPngPath;
    job.characterImageUrl = `/api/effects/media/character/${path.basename(charPngPath, '.png')}?v=${Date.now()}`;
    job.updatedAt = new Date().toISOString();

    // In Manual Mode, pause right after OpenAI creates the character image for "אשר והמשך" / "צור מחדש"
    if (job.controlMode === 'manual' && !opts?.skipCharacterApprovalGate) {
      job.status = 'awaiting_character_approval';
      job.stepLog =
        'תמונת הדמות נוצרה ב־OpenAI — בדוק את התוצאה ולחץ ״אשר והמשך״ לשליחה ל־Kling (או ״צור מחדש״).';
      await persistJobsToDisk();
      return;
    }

    // =========================================================================
    // STAGE 3: עורך ב־Kling (`editing_kling`) — reuses SAME OpenAI character image across shots
    // =========================================================================
    activeStage = 'editing_kling';
    job.stage = 'editing_kling';
    job.stepLog = `שולח קטע וידאו מוכן (${job.encodedSpec?.width || 720}×${job.encodedSpec?.height || 1280}, ≤${maxKlingSec}s) ותמונת דמות מ־OpenAI ל־Kling...`;
    job.updatedAt = new Date().toISOString();
    await persistJobsToDisk();

    for (const shot of participantShots) {
      const existingEdited = job.savedEditedShotPaths[shot.id];
      if (existingEdited && fs.existsSync(existingEdited)) {
        continue;
      }

      const segPath = job.savedPreparedSegmentPaths[shot.id];
      const segId = path.basename(segPath, '.mp4');
      const segPublicUrl = `${publicBaseUrl.replace(/\/+$/, '')}/api/effects/media/segment/${segId}`;

      let taskId = job.klingTaskIds[shot.id];
      if (!taskId) {
        taskId = await submitKlingShotEditTask({
          segmentVideoPublicUrl: segPublicUrl,
          segmentSpec: job.encodedSpec!,
          characterImageLocalPath: charPngPath,
          template,
          shotPlan: job.shotPlan,
          shotLabel: shot.label,
        });
        job.klingTaskIds[shot.id] = taskId;
        job.stepLog = `משימת Kling פעילה (${taskId}) עבור ״${shot.label}״ — ממתין לסיום העריכה...`;
        job.updatedAt = new Date().toISOString();
        await persistJobsToDisk();
      }

      const editedShotSafeId = `ed_${job.id}_${shot.id}`
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 62);
      const editedShotPath = resolveEffectsFile(
        EDITED_VIDEOS_DIR,
        editedShotSafeId,
        '.mp4'
      );

      await pollKlingShotEditTask({
        taskId,
        outputEditedMp4Path: editedShotPath,
      });

      job.savedEditedShotPaths[shot.id] = editedShotPath;
      job.updatedAt = new Date().toISOString();
      await persistJobsToDisk();
    }

    const finalEditedTimelinePath = resolveEffectsFile(
      EDITED_VIDEOS_DIR,
      giftArtifactId,
      '.mp4'
    );

    await assembleMultiShotEditedTimeline({
      cleanTemplateVideoPath: cleanVideoPath,
      orderedShots: boundedShots,
      editedShotPaths: job.savedEditedShotPaths,
      durationSec: template.durationSec,
      outputPath: finalEditedTimelinePath,
      workDir: WORK_TMP_DIR,
    });

    job.editedVideoUrl = `/api/effects/media/edited/${giftArtifactId}?v=${Date.now()}`;

    // =========================================================================
    // STAGE 4: מייצא WebP שקוף (`exporting_webp`)
    // =========================================================================
    activeStage = 'exporting_webp';
    job.stage = 'exporting_webp';
    job.stepLog = 'מייצא קובץ WebP מונפש ושקוף עם שימור שיער, גלימה, עשן וחללים פנימיים...';
    job.updatedAt = new Date().toISOString();
    await persistJobsToDisk();

    const finalWebpPath = resolveEffectsFile(
      WEBP_OVERLAYS_DIR,
      giftArtifactId,
      '.webp'
    );

    const webpReport = await renderTransparentAnimatedWebp({
      inputVideoPath: finalEditedTimelinePath,
      outputWebpPath: finalWebpPath,
      maskSettings: template.maskSettings,
      maxDurationSec: template.durationSec,
    });

    if (!fs.existsSync(finalWebpPath) || !webpReport.isWebp || !webpReport.hasAlphaChannel) {
      throw new Error('אימות קובץ ה־WebP המונפש והשקוף נכשל.');
    }

    // Also copy OpenAI character image under giftArtifactId for stable URL
    const stableCharPath = resolveEffectsFile(CHARACTERS_DIR, giftArtifactId, '.png');
    if (charPngPath !== stableCharPath) {
      await fsp.copyFile(charPngPath, stableCharPath);
    }

    // =========================================================================
    // STAGE 5: מוכן ללייב (`ready_for_live`) — ONLY NOW marked readyForLive: true
    // =========================================================================
    const freshData = await readEffectsData();
    const assignedParticipants = job.roleAssignments
      .map((r) => freshData.participants.find((p) => p.id === r.participantId))
      .filter((p): p is LiveParticipant => Boolean(p));
    const leadParticipant =
      assignedParticipants[0] ||
      freshData.participants.find((p) => p.id === job.primaryParticipantId)!;

    const savedGift: SavedPersonalizedGift = {
      id: giftArtifactId,
      giftId: template.id,
      giftName: template.name,
      participantIds: assignedParticipants.map((p) => p.id),
      primaryParticipantId: leadParticipant.id,
      participantSummary: assignedParticipants.map((p) => p.name).join(' + '),
      participantAvatarUrl: leadParticipant.avatarUrl,
      adaptationMode: job.adaptationMode,
      operatorInstruction: job.operatorInstruction,
      characterImageUrl: `/api/effects/media/character/${giftArtifactId}?v=${Date.now()}`,
      editedVideoUrl: `/api/effects/media/edited/${giftArtifactId}?v=${Date.now()}`,
      webpOverlayUrl: `/api/effects/media/webp/${giftArtifactId}?v=${Date.now()}`,
      transparencyReport: webpReport,
      stageAnchorX: template.maskSettings.stageAnchorX,
      stageAnchorY: template.maskSettings.stageAnchorY,
      stageScalePercent: template.maskSettings.stageScalePercent,
      readyForLive: true,
      createdAt: new Date().toISOString(),
    };

    const existingIdx = freshData.personalizedGifts.findIndex(
      (g) => g.id === giftArtifactId
    );
    if (existingIdx >= 0) {
      freshData.personalizedGifts[existingIdx] = savedGift;
    } else {
      freshData.personalizedGifts.unshift(savedGift);
    }
    await saveEffectsData(freshData);

    job.stage = 'ready_for_live';
    job.status = 'completed';
    job.webpOverlayUrl = savedGift.webpOverlayUrl;
    job.personalizedGiftId = savedGift.id;
    job.stepLog = 'המתנה האישית מוכנה ללייב — קובץ WebP מונפש ושקוף נשמר להפעלה מיידית!';
    job.updatedAt = new Date().toISOString();
    await persistJobsToDisk();

    await updatePlayerLedgerOnJobSettled({
      playerId: leadParticipant.id,
      jobId: job.id,
      giftId: template.id,
      finalWebpUrl: savedGift.webpOverlayUrl,
      rtmpStatus: job.autoPushRtmp ? 'streaming' : 'idle',
    });

    if (job.autoPushRtmp) {
      job.rtmpStatus = 'streaming';
      await persistJobsToDisk();
      const rtmpRecord = await dispatchMp4ToLiveRtmpAndRecord({
        videoFilePath: finalEditedTimelinePath,
        giftId: template.id,
        giftName: template.name,
        jobId: job.id,
        playerId: leadParticipant.id,
        playerName: leadParticipant.name,
      });
      job.rtmpStatus = rtmpRecord.status;
      job.stepLog = rtmpRecord.message;
      job.updatedAt = new Date().toISOString();
      await persistJobsToDisk();
    }
  } catch (err) {
    job.status = 'failed';
    job.failedStage = activeStage;
    job.errorMessage =
      err instanceof Error ? err.message : 'שגיאה במהלך הפקת המתנה האישית.';
    job.stepLog = job.errorMessage;
    job.updatedAt = new Date().toISOString();
    await persistJobsToDisk();

    await updatePlayerLedgerOnJobSettled({
      playerId: job.primaryParticipantId,
      jobId: job.id,
      giftId: job.giftId,
      failed: true,
    }).catch(() => undefined);
  }
}

export interface TriggerLivePlayerApiInput {
  participantId?: string;
  playerId?: string;
  playerName?: string;
  playerHandle?: string;
  avatarUrl?: string;
  avatarDataUrl?: string;
  category?: AdaptationMode;
  giftId?: string;
  operatorInstruction?: string;
  autoPushRtmp?: boolean;
  publicBaseUrl: string;
}

export interface TriggerLivePlayerApiResult {
  job: PipelineJob;
  player: LiveParticipant;
  ledgerRecord: PlayerTrackingRecord;
  selectedGift: EffectTemplate;
  isCycleReset: boolean;
  preparingOverlayWebpUrl: string;
  statusPollUrl: string;
}

/**
 * External & Dashboard Live API Factory endpoint (`POST /api/live/trigger`):
 * 1. Resolves or registers the player + avatar (SSRF-safe HTTPS or DataURL or existing participantId)
 * 2. Selects an un-offered gift for this player in the requested category (unless forced `giftId`)
 * 3. Immediately generates the spinning transparent `.webp` (`preparing_<playerId>.webp`)
 * 4. Records the offer in `player_ledger.json` and launches the 5-stage synthesis + auto-RTMP stream!
 */
export async function triggerLivePlayerGiftViaApi(
  input: TriggerLivePlayerApiInput
): Promise<TriggerLivePlayerApiResult> {
  const data = await readEffectsData();
  if (data.templates.length === 0) {
    throw new Error('אין עדיין תבניות מתנות שמורות במערכת.');
  }

  const category: AdaptationMode =
    input.category === 'join' || input.category === 'ride' ? input.category : 'replace';

  let participant: LiveParticipant | undefined;
  let avatarPngPath: string | null = null;

  if (input.participantId && isValidSafeId(input.participantId)) {
    participant = data.participants.find((p) => p.id === input.participantId);
    if (participant) {
      avatarPngPath = resolveParticipantAvatarFile(participant.id);
    }
  }

  if (!participant) {
    const rawExtId = (input.playerId || `live_${Date.now().toString(36)}`)
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 44);
    const safePlayerId = isValidSafeId(rawExtId) ? rawExtId : `live_${Date.now().toString(36)}`;

    participant = data.participants.find((p) => p.id === safePlayerId);

    if (input.avatarDataUrl?.trim() || input.avatarUrl?.trim()) {
      avatarPngPath = await ingestExternalAvatarToPng({
        playerSafeId: safePlayerId,
        avatarUrl: input.avatarUrl,
        avatarDataUrl: input.avatarDataUrl,
      });
    } else if (participant) {
      avatarPngPath = resolveParticipantAvatarFile(participant.id);
    }

    if (!avatarPngPath || !fs.existsSync(avatarPngPath)) {
      throw new Error(
        'יש לשלוח participantId קיים או לצרף avatarUrl (HTTPS) / avatarDataUrl תקין של השחקן.'
      );
    }

    const cleanName = (input.playerName || participant?.name || 'שחקן לייב').trim().slice(0, 50);
    const cleanHandle = (input.playerHandle || participant?.handle || safePlayerId)
      .replace(/^@+/, '')
      .trim()
      .slice(0, 40);

    if (!participant) {
      participant = {
        id: safePlayerId,
        name: cleanName,
        handle: cleanHandle,
        avatarUrl: `/api/live/participants/${safePlayerId}/avatar?v=${Date.now()}`,
        joinedAt: new Date().toISOString(),
      };
      data.participants.unshift(participant);
      await saveEffectsData(data);
    } else if (input.playerName?.trim()) {
      participant.name = cleanName;
      await saveEffectsData(data);
    }
  }

  if (!avatarPngPath || !fs.existsSync(avatarPngPath)) {
    throw new Error('קובץ האווטאר של השחקן אינו זמין בשרת.');
  }

  // Look up player's prior offers to pick a fresh gift they haven't received yet
  const ledgerState = await readPlayerLedgerState(data.participants);
  const existingLedger = ledgerState.playerLedger.find((r) => r.playerId === participant!.id);

  let selectedGift: EffectTemplate | undefined;
  let isCycleReset = false;

  if (input.giftId && isValidSafeId(input.giftId)) {
    selectedGift = data.templates.find((t) => t.id === input.giftId);
  }
  if (!selectedGift) {
    const picked = previewSmartOfferForPlayer({
      templates: data.templates,
      ledgerRecord: existingLedger,
      category,
    });
    selectedGift = picked.gift || data.templates[0];
    isCycleReset = picked.isCycleReset;
  }

  // Immediately generate the real spinning transparent .webp avatar loader (< 0.5s)
  const spinning = await generatePlayerSpinningPreparingWebp({
    playerSafeId: participant.id,
    avatarPngPath,
  });

  const job = await startPersonalizedGiftJob({
    giftId: selectedGift.id,
    primaryParticipantId: participant.id,
    adaptationMode: category,
    operatorInstruction:
      input.operatorInstruction?.trim() || selectedGift.defaultInstructions[category],
    controlMode: 'auto',
    preparingWebpUrl: spinning.webpPublicUrl,
    autoPushRtmp: input.autoPushRtmp !== false,
    publicBaseUrl: input.publicBaseUrl,
  });

  const updatedRecord = await recordPlayerOfferStarted({
    player: participant,
    gift: selectedGift,
    category,
    jobId: job.id,
    preparingWebpUrl: spinning.webpPublicUrl,
    isCycleReset,
    seedParticipants: data.participants,
  });

  const base = input.publicBaseUrl.replace(/\/+$/, '');
  return {
    job,
    player: participant,
    ledgerRecord: updatedRecord,
    selectedGift,
    isCycleReset,
    preparingOverlayWebpUrl: `${base}${spinning.webpPublicUrl}`,
    statusPollUrl: `${base}/api/effects/jobs/${job.id}`,
  };
}

export async function getNextOfferForPlayerApi(params: {
  playerId: string;
  category: AdaptationMode;
}) {
  const data = await readEffectsData();
  const ledgerState = await readPlayerLedgerState(data.participants);
  const rec = ledgerState.playerLedger.find((r) => r.playerId === params.playerId);
  const preview = previewSmartOfferForPlayer({
    templates: data.templates,
    ledgerRecord: rec,
    category: params.category,
  });
  return {
    playerId: params.playerId,
    category: params.category,
    alreadyOfferedGiftIds: rec?.offeredGiftIds || [],
    nextGift: preview.gift,
    isCycleReset: preview.isCycleReset,
    remainingUnseenCount: preview.remainingUnseenCount,
  };
}

export async function pushGiftOrTemplateToLiveRtmp(params: {
  personalizedGiftId?: string;
  giftId?: string;
  playerId?: string;
}): Promise<RtmpBroadcastRecord> {
  const data = await readEffectsData();

  if (params.personalizedGiftId && isValidSafeId(params.personalizedGiftId)) {
    const pg = data.personalizedGifts.find((g) => g.id === params.personalizedGiftId);
    if (!pg) {
      throw new Error('המתנה האישית שנבחרה לשידור לא נמצאה.');
    }
    const editedPath = resolveEffectsFile(EDITED_VIDEOS_DIR, pg.id, '.mp4');
    const record = await dispatchMp4ToLiveRtmpAndRecord({
      videoFilePath: editedPath,
      giftId: pg.giftId,
      giftName: pg.giftName,
      playerId: pg.primaryParticipantId,
      playerName: pg.participantSummary,
    });
    if (record.status === 'sent') {
      pg.rtmpLastSentAt = record.finishedAt;
      await saveEffectsData(data);
    }
    return record;
  }

  const targetGiftId =
    params.giftId && isValidSafeId(params.giftId)
      ? params.giftId
      : data.templates[0]?.id || '';
  const tpl = data.templates.find((t) => t.id === targetGiftId);
  if (!tpl) {
    throw new Error('תבנית המתנה לשידור RTMP לא נמצאה.');
  }

  const cleanPath = resolveEffectsFile(CLEAN_VIDEOS_DIR, tpl.id, '.mp4');
  const participant = params.playerId
    ? data.participants.find((p) => p.id === params.playerId)
    : undefined;

  return dispatchMp4ToLiveRtmpAndRecord({
    videoFilePath: cleanPath,
    giftId: tpl.id,
    giftName: tpl.name,
    playerId: participant?.id,
    playerName: participant?.name,
  });
}

