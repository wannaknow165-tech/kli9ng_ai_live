import { execFile } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AdaptationMode,
  EffectTemplate,
  LiveParticipant,
  PlayerOfferEvent,
  PlayerTrackingRecord,
  RtmpBroadcastRecord,
  RtmpDispatchStatus,
} from '../types/effects.ts';
import {
  detectSafeImageMime,
  isPrivateOrLoopbackIp,
  pickNextGiftForPlayer,
} from '../utils/effectRules.ts';
import { isValidSafeId } from '../utils/tiktokRules.ts';
import { STORAGE_DIR } from './galleryStore.ts';
import { streamMp4ToLiveRtmp } from './rtmpStreamer.ts';
import { renderSpinningPreparingAvatarWebp } from './webpAlphaEngine.ts';

const execFileAsync = promisify(execFile);

const EFFECTS_DIR = path.resolve(STORAGE_DIR, 'effects');
const AVATARS_DIR = path.resolve(EFFECTS_DIR, 'avatars');
const WEBP_OVERLAYS_DIR = path.resolve(EFFECTS_DIR, 'webp_overlays');
const WORK_TMP_DIR = path.resolve(EFFECTS_DIR, 'tmp');
const LEDGER_DB_FILE = path.resolve(EFFECTS_DIR, 'player_ledger.json');

interface PersistedLedgerFile {
  playerLedger: PlayerTrackingRecord[];
  rtmpBroadcasts: RtmpBroadcastRecord[];
}

function resolveConfinedEffectsPath(
  baseDir: string,
  safeId: string,
  ext: '.png' | '.webp' | '.mp4'
): string {
  if (!isValidSafeId(safeId)) {
    throw new Error('מזהה משאב שחקן אינו תקין.');
  }
  const resolved = path.resolve(baseDir, `${safeId}${ext}`);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('נתיב קובץ מחוץ לתיקייה המורשית נחסם.');
  }
  return resolved;
}

export async function readPlayerLedgerState(
  seedParticipants: LiveParticipant[] = []
): Promise<PersistedLedgerFile> {
  let state: PersistedLedgerFile = {
    playerLedger: [],
    rtmpBroadcasts: [],
  };

  if (fs.existsSync(LEDGER_DB_FILE)) {
    try {
      const parsed = JSON.parse(await fsp.readFile(LEDGER_DB_FILE, 'utf-8')) as Partial<PersistedLedgerFile>;
      state = {
        playerLedger: Array.isArray(parsed.playerLedger) ? parsed.playerLedger : [],
        rtmpBroadcasts: Array.isArray(parsed.rtmpBroadcasts) ? parsed.rtmpBroadcasts : [],
      };
    } catch {
      // Keep clean default state if malformed
    }
  }

  // Ensure every live participant appears in the player ledger
  let mutated = false;
  for (const p of seedParticipants) {
    const existing = state.playerLedger.find((r) => r.playerId === p.id);
    if (!existing) {
      state.playerLedger.push({
        playerId: p.id,
        playerName: p.name,
        playerHandle: p.handle,
        avatarUrl: p.avatarUrl,
        offeredGiftIds: [],
        completedGiftIds: [],
        rtmpSentCount: 0,
        lastOfferAt: p.joinedAt,
        events: [],
      });
      mutated = true;
    } else {
      existing.playerName = p.name;
      existing.avatarUrl = p.avatarUrl;
    }
  }

  if (mutated) {
    await savePlayerLedgerState(state);
  }

  return state;
}

export async function savePlayerLedgerState(state: PersistedLedgerFile): Promise<void> {
  await fsp.mkdir(EFFECTS_DIR, { recursive: true });
  const tmp = `${LEDGER_DB_FILE}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(state, null, 2), 'utf-8');
  await fsp.rename(tmp, LEDGER_DB_FILE);
}

/**
 * Safely downloads an external HTTPS player avatar, blocking SSRF (loopback, RFC1918, metadata IPs),
 * enforcing a 5MB ceiling, validating PNG/JPEG/WebP magic bytes, and normalizing to 512x512 PNG.
 */
export async function ingestExternalAvatarToPng(params: {
  playerSafeId: string;
  avatarUrl?: string;
  avatarDataUrl?: string;
}): Promise<string> {
  await fsp.mkdir(AVATARS_DIR, { recursive: true });
  await fsp.mkdir(WORK_TMP_DIR, { recursive: true });
  const finalPngPath = resolveConfinedEffectsPath(AVATARS_DIR, params.playerSafeId, '.png');

  let rawImageBuf: Buffer | null = null;

  if (params.avatarDataUrl?.trim()) {
    const match = params.avatarDataUrl.match(
      /^data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/
    );
    if (!match) {
      throw new Error('פורמט avatarDataUrl אינו תקין.');
    }
    rawImageBuf = Buffer.from(match[1], 'base64');
    if (rawImageBuf.length > 5 * 1024 * 1024) {
      throw new Error('תמונת האווטאר גדולה מ־5MB.');
    }
  } else if (params.avatarUrl?.trim()) {
    let parsed: URL;
    try {
      parsed = new URL(params.avatarUrl.trim());
    } catch {
      throw new Error('כתובת ה־avatarUrl אינה תקינה.');
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw new Error('כתובת אווטאר חיצונית חייבת להשתמש ב־HTTPS תקני.');
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && isPrivateOrLoopbackIp(host))
    ) {
      throw new Error('כתובת האווטאר מצביעה לרשת פנימית ונחסמה.');
    }

    const dnsRecords = await dns.lookup(host, { all: true });
    if (!dnsRecords.length || dnsRecords.some((r) => isPrivateOrLoopbackIp(r.address))) {
      throw new Error('כתובת ה־IP של שרת האווטאר פנימית ונחסמה.');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const resp = await fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
      });
      if (!resp.ok || !resp.body) {
        throw new Error(`משיכת האווטאר נכשלה (${resp.status}).`);
      }
      const reader = resp.body.getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > 5 * 1024 * 1024) {
            throw new Error('תמונת האווטאר חורגת ממגבלת 5MB.');
          }
          chunks.push(Buffer.from(value));
        }
      }
      rawImageBuf = Buffer.concat(chunks);
    } finally {
      clearTimeout(timer);
    }
  }

  if (!rawImageBuf) {
    throw new Error('לא סופקה תמונת אווטאר לשחקן.');
  }

  const mime = detectSafeImageMime(rawImageBuf);
  if (!mime) {
    throw new Error('קובץ האווטאר אינו תמונת PNG, JPG או WebP תקינה.');
  }

  const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
  const tempIn = path.resolve(WORK_TMP_DIR, `av_${params.playerSafeId}_${Date.now()}${ext}`);
  try {
    await fsp.writeFile(tempIn, rawImageBuf);
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      tempIn,
      '-vf',
      'scale=512:512:force_original_aspect_ratio=increase,crop=512:512',
      '-frames:v',
      '1',
      finalPngPath,
    ]);
  } finally {
    await fsp.unlink(tempIn).catch(() => undefined);
  }

  return finalPngPath;
}

/**
 * Generates (or refreshes) the immediate spinning transparent `.webp` loader for a player's avatar.
 */
export async function generatePlayerSpinningPreparingWebp(params: {
  playerSafeId: string;
  avatarPngPath: string;
}): Promise<{ webpSafeId: string; webpPublicUrl: string }> {
  await fsp.mkdir(WEBP_OVERLAYS_DIR, { recursive: true });
  const webpSafeId = `preparing_${params.playerSafeId}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 62);
  const outPath = resolveConfinedEffectsPath(WEBP_OVERLAYS_DIR, webpSafeId, '.webp');

  await renderSpinningPreparingAvatarWebp({
    avatarImagePath: params.avatarPngPath,
    outputWebpPath: outPath,
  });

  return {
    webpSafeId,
    webpPublicUrl: `/api/effects/media/webp/${webpSafeId}.webp?v=${Date.now()}`,
  };
}

export async function recordPlayerOfferStarted(params: {
  player: LiveParticipant;
  gift: EffectTemplate;
  category: AdaptationMode;
  jobId: string;
  preparingWebpUrl: string;
  isCycleReset: boolean;
  seedParticipants: LiveParticipant[];
}): Promise<PlayerTrackingRecord> {
  const state = await readPlayerLedgerState(params.seedParticipants);
  const nowIso = new Date().toISOString();

  let rec = state.playerLedger.find((r) => r.playerId === params.player.id);
  if (!rec) {
    rec = {
      playerId: params.player.id,
      playerName: params.player.name,
      playerHandle: params.player.handle,
      avatarUrl: params.player.avatarUrl,
      offeredGiftIds: [],
      completedGiftIds: [],
      rtmpSentCount: 0,
      lastOfferAt: nowIso,
      events: [],
    };
    state.playerLedger.unshift(rec);
  }

  if (params.isCycleReset) {
    rec.offeredGiftIds = [params.gift.id];
  } else if (!rec.offeredGiftIds.includes(params.gift.id)) {
    rec.offeredGiftIds.push(params.gift.id);
  }

  rec.activePreparingWebpUrl = params.preparingWebpUrl;
  rec.activeJobId = params.jobId;
  rec.lastCategory = params.category;
  rec.lastOfferAt = nowIso;

  const event: PlayerOfferEvent = {
    id: `ev_${Date.now().toString(36)}`,
    giftId: params.gift.id,
    giftName: params.gift.name,
    category: params.category,
    jobId: params.jobId,
    preparingWebpUrl: params.preparingWebpUrl,
    rtmpStatus: 'queued',
    offeredAt: nowIso,
    updatedAt: nowIso,
  };
  rec.events = [event, ...rec.events].slice(0, 20);

  await savePlayerLedgerState(state);
  return rec;
}

export async function updatePlayerLedgerOnJobSettled(params: {
  playerId: string;
  jobId: string;
  giftId: string;
  finalWebpUrl?: string;
  failed?: boolean;
  rtmpStatus?: RtmpDispatchStatus;
}): Promise<void> {
  const state = await readPlayerLedgerState([]);
  const rec = state.playerLedger.find((r) => r.playerId === params.playerId);
  if (!rec) return;

  if (rec.activeJobId === params.jobId) {
    rec.activePreparingWebpUrl = undefined;
    rec.activeJobId = undefined;
  }

  if (params.finalWebpUrl && !rec.completedGiftIds.includes(params.giftId)) {
    rec.completedGiftIds.push(params.giftId);
  }

  const ev = rec.events.find((e) => e.jobId === params.jobId);
  if (ev) {
    if (params.finalWebpUrl) ev.finalWebpUrl = params.finalWebpUrl;
    if (params.rtmpStatus) ev.rtmpStatus = params.rtmpStatus;
    else if (params.failed) ev.rtmpStatus = 'failed';
    ev.updatedAt = new Date().toISOString();
  }

  await savePlayerLedgerState(state);
}

export async function dispatchMp4ToLiveRtmpAndRecord(params: {
  videoFilePath: string;
  giftId: string;
  giftName: string;
  jobId?: string;
  playerId?: string;
  playerName?: string;
}): Promise<RtmpBroadcastRecord> {
  const startedAt = new Date().toISOString();
  const broadcastId = `rtmp_${Date.now().toString(36)}`;

  const outcome = await streamMp4ToLiveRtmp(params.videoFilePath);
  const finishedAt = new Date().toISOString();

  const record: RtmpBroadcastRecord = {
    id: broadcastId,
    jobId: params.jobId,
    giftId: params.giftId,
    giftName: params.giftName,
    playerId: params.playerId,
    playerName: params.playerName,
    maskedTargetUrl: outcome.maskedTargetUrl,
    status: outcome.status,
    startedAt,
    finishedAt,
    message: outcome.message,
  };

  const state = await readPlayerLedgerState([]);
  state.rtmpBroadcasts = [record, ...state.rtmpBroadcasts].slice(0, 25);

  if (params.playerId) {
    const rec = state.playerLedger.find((r) => r.playerId === params.playerId);
    if (rec) {
      if (outcome.status === 'sent') {
        rec.rtmpSentCount += 1;
      }
      if (params.jobId) {
        const ev = rec.events.find((e) => e.jobId === params.jobId);
        if (ev) {
          ev.rtmpStatus = outcome.status;
          ev.updatedAt = finishedAt;
        }
      }
    }
  }

  await savePlayerLedgerState(state);
  return record;
}

export function previewSmartOfferForPlayer(params: {
  templates: EffectTemplate[];
  ledgerRecord: PlayerTrackingRecord | undefined;
  category: AdaptationMode;
}) {
  return pickNextGiftForPlayer({
    templates: params.templates,
    category: params.category,
    alreadyOfferedGiftIds: params.ledgerRecord?.offeredGiftIds || [],
  });
}
