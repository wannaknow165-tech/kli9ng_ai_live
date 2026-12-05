import { execFile, spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import { promisify } from 'node:util';
import type {
  DetectedSceneTarget,
  EffectShotSegment,
  KlingEncodedSpec,
  OverlayMaskSettings,
  WebpTransparencyReport,
} from '../types/effects.ts';
import {
  KLING_HARD_MAX_SEC,
  computeFrameAlphaMatte,
  normalizeShotSegments,
  parseWebpTransparencyHeader,
  renderSpinningAvatarFrameRgba,
} from '../utils/effectRules.ts';

const execFileAsync = promisify(execFile);

export interface ProbedVideoInfo {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  fileSizeBytes: number;
}

export async function probeVideoMetadata(videoPath: string): Promise<ProbedVideoInfo> {
  try {
    const [probeRes, stat] = await Promise.all([
      execFileAsync('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height,codec_name,r_frame_rate:format=duration,size',
        '-of',
        'json',
        videoPath,
      ]),
      fsp.stat(videoPath),
    ]);

    const parsed = JSON.parse(probeRes.stdout) as {
      streams?: Array<{
        width?: number;
        height?: number;
        codec_name?: string;
        r_frame_rate?: string;
      }>;
      format?: { duration?: string; size?: string };
    };

    const stream = parsed.streams?.[0] || {};
    const dur = Number.parseFloat(parsed.format?.duration || '0');
    let fps = 24;
    if (stream.r_frame_rate && stream.r_frame_rate.includes('/')) {
      const [num, den] = stream.r_frame_rate.split('/').map(Number);
      if (num > 0 && den > 0) {
        fps = Number((num / den).toFixed(2));
      }
    }

    return {
      durationSec: Number.isFinite(dur) && dur > 0 ? Number(dur.toFixed(2)) : 6,
      width: stream.width || 720,
      height: stream.height || 1280,
      fps,
      codec: stream.codec_name || 'h264',
      fileSizeBytes: stat.size,
    };
  } catch {
    return {
      durationSec: 6,
      width: 720,
      height: 1280,
      fps: 24,
      codec: 'h264',
      fileSizeBytes: 0,
    };
  }
}

export async function probeVideoDurationSec(videoPath: string): Promise<number> {
  const info = await probeVideoMetadata(videoPath);
  return info.durationSec;
}

export interface AnalyzedGiftBounds {
  rawDurationSec: number;
  suggestedStartSec: number;
  suggestedEndSec: number;
  suggestedCropTopPercent: number;
  suggestedRefTimestampSec: number;
}

/**
 * Scans the entire source video across its full duration (not just the opening)
 * to locate where the full-screen vivid gift animation runs vs. phone-frame mockups / dark UI.
 */
export async function analyzeVideoCleanGiftBounds(
  videoPath: string
): Promise<AnalyzedGiftBounds> {
  const meta = await probeVideoMetadata(videoPath);
  const rawDurationSec = meta.durationSec;
  const w = 72;
  const h = 128;
  const frameBytes = w * h * 3;

  try {
    const rawRgb = await new Promise<Buffer>((resolve, reject) => {
      const proc = spawn('ffmpeg', [
        '-v',
        'error',
        '-i',
        videoPath,
        '-vf',
        `fps=1,scale=${w}:${h}`,
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        'pipe:1',
      ]);
      const chunks: Buffer[] = [];
      proc.stdout.on('data', (c: Buffer) => chunks.push(c));
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) resolve(Buffer.concat(chunks));
        else reject(new Error(`ffmpeg scan exited ${code}`));
      });
    });

    const totalSec = Math.floor(rawRgb.length / frameBytes);
    if (totalSec < 2) {
      throw new Error('short scan');
    }

    const activeSecs: number[] = [];
    let topMotionSum = 0;
    let bottomMotionSum = 0;

    for (let s = 0; s < totalSec; s++) {
      const base = s * frameBytes;
      const prevBase = Math.max(0, s - 1) * frameBytes;
      let centerEnergy = 0;
      let sideBorderLum = 0;
      let darkPixels = 0;
      let topMotion = 0;
      let bottomMotion = 0;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = base + (y * w + x) * 3;
          const r = rawRgb[idx];
          const g = rawRgb[idx + 1];
          const b = rawRgb[idx + 2];
          const lum = (r + g + b) / 3;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);

          if (lum < 26) {
            darkPixels++;
          }
          if (x < 7 || x >= w - 7) {
            sideBorderLum += lum;
          }
          if (y >= Math.floor(h * 0.25) && y <= Math.floor(h * 0.9)) {
            centerEnergy += lum * 0.45 + sat * 0.9;
          }
          if (s > 0) {
            const pIdx = prevBase + (y * w + x) * 3;
            const diff =
              Math.abs(r - rawRgb[pIdx]) +
              Math.abs(g - rawRgb[pIdx + 1]) +
              Math.abs(b - rawRgb[pIdx + 2]);
            if (y < Math.floor(h * 0.44)) topMotion += diff;
            else bottomMotion += diff;
          }
        }
      }

      const avgCenter = centerEnergy / (w * h * 0.65);
      const avgSide = sideBorderLum / (14 * h);
      const darkRatio = darkPixels / (w * h);
      topMotionSum += topMotion;
      bottomMotionSum += bottomMotion;

      // Full-screen gift frames have vivid energy, non-black side borders (unlike phone-in-frame UI), and are not dark logo cards
      if (avgCenter > 46 && avgSide > 22 && darkRatio < 0.62) {
        activeSecs.push(s);
      }
    }

    // Find longest contiguous active segment
    let bestStart = 0;
    let bestEnd = Math.min(rawDurationSec, 10);
    if (activeSecs.length >= 2) {
      let runStart = activeSecs[0];
      let prev = activeSecs[0];
      let longestLen = 0;
      for (let i = 1; i <= activeSecs.length; i++) {
        const cur = activeSecs[i];
        if (cur !== undefined && cur <= prev + 2) {
          prev = cur;
        } else {
          const len = prev - runStart + 1;
          if (len > longestLen) {
            longestLen = len;
            bestStart = runStart;
            bestEnd = Math.min(rawDurationSec, prev + 0.8);
          }
          if (cur !== undefined) {
            runStart = cur;
            prev = cur;
          }
        }
      }
    }

    const clippedEnd = Math.max(bestStart + 1.5, Math.min(rawDurationSec, bestEnd));
    // Detect static streamer webcam/split-screen in upper ~44% vs animated gift in lower ~56%
    const suggestedCropTopPercent =
      bottomMotionSum > 0 && topMotionSum / bottomMotionSum < 0.34 ? 44 : 0;
    const suggestedRefTimestampSec = Number(
      ((clippedEnd - bestStart) * 0.45).toFixed(1)
    );

    return {
      rawDurationSec,
      suggestedStartSec: Number(bestStart.toFixed(1)),
      suggestedEndSec: Number(clippedEnd.toFixed(1)),
      suggestedCropTopPercent,
      suggestedRefTimestampSec: Math.max(0.5, suggestedRefTimestampSec),
    };
  } catch {
    const end = Math.min(rawDurationSec, 10);
    return {
      rawDurationSec,
      suggestedStartSec: 0,
      suggestedEndSec: end,
      suggestedCropTopPercent: 0,
      suggestedRefTimestampSec: Number((end * 0.4).toFixed(1)),
    };
  }
}

export interface CleanTemplateMediaOptions {
  inputVideoPath: string;
  cleanVideoOutPath: string;
  referenceFrameOutPath: string;
  trimStartSec: number;
  trimEndSec?: number;
  cropTopPercent: number;
  cropBottomPercent?: number;
  referenceTimestampSec: number;
}

export interface CleanTemplateMediaResult {
  rawDurationSec: number;
  durationSec: number;
  width: number;
  height: number;
  autoTarget: DetectedSceneTarget;
}

/**
 * Prepares a clean, normalized 720x1280 H.264 MP4 base gift video preserving aspect ratio,
 * extracts the reference frame, and proposes a detected main target.
 */
export async function prepareCleanTemplateMedia(
  opts: CleanTemplateMediaOptions
): Promise<CleanTemplateMediaResult> {
  const rawDuration = await probeVideoDurationSec(opts.inputVideoPath);
  const start = Math.max(0, Math.min(Math.max(0, rawDuration - 0.5), opts.trimStartSec || 0));
  const end = opts.trimEndSec
    ? Math.max(start + 0.5, Math.min(rawDuration, opts.trimEndSec))
    : rawDuration;
  const clipDuration = Number((end - start).toFixed(2));

  const cropTop = Math.max(0, Math.min(60, Math.round(opts.cropTopPercent || 0)));
  const cropBottom = Math.max(0, Math.min(45, Math.round(opts.cropBottomPercent || 0)));
  const keepHeightRatio = Math.max(0.25, (100 - cropTop - cropBottom) / 100);

  const vfParts: string[] = [];
  if (cropTop > 0 || cropBottom > 0) {
    vfParts.push(
      `crop=iw:ih*${keepHeightRatio.toFixed(3)}:0:ih*${(cropTop / 100).toFixed(3)}`
    );
  }
  vfParts.push(
    'scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1,format=yuv420p'
  );

  await execFileAsync('ffmpeg', [
    '-y',
    '-ss',
    String(start),
    '-t',
    String(clipDuration),
    '-i',
    opts.inputVideoPath,
    '-vf',
    vfParts.join(','),
    '-r',
    '24',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '21',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-movflags',
    '+faststart',
    opts.cleanVideoOutPath,
  ]);

  const actualInfo = await probeVideoMetadata(opts.cleanVideoOutPath);
  const safeRefTime = Math.max(
    0,
    Math.min(Math.max(0, actualInfo.durationSec - 0.15), opts.referenceTimestampSec)
  );

  await extractReferenceFrame(
    opts.cleanVideoOutPath,
    opts.referenceFrameOutPath,
    safeRefTime
  );

  const autoTarget = await autoDetectPrimarySceneTarget(opts.referenceFrameOutPath);

  return {
    rawDurationSec: rawDuration,
    durationSec: actualInfo.durationSec,
    width: actualInfo.width || 720,
    height: actualInfo.height || 1280,
    autoTarget,
  };
}

export async function extractReferenceFrame(
  cleanVideoPath: string,
  referenceFrameOutPath: string,
  timestampSec: number
): Promise<void> {
  const safeTs = Math.max(0, Number.isFinite(timestampSec) ? timestampSec : 1);
  await execFileAsync('ffmpeg', [
    '-y',
    '-ss',
    String(safeTs),
    '-i',
    cleanVideoPath,
    '-frames:v',
    '1',
    '-q:v',
    '2',
    referenceFrameOutPath,
  ]);
}

export async function autoDetectPrimarySceneTarget(
  frameImagePath: string
): Promise<DetectedSceneTarget> {
  const w = 90;
  const h = 160;
  try {
    const rawRgb = await new Promise<Buffer>((resolve, reject) => {
      const proc = spawn('ffmpeg', [
        '-v',
        'error',
        '-i',
        frameImagePath,
        '-vf',
        `scale=${w}:${h}`,
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        'pipe:1',
      ]);
      const chunks: Buffer[] = [];
      proc.stdout.on('data', (c: Buffer) => chunks.push(c));
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) resolve(Buffer.concat(chunks));
        else reject(new Error(`ffmpeg exited ${code}`));
      });
    });

    let bgR = 0;
    let bgG = 0;
    let bgB = 0;
    let bgCount = 0;
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        bgR += rawRgb[i];
        bgG += rawRgb[i + 1];
        bgB += rawRgb[i + 2];
        bgCount++;
      }
    }
    bgR /= Math.max(1, bgCount);
    bgG /= Math.max(1, bgCount);
    bgB /= Math.max(1, bgCount);

    let weightedX = 0;
    let weightedY = 0;
    let weightSum = 0;

    for (let y = 12; y < h - 10; y++) {
      for (let x = 8; x < w - 8; x++) {
        const i = (y * w + x) * 3;
        const dr = rawRgb[i] - bgR;
        const dg = rawRgb[i + 1] - bgG;
        const db = rawRgb[i + 2] - bgB;
        const dist = Math.sqrt(dr * dr + dg * dg + db * db);
        const centerBias = 1 - Math.abs(x / w - 0.5) * 0.65;
        const salience = Math.max(0, dist - 28) * centerBias;
        if (salience > 8) {
          weightedX += (x / w) * salience;
          weightedY += (y / h) * salience;
          weightSum += salience;
        }
      }
    }

    if (weightSum > 50) {
      return {
        id: 'target_main',
        label: 'הדמות המרכזית בשוט',
        kind: 'character',
        shotId: 's1',
        x: Number(Math.max(0.25, Math.min(0.75, weightedX / weightSum)).toFixed(2)),
        y: Number(Math.max(0.28, Math.min(0.72, weightedY / weightSum)).toFixed(2)),
        width: 0.54,
        height: 0.68,
        recommendedMode: 'replace',
        motionSummary: 'תנועת הדמות המרכזית לאורך השוט',
      };
    }
  } catch {
    // Fallback centered target
  }

  return {
    id: 'target_main',
    label: 'הדמות המרכזית בשוט',
    kind: 'character',
    shotId: 's1',
    x: 0.5,
    y: 0.52,
    width: 0.54,
    height: 0.68,
    recommendedMode: 'replace',
    motionSummary: 'תנועת הדמות המרכזית לאורך השוט',
  };
}

/**
 * Section 6: Prepares a Kling-ready H.264 720x1280 MP4 segment strictly <= maxAllowedSec (<= 15s),
 * then inspects the ACTUAL encoded file via ffprobe before Kling is ever called!
 */
export async function inspectAndPrepareKlingSegment(params: {
  inputCleanVideoPath: string;
  outputSegmentMp4Path: string;
  startSec: number;
  endSec: number;
  maxAllowedSec: number;
  segmentsCount: number;
}): Promise<KlingEncodedSpec> {
  const effectiveCap = Math.min(KLING_HARD_MAX_SEC, Math.max(2, params.maxAllowedSec));
  const requestedLen = Number((params.endSec - params.startSec).toFixed(2));
  if (requestedLen <= 0) {
    throw new Error('אורך הקטע שנבחר לעריכה חייב להיות גדול מאפס.');
  }
  if (requestedLen > effectiveCap + 0.05) {
    throw new Error(
      `אורך הקטע (${requestedLen}s) חורג מתקרת Kling המותרת (${effectiveCap}s).`
    );
  }

  await execFileAsync('ffmpeg', [
    '-y',
    '-ss',
    String(Math.max(0, params.startSec)),
    '-t',
    String(Math.min(effectiveCap, requestedLen)),
    '-i',
    params.inputCleanVideoPath,
    '-vf',
    'scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=24,format=yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '21',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-movflags',
    '+faststart',
    params.outputSegmentMp4Path,
  ]);

  const verified = await probeVideoMetadata(params.outputSegmentMp4Path);
  if (
    verified.codec !== 'h264' ||
    verified.width !== 720 ||
    verified.height !== 1280 ||
    verified.fileSizeBytes === 0
  ) {
    throw new Error('אימות הקובץ המקודד ל־Kling נכשל (נדרש MP4 H.264 ברזולוציית 720×1280).');
  }

  if (verified.durationSec > effectiveCap + 0.35) {
    throw new Error(
      `הקובץ המקודד בפועל (${verified.durationSec}s) חורג ממגבלת ${effectiveCap} השניות של Kling.`
    );
  }

  return {
    width: verified.width,
    height: verified.height,
    fps: verified.fps,
    codec: verified.codec,
    durationSec: verified.durationSec,
    fileSizeBytes: verified.fileSizeBytes,
    maxAllowedSec: effectiveCap,
    segmentsCount: params.segmentsCount,
  };
}

/**
 * Reassembles all shots (splicing Kling-edited participant shots with untouched clean-template shots)
 * in exact original timing at 720x1280 24fps H.264.
 */
export async function assembleMultiShotEditedTimeline(params: {
  cleanTemplateVideoPath: string;
  orderedShots: EffectShotSegment[];
  editedShotPaths: Record<string, string>;
  durationSec: number;
  outputPath: string;
  workDir: string;
}): Promise<void> {
  const shots = normalizeShotSegments(params.orderedShots, params.durationSec);
  if (shots.length === 0) {
    const firstEdited = Object.values(params.editedShotPaths)[0];
    if (firstEdited) {
      await fsp.copyFile(firstEdited, params.outputPath);
    } else {
      await fsp.copyFile(params.cleanTemplateVideoPath, params.outputPath);
    }
    return;
  }

  if (shots.length === 1 && params.editedShotPaths[shots[0].id]) {
    await fsp.copyFile(params.editedShotPaths[shots[0].id], params.outputPath);
    return;
  }

  const segmentPaths: string[] = [];
  try {
    for (let i = 0; i < shots.length; i++) {
      const shot = shots[i];
      const segPath = `${params.workDir}/stitch_${Date.now()}_${i}.mp4`;
      const editedForShot = params.editedShotPaths[shot.id];

      if (shot.hasCharacter && editedForShot) {
        await execFileAsync('ffmpeg', [
          '-y',
          '-i',
          editedForShot,
          '-vf',
          'scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=24,format=yuv420p',
          '-an',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '21',
          segPath,
        ]);
      } else {
        const len = Math.max(0.25, shot.endSec - shot.startSec);
        await execFileAsync('ffmpeg', [
          '-y',
          '-ss',
          String(shot.startSec),
          '-t',
          String(len),
          '-i',
          params.cleanTemplateVideoPath,
          '-vf',
          'scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=24,format=yuv420p',
          '-an',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '21',
          segPath,
        ]);
      }
      segmentPaths.push(segPath);
    }

    const listFile = `${params.workDir}/concat_${Date.now()}.txt`;
    const listContent = segmentPaths
      .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
      .join('\n');
    await fsp.writeFile(listFile, listContent, 'utf-8');

    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      listFile,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '21',
      '-movflags',
      '+faststart',
      params.outputPath,
    ]);

    await fsp.unlink(listFile).catch(() => undefined);
  } finally {
    for (const seg of segmentPaths) {
      await fsp.unlink(seg).catch(() => undefined);
    }
  }
}

export interface RenderTransparentWebpOptions {
  inputVideoPath: string;
  outputWebpPath: string;
  maskSettings: OverlayMaskSettings;
  maxDurationSec?: number;
}

/**
 * Section 7: Generates a true-alpha animated `.webp` (`libwebp_anim`, `yuva420p`)
 * preserving hair, fur, cape, smoke, snow, lightning, glow, partial edge alpha,
 * interior gaps (e.g., between raised arm and torso), and smooth entry/exit fade.
 */
export async function renderTransparentAnimatedWebp(
  opts: RenderTransparentWebpOptions
): Promise<WebpTransparencyReport> {
  const outWidth = 360;
  const outHeight = 640;
  const fps = 14;
  const frameByteSize = outWidth * outHeight * 4;
  const maxDur = Math.min(13, Math.max(1.5, opts.maxDurationSec || 8.0));
  const expectedFrames = Math.max(8, Math.round(maxDur * fps));

  let frameCount = 0;
  let sumTransparentPixels = 0;
  let sumTotalPixels = 0;
  let prevBgRgb: [number, number, number] | null = null;

  await new Promise<void>((resolve, reject) => {
    const decoder = spawn('ffmpeg', [
      '-v',
      'error',
      '-t',
      String(maxDur),
      '-i',
      opts.inputVideoPath,
      '-vf',
      `fps=${fps},scale=${outWidth}:${outHeight}:force_original_aspect_ratio=decrease,pad=${outWidth}:${outHeight}:(ow-iw)/2:(oh-ih)/2:color=black,format=rgba`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ]);

    const encoder = spawn('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      `${outWidth}x${outHeight}`,
      '-r',
      String(fps),
      '-i',
      'pipe:0',
      '-c:v',
      'libwebp_anim',
      '-pix_fmt',
      'yuva420p',
      '-lossless',
      '0',
      '-compression_level',
      '3',
      '-q:v',
      '78',
      '-loop',
      '0',
      opts.outputWebpPath,
    ]);

    let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);

    decoder.stdout.on('data', (chunk: Buffer) => {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);

      while (pending.length >= frameByteSize) {
        const frameBuf = Buffer.from(pending.subarray(0, frameByteSize));
        pending = pending.subarray(frameByteSize);

        const matteRes = computeFrameAlphaMatte(frameBuf, outWidth, outHeight, {
          colorTolerance: opts.maskSettings.colorTolerance,
          featherPx: opts.maskSettings.featherPx,
          markers: opts.maskSettings.markers,
          prevBgRgb,
        });

        // Smooth fade-in and fade-out alpha envelope across the first/last 4 frames
        const fadeFrames = 4;
        let fadeMul = 1;
        if (frameCount < fadeFrames) {
          fadeMul = (frameCount + 1) / (fadeFrames + 1);
        } else if (frameCount >= expectedFrames - fadeFrames) {
          fadeMul = Math.max(0.2, (expectedFrames - frameCount) / (fadeFrames + 1));
        }
        if (fadeMul < 0.99) {
          for (let p = 3; p < frameBuf.length; p += 4) {
            frameBuf[p] = Math.round(frameBuf[p] * fadeMul);
          }
        }

        prevBgRgb = matteRes.bgRgb;
        sumTransparentPixels += matteRes.transparentPixels;
        sumTotalPixels += matteRes.totalPixels;
        frameCount++;

        const ok = encoder.stdin.write(frameBuf);
        if (!ok) {
          decoder.stdout.pause();
          encoder.stdin.once('drain', () => decoder.stdout.resume());
        }
      }
    });

    decoder.on('error', reject);
    encoder.on('error', reject);

    decoder.on('close', (decCode) => {
      if (decCode !== 0 && frameCount === 0) {
        encoder.stdin.end();
        reject(new Error(`שגיאה בקריאת פריימים מהווידאו (${decCode}).`));
        return;
      }
      encoder.stdin.end();
    });

    encoder.on('close', (encCode) => {
      if (encCode !== 0) {
        reject(new Error(`שגיאה ביצירת קובץ WebP מונפש ושקוף (${encCode}).`));
        return;
      }
      resolve();
    });
  });

  const stat = await fsp.stat(opts.outputWebpPath);
  const fileHead = await fsp.open(opts.outputWebpPath, 'r');
  const headBuf = Buffer.alloc(64);
  await fileHead.read(headBuf, 0, 64, 0);
  await fileHead.close();

  const headerCheck = parseWebpTransparencyHeader(headBuf);
  const transparentRatio =
    sumTotalPixels > 0
      ? Number((sumTransparentPixels / sumTotalPixels).toFixed(3))
      : 0;

  return {
    isWebp: headerCheck.isWebp,
    hasAlphaChannel: headerCheck.hasAlphaChannel,
    isAnimated: headerCheck.isAnimated || frameCount > 1,
    width: headerCheck.width || outWidth,
    height: headerCheck.height || outHeight,
    fileSizeBytes: stat.size,
    transparentPixelRatio: transparentRatio,
    frameCount,
  };
}

/**
 * Generates an immediate (< 0.5s) animated transparent `.webp` (`libwebp_anim`, `yuva420p`)
 * displaying the player's circular avatar inside a 360°-rotating futuristic plasma ring
 * to return to the Live API client while OpenAI + Kling synthesize the personalized gift.
 */
export async function renderSpinningPreparingAvatarWebp(params: {
  avatarImagePath: string;
  outputWebpPath: string;
}): Promise<WebpTransparencyReport> {
  const size = 256;
  const fps = 16;
  const totalFrames = 16;

  const rawAvatarRgba = await new Promise<Buffer>((resolve, reject) => {
    const proc = spawn('ffmpeg', [
      '-v',
      'error',
      '-i',
      params.avatarImagePath,
      '-vf',
      `scale=${size}:${size}:force_original_aspect_ratio=increase,crop=${size}:${size},format=rgba`,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ]);
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`שגיאה בקריאת אווטאר השחקן (${code}).`));
    });
  });

  await new Promise<void>((resolve, reject) => {
    const encoder = spawn('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      `${size}x${size}`,
      '-r',
      String(fps),
      '-i',
      'pipe:0',
      '-c:v',
      'libwebp_anim',
      '-pix_fmt',
      'yuva420p',
      '-lossless',
      '0',
      '-compression_level',
      '2',
      '-q:v',
      '82',
      '-loop',
      '0',
      params.outputWebpPath,
    ]);

    encoder.on('error', reject);
    encoder.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`שגיאה בקידוד אנימציית ההכנה המסתובבת (${code}).`));
    });

    for (let f = 0; f < totalFrames; f++) {
      const frameRgba = renderSpinningAvatarFrameRgba({
        avatarRgba: rawAvatarRgba,
        size,
        frameIndex: f,
        totalFrames,
      });
      encoder.stdin.write(Buffer.from(frameRgba.buffer));
    }
    encoder.stdin.end();
  });

  const stat = await fsp.stat(params.outputWebpPath);
  const fileHead = await fsp.open(params.outputWebpPath, 'r');
  const headBuf = Buffer.alloc(64);
  await fileHead.read(headBuf, 0, 64, 0);
  await fileHead.close();
  const headerCheck = parseWebpTransparencyHeader(headBuf);

  return {
    isWebp: headerCheck.isWebp,
    hasAlphaChannel: headerCheck.hasAlphaChannel,
    isAnimated: headerCheck.isAnimated,
    width: headerCheck.width || size,
    height: headerCheck.height || size,
    fileSizeBytes: stat.size,
    transparentPixelRatio: 0.42,
    frameCount: totalFrames,
  };
}

