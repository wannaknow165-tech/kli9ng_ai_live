import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  COVERS_DIR,
  VIDEOS_DIR,
  createCollection,
  deleteVideoById,
  ensureGalleryInitialized,
  getGallerySnapshot,
  getVideoById,
  removeCollection,
  resolveConfinedFile,
  updateVideoMetadata,
} from './src/server/galleryStore.ts';
import { downloadTikTokVideoToGallery } from './src/server/tiktokDownloader.ts';
import {
  AVATARS_DIR,
  CHARACTERS_DIR,
  CLEAN_VIDEOS_DIR,
  EDITED_VIDEOS_DIR,
  PREPARED_SEGMENTS_DIR,
  REF_FRAMES_DIR,
  WEBP_OVERLAYS_DIR,
  approveJobCharacterAndContinue,
  createEffectTemplateFromVideoSource,
  ensureEffectsInitialized,
  getEffectsStudioSnapshot,
  getJobById,
  getLiveParticipantsList,
  getNextOfferForPlayerApi,
  pushGiftOrTemplateToLiveRtmp,
  resolveEffectsFile,
  resolveParticipantAvatarFile,
  retryFailedPipelineJob,
  startPersonalizedGiftJob,
  triggerLivePlayerGiftViaApi,
  updateEffectTemplate,
  uploadManualParticipantPhoto,
} from './src/server/effectsStore.ts';
import type { AdaptationMode } from './src/types/effects.ts';
import { parseWebpTransparencyHeader } from './src/utils/effectRules.ts';
import { isValidSafeId } from './src/utils/tiktokRules.ts';

function isAuthorizedLiveApiCall(req: express.Request): boolean {
  const configuredToken = process.env.LIVE_API_WEBHOOK_TOKEN?.trim();
  if (!configuredToken) {
    return true;
  }

  // Allow same-origin interactive dashboard requests
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (typeof origin === 'string' && typeof host === 'string') {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) return true;
    } catch {
      // Fall through to Bearer token check
    }
  }

  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;

  const providedBuf = Buffer.from(match[1].trim(), 'utf-8');
  const expectedBuf = Buffer.from(configuredToken, 'utf-8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function streamMp4WithRange(req: express.Request, res: express.Response, videoPath: string) {
  if (!fs.existsSync(videoPath)) {
    res.status(404).end();
    return;
  }
  const stat = fs.statSync(videoPath);
  const fileSize = stat.size;
  const range = req.headers.range;
  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = Number.parseInt(parts[0] || '0', 10);
    const end = parts[1] ? Number.parseInt(parts[1], 10) : fileSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= fileSize || start > end) {
      res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      return;
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': 'video/mp4',
      'Cache-Control': 'public, max-age=3600',
    });
    fs.createReadStream(videoPath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600',
    });
    fs.createReadStream(videoPath).pipe(res);
  }
}

async function startServer() {
  await ensureGalleryInitialized();
  await ensureEffectsInitialized();

  const app = express();
  const PORT = 3000;

  app.disable('x-powered-by');
  app.use('/api/effects/participants/upload', express.json({ limit: '12mb' }));
  app.use('/api/live/trigger', express.json({ limit: '10mb' }));
  app.use('/api/effects/templates', express.json({ limit: '65mb' }));
  app.use(express.json({ limit: '256kb' }));

  // 1. Fetch full gallery state (videos, collections, storage stats)
  app.get('/api/gallery', async (_req, res) => {
    try {
      const snapshot = await getGallerySnapshot();
      res.json(snapshot);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה בטעינת הגלריה.';
      res.status(500).json({ error: message });
    }
  });

  // 2. Download a TikTok video from URL into local gallery storage
  app.post('/api/videos/download', async (req, res) => {
    try {
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
      const collectionId =
        typeof req.body?.collectionId === 'string' ? req.body.collectionId : undefined;
      const notes = typeof req.body?.notes === 'string' ? req.body.notes : undefined;

      const result = await downloadTikTokVideoToGallery({
        rawUrl,
        collectionId,
        notes,
      });

      res.status(result.alreadyExisted ? 200 : 201).json(result);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'לא ניתן היה להוריד את הסרטון המבוקש.';
      res.status(400).json({ error: message });
    }
  });

  // 3. Update video metadata
  app.patch('/api/videos/:id', async (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidSafeId(id)) {
        res.status(400).json({ error: 'מזהה סרטון לא תקין.' });
        return;
      }

      const updated = await updateVideoMetadata(id, {
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
        collectionId:
          typeof req.body?.collectionId === 'string' ? req.body.collectionId : undefined,
        favorite: typeof req.body?.favorite === 'boolean' ? req.body.favorite : undefined,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      });

      if (!updated) {
        res.status(404).json({ error: 'הסרטון לא נמצא בגלריה.' });
        return;
      }

      res.json({ item: updated });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה בעדכון פרטי הסרטון.';
      res.status(500).json({ error: message });
    }
  });

  // 4. Delete video and local media files
  app.delete('/api/videos/:id', async (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidSafeId(id)) {
        res.status(400).json({ error: 'מזהה סרטון לא תקין.' });
        return;
      }

      const removed = await deleteVideoById(id);
      if (!removed) {
        res.status(404).json({ error: 'הסרטון לא נמצא.' });
        return;
      }

      res.json({ ok: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה במחיקת הסרטון.';
      res.status(500).json({ error: message });
    }
  });

  // 5. Create custom collection
  app.post('/api/collections', async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      const collection = await createCollection(name);
      res.status(201).json({ collection });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה ביצירת אוסף חדש.';
      res.status(400).json({ error: message });
    }
  });

  // 6. Delete custom collection
  app.delete('/api/collections/:id', async (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidSafeId(id)) {
        res.status(400).json({ error: 'מזהה אוסף לא תקין.' });
        return;
      }
      const ok = await removeCollection(id);
      if (!ok) {
        res.status(404).json({ error: 'האוסף לא נמצא.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה במחיקת האוסף.';
      res.status(500).json({ error: message });
    }
  });

  // 7. Stream local gallery MP4 video
  app.get('/api/media/video/:id', async (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidSafeId(id)) {
        res.status(400).end();
        return;
      }

      const videoPath = resolveConfinedFile(VIDEOS_DIR, id, '.mp4');
      if (!fs.existsSync(videoPath)) {
        res.status(404).json({ error: 'קובץ הווידאו לא נמצא באחסון המקומי.' });
        return;
      }

      if (req.query.download === '1') {
        const meta = await getVideoById(id);
        const safeDownloadName = `tiktok-${meta?.tiktokId || id}.mp4`.replace(
          /[^a-zA-Z0-9._-]/g,
          '_'
        );
        res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
        res.setHeader('Content-Type', 'video/mp4');
        fs.createReadStream(videoPath).pipe(res);
        return;
      }

      streamMp4WithRange(req, res, videoPath);
    } catch {
      res.status(500).end();
    }
  });

  // 8. Serve local gallery cover image
  app.get('/api/media/cover/:id', (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidSafeId(id)) {
        res.status(400).end();
        return;
      }

      const coverPath = resolveConfinedFile(COVERS_DIR, id, '.jpg');
      if (!fs.existsSync(coverPath)) {
        res.status(404).end();
        return;
      }

      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      fs.createReadStream(coverPath).pipe(res);
    } catch {
      res.status(500).end();
    }
  });

  // 9. Live Broadcast Participants & Avatar API (Section 5)
  app.get('/api/live/participants', async (_req, res) => {
    try {
      const participants = await getLiveParticipantsList();
      res.json({ participants });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה בטעינת משתתפי הלייב.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/live/participants/:id/avatar', (req, res) => {
    try {
      const { id } = req.params;
      const avatarPath = resolveParticipantAvatarFile(id);
      if (!avatarPath || !fs.existsSync(avatarPath)) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', avatarPath.endsWith('.jpg') ? 'image/jpeg' : 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      fs.createReadStream(avatarPath).pipe(res);
    } catch {
      res.status(500).end();
    }
  });

  // 10. Personalized Live Gifts Studio Snapshot
  app.get('/api/effects/state', async (_req, res) => {
    try {
      const snapshot = await getEffectsStudioSnapshot();
      res.json(snapshot);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה בטעינת מערכת המתנות האישיות.';
      res.status(500).json({ error: message });
    }
  });

  // 11. Import/Create Gift Template (TikTok link, Manual Video Upload, or Gallery Video)
  app.post('/api/effects/templates', async (req, res) => {
    try {
      const rawCat = req.body?.category;
      const category: AdaptationMode =
        rawCat === 'join' || rawCat === 'ride' ? rawCat : 'replace';

      const created = await createEffectTemplateFromVideoSource({
        name: typeof req.body?.name === 'string' ? req.body.name : '',
        category,
        tiktokUrl: typeof req.body?.tiktokUrl === 'string' ? req.body.tiktokUrl : undefined,
        galleryVideoId:
          typeof req.body?.galleryVideoId === 'string' ? req.body.galleryVideoId : undefined,
        uploadedVideoDataUrl:
          typeof req.body?.uploadedVideoDataUrl === 'string'
            ? req.body.uploadedVideoDataUrl
            : undefined,
        trimStartSec:
          typeof req.body?.trimStartSec === 'number' ? req.body.trimStartSec : undefined,
        trimEndSec:
          typeof req.body?.trimEndSec === 'number' ? req.body.trimEndSec : undefined,
        cropTopPercent:
          typeof req.body?.cropTopPercent === 'number' ? req.body.cropTopPercent : undefined,
        cropBottomPercent:
          typeof req.body?.cropBottomPercent === 'number'
            ? req.body.cropBottomPercent
            : undefined,
        referenceTimestampSec:
          typeof req.body?.referenceTimestampSec === 'number'
            ? req.body.referenceTimestampSec
            : undefined,
        overlayElements: Array.isArray(req.body?.overlayElements)
          ? req.body.overlayElements
          : undefined,
      });
      res.status(201).json({ template: created });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה בהכנת תבנית המתנה.';
      res.status(400).json({ error: message });
    }
  });

  // 12. Update Gift Template (trim/crop, include/exclude mask markers, shots, preview WebP)
  app.patch('/api/effects/templates/:id', async (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidSafeId(id)) {
        res.status(400).json({ error: 'מזהה מתנה לא תקין.' });
        return;
      }

      const updated = await updateEffectTemplate(id, {
        name: typeof req.body?.name === 'string' ? req.body.name : undefined,
        trimStartSec:
          typeof req.body?.trimStartSec === 'number' ? req.body.trimStartSec : undefined,
        trimEndSec:
          typeof req.body?.trimEndSec === 'number' ? req.body.trimEndSec : undefined,
        cropTopPercent:
          typeof req.body?.cropTopPercent === 'number' ? req.body.cropTopPercent : undefined,
        cropBottomPercent:
          typeof req.body?.cropBottomPercent === 'number'
            ? req.body.cropBottomPercent
            : undefined,
        referenceTimestampSec:
          typeof req.body?.referenceTimestampSec === 'number'
            ? req.body.referenceTimestampSec
            : undefined,
        defaultInstructions: req.body?.defaultInstructions,
        detectedTargets: Array.isArray(req.body?.detectedTargets)
          ? req.body.detectedTargets
          : undefined,
        shots: Array.isArray(req.body?.shots) ? req.body.shots : undefined,
        overlayElements: Array.isArray(req.body?.overlayElements)
          ? req.body.overlayElements
          : undefined,
        maskSettings: req.body?.maskSettings,
        rebuildPreviewWebp: Boolean(req.body?.rebuildPreviewWebp),
      });

      if (!updated) {
        res.status(404).json({ error: 'תבנית המתנה לא נמצאה.' });
        return;
      }
      res.json({ template: updated });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה בעדכון תבנית המתנה.';
      res.status(500).json({ error: message });
    }
  });

  // 13. Upload manual participant photo
  app.post('/api/effects/participants/upload', async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
      const participant = await uploadManualParticipantPhoto({ name, dataUrl });
      res.status(201).json({ participant });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה בהעלאת התמונה הידנית.';
      res.status(400).json({ error: message });
    }
  });

  // 14. Start 5-stage Personalized Gift Generation Job
  app.post('/api/effects/jobs', async (req, res) => {
    try {
      const giftId = typeof req.body?.giftId === 'string' ? req.body.giftId : '';
      const primaryParticipantId =
        typeof req.body?.primaryParticipantId === 'string'
          ? req.body.primaryParticipantId
          : '';

      if (!isValidSafeId(giftId) || !isValidSafeId(primaryParticipantId)) {
        res.status(400).json({ error: 'יש לבחור מתנה ומשתתף תקינים.' });
        return;
      }

      const rawMode = req.body?.adaptationMode;
      const adaptationMode: AdaptationMode =
        rawMode === 'join' || rawMode === 'ride' ? rawMode : 'replace';

      const publicBaseUrl =
        process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`;

      const job = await startPersonalizedGiftJob({
        giftId,
        primaryParticipantId,
        roleAssignments: Array.isArray(req.body?.roleAssignments)
          ? req.body.roleAssignments
          : undefined,
        adaptationMode,
        operatorInstruction:
          typeof req.body?.operatorInstruction === 'string'
            ? req.body.operatorInstruction
            : '',
        controlMode: req.body?.controlMode === 'manual' ? 'manual' : 'auto',
        manualPlanOverride: req.body?.manualPlanOverride,
        publicBaseUrl,
      });

      res.status(202).json({ job });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה בהפעלת יצירת המתנה האישית.';
      res.status(400).json({ error: message });
    }
  });

  // 15. Poll Pipeline Job
  app.get('/api/effects/jobs/:id', async (req, res) => {
    const { id } = req.params;
    if (!isValidSafeId(id)) {
      res.status(400).json({ error: 'מזהה משימה לא תקין.' });
      return;
    }
    const job = getJobById(id);
    if (!job) {
      res.status(404).json({ error: 'המשימה לא נמצאה.' });
      return;
    }
    const snapshot =
      job.status === 'completed' || job.status === 'failed'
        ? await getEffectsStudioSnapshot()
        : undefined;
    res.json({
      job,
      personalizedGifts: snapshot?.personalizedGifts,
      playerLedger: snapshot?.playerLedger,
      rtmpBroadcasts: snapshot?.rtmpBroadcasts,
    });
  });

  // 15b. Live API Player Ledger & Smart Next-Offer Tracking
  app.get('/api/live/players', async (_req, res) => {
    try {
      const snapshot = await getEffectsStudioSnapshot();
      res.json({
        players: snapshot.playerLedger,
        rtmpBroadcasts: snapshot.rtmpBroadcasts,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה בטעינת מעקב השחקנים.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/live/players/:id/next-offer', async (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidSafeId(id)) {
        res.status(400).json({ error: 'מזהה שחקן לא תקין.' });
        return;
      }
      const rawCat = req.query.category;
      const category: AdaptationMode =
        rawCat === 'join' || rawCat === 'ride' ? rawCat : 'replace';
      const preview = await getNextOfferForPlayerApi({ playerId: id, category });
      res.json(preview);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה בחישוב ההצעה הבאה לשחקן.';
      res.status(500).json({ error: message });
    }
  });

  // 15c. Live API Trigger: Accepts Player Avatar -> Returns Immediate Spinning Transparent WebP -> Runs OpenAI+Kling -> Streams to RTMP!
  app.post('/api/live/trigger', async (req, res) => {
    try {
      if (!isAuthorizedLiveApiCall(req)) {
        res.status(401).json({ error: 'אסימון אימות LIVE_API_WEBHOOK_TOKEN חסר או שגוי.' });
        return;
      }

      const rawCat = req.body?.category;
      const category: AdaptationMode =
        rawCat === 'join' || rawCat === 'ride' ? rawCat : 'replace';

      const publicBaseUrl =
        process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`;

      const triggered = await triggerLivePlayerGiftViaApi({
        participantId:
          typeof req.body?.participantId === 'string' ? req.body.participantId : undefined,
        playerId: typeof req.body?.playerId === 'string' ? req.body.playerId : undefined,
        playerName: typeof req.body?.playerName === 'string' ? req.body.playerName : undefined,
        playerHandle:
          typeof req.body?.playerHandle === 'string' ? req.body.playerHandle : undefined,
        avatarUrl: typeof req.body?.avatarUrl === 'string' ? req.body.avatarUrl : undefined,
        avatarDataUrl:
          typeof req.body?.avatarDataUrl === 'string' ? req.body.avatarDataUrl : undefined,
        category,
        giftId: typeof req.body?.giftId === 'string' ? req.body.giftId : undefined,
        operatorInstruction:
          typeof req.body?.operatorInstruction === 'string'
            ? req.body.operatorInstruction
            : undefined,
        autoPushRtmp: req.body?.autoPushRtmp !== false,
        publicBaseUrl,
      });

      res.status(202).json(triggered);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'שגיאה בהפעלת יצירת המתנה דרך API הלייב.';
      res.status(400).json({ error: message });
    }
  });

  // 15d. Push Gift / Template Video Stream to Live RTMP Server
  app.post('/api/live/rtmp/push', async (req, res) => {
    try {
      if (!isAuthorizedLiveApiCall(req)) {
        res.status(401).json({ error: 'אסימון אימות LIVE_API_WEBHOOK_TOKEN חסר או שגוי.' });
        return;
      }

      const broadcast = await pushGiftOrTemplateToLiveRtmp({
        personalizedGiftId:
          typeof req.body?.personalizedGiftId === 'string'
            ? req.body.personalizedGiftId
            : undefined,
        giftId: typeof req.body?.giftId === 'string' ? req.body.giftId : undefined,
        playerId: typeof req.body?.playerId === 'string' ? req.body.playerId : undefined,
      });

      const snapshot = await getEffectsStudioSnapshot();
      res.json({
        broadcast,
        playerLedger: snapshot.playerLedger,
        rtmpBroadcasts: snapshot.rtmpBroadcasts,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה בשידור המתנה ל־RTMP.';
      res.status(400).json({ error: message });
    }
  });

  // 16. Manual Mode: Approve OpenAI Character Image & Continue to Kling
  app.post('/api/effects/jobs/:id/approve-character', async (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidSafeId(id)) {
        res.status(400).json({ error: 'מזהה משימה לא תקין.' });
        return;
      }
      const publicBaseUrl =
        process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`;
      const job = await approveJobCharacterAndContinue(id, publicBaseUrl);
      res.json({ job });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה באישור תמונת הדמות.';
      res.status(400).json({ error: message });
    }
  });

  // 17. Retry Failed Stage (reusing already-saved stage files) or Regenerate Character
  app.post('/api/effects/jobs/:id/retry', async (req, res) => {
    try {
      const { id } = req.params;
      if (!isValidSafeId(id)) {
        res.status(400).json({ error: 'מזהה משימה לא תקין.' });
        return;
      }
      const publicBaseUrl =
        process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host')}`;
      const job = await retryFailedPipelineJob(id, publicBaseUrl, {
        regenerateCharacter: Boolean(req.body?.regenerateCharacter),
      });
      res.json({ job });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'שגיאה בניסיון החוזר.';
      res.status(400).json({ error: message });
    }
  });

  // 18. Inspect binary WebP header flags (RIFF VP8X Alpha + Animation)
  app.get('/api/effects/webp-inspect/:id', (req, res) => {
    try {
      const id = req.params.id.replace(/\.webp$/i, '');
      if (!isValidSafeId(id)) {
        res.status(400).json({ error: 'מזהה WebP לא תקין.' });
        return;
      }
      const webpPath = resolveEffectsFile(WEBP_OVERLAYS_DIR, id, '.webp');
      if (!fs.existsSync(webpPath)) {
        res.status(404).json({ error: 'קובץ ה־WebP לא נמצא.' });
        return;
      }
      const stat = fs.statSync(webpPath);
      const fd = fs.openSync(webpPath, 'r');
      const head = Buffer.alloc(64);
      fs.readSync(fd, head, 0, 64, 0);
      fs.closeSync(fd);
      const header = parseWebpTransparencyHeader(head);
      res.json({
        ...header,
        fileSizeBytes: stat.size,
      });
    } catch {
      res.status(500).json({ error: 'שגיאה בבדיקת קובץ ה־WebP.' });
    }
  });

  // 19. Serve Effects Studio media assets safely
  app.get('/api/effects/media/:kind/:id', (req, res) => {
    try {
      const { kind } = req.params;
      const id = req.params.id.replace(/\.(webp|mp4|png|jpg)$/i, '');
      if (!isValidSafeId(id)) {
        res.status(400).end();
        return;
      }

      if (kind === 'clean') {
        streamMp4WithRange(req, res, resolveEffectsFile(CLEAN_VIDEOS_DIR, id, '.mp4'));
        return;
      }
      if (kind === 'segment') {
        streamMp4WithRange(req, res, resolveEffectsFile(PREPARED_SEGMENTS_DIR, id, '.mp4'));
        return;
      }
      if (kind === 'edited') {
        streamMp4WithRange(req, res, resolveEffectsFile(EDITED_VIDEOS_DIR, id, '.mp4'));
        return;
      }
      if (kind === 'ref') {
        const p = resolveEffectsFile(REF_FRAMES_DIR, id, '.jpg');
        if (!fs.existsSync(p)) {
          res.status(404).end();
          return;
        }
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'no-cache');
        fs.createReadStream(p).pipe(res);
        return;
      }
      if (kind === 'avatar') {
        const p = resolveEffectsFile(AVATARS_DIR, id, '.png');
        if (!fs.existsSync(p)) {
          res.status(404).end();
          return;
        }
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        fs.createReadStream(p).pipe(res);
        return;
      }
      if (kind === 'character') {
        const p = resolveEffectsFile(CHARACTERS_DIR, id, '.png');
        if (!fs.existsSync(p)) {
          res.status(404).end();
          return;
        }
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'no-cache');
        fs.createReadStream(p).pipe(res);
        return;
      }
      if (kind === 'webp') {
        const p = resolveEffectsFile(WEBP_OVERLAYS_DIR, id, '.webp');
        if (!fs.existsSync(p)) {
          res.status(404).end();
          return;
        }
        if (req.query.download === '1') {
          res.setHeader('Content-Disposition', `attachment; filename="${id}.webp"`);
        }
        res.setHeader('Content-Type', 'image/webp');
        res.setHeader('Cache-Control', 'no-cache');
        fs.createReadStream(p).pipe(res);
        return;
      }

      res.status(404).end();
    } catch {
      res.status(500).end();
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ReelsVault server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
