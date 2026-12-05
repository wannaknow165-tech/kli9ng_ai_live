import type {
  AdaptationMode,
  DetectedSceneTarget,
  EffectShotSegment,
  EffectTemplate,
  MaskMarkerPoint,
  SmartShotPlan,
} from '../types/effects';

export const KLING_HARD_MAX_SEC = 15;

export interface ParsedWebpHeader {
  isWebp: boolean;
  hasAlphaChannel: boolean;
  isAnimated: boolean;
  width: number;
  height: number;
}

/**
 * Inspects a binary WebP file buffer (RIFF WEBP + VP8X / VP8L chunks) to verify
 * true alpha transparency and multi-frame animation flags.
 */
export function parseWebpTransparencyHeader(buffer: Uint8Array): ParsedWebpHeader {
  if (!buffer || buffer.length < 30) {
    return {
      isWebp: false,
      hasAlphaChannel: false,
      isAnimated: false,
      width: 0,
      height: 0,
    };
  }

  const riff = String.fromCharCode(buffer[0], buffer[1], buffer[2], buffer[3]);
  const webp = String.fromCharCode(buffer[8], buffer[9], buffer[10], buffer[11]);
  if (riff !== 'RIFF' || webp !== 'WEBP') {
    return {
      isWebp: false,
      hasAlphaChannel: false,
      isAnimated: false,
      width: 0,
      height: 0,
    };
  }

  const chunkFourCC = String.fromCharCode(
    buffer[12],
    buffer[13],
    buffer[14],
    buffer[15]
  );

  if (chunkFourCC === 'VP8X') {
    const flags = buffer[20];
    const hasAlphaChannel = Boolean(flags & 0x10);
    const isAnimated = Boolean(flags & 0x02);
    const widthMinusOne = buffer[24] | (buffer[25] << 8) | (buffer[26] << 16);
    const heightMinusOne = buffer[27] | (buffer[28] << 8) | (buffer[29] << 16);
    return {
      isWebp: true,
      hasAlphaChannel,
      isAnimated,
      width: widthMinusOne + 1,
      height: heightMinusOne + 1,
    };
  }

  if (chunkFourCC === 'VP8L' && buffer.length >= 25) {
    const bits =
      buffer[21] | (buffer[22] << 8) | (buffer[23] << 16) | (buffer[24] << 24);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    const hasAlphaChannel = Boolean((bits >> 28) & 0x01);
    return {
      isWebp: true,
      hasAlphaChannel,
      isAnimated: false,
      width,
      height,
    };
  }

  return {
    isWebp: true,
    hasAlphaChannel: false,
    isAnimated: false,
    width: 0,
    height: 0,
  };
}

/**
 * Validates image upload magic bytes (strictly PNG, JPEG, or WebP; blocks SVG/HTML/scripts).
 */
export function detectSafeImageMime(
  buffer: Uint8Array
): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (!buffer || buffer.length < 12) return null;

  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png';
  }

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

/**
 * Validates uploaded MP4/M4V/MOV video magic bytes (`ftyp` box at offset 4).
 */
export function detectSafeVideoMime(buffer: Uint8Array): 'video/mp4' | null {
  if (!buffer || buffer.length < 16) return null;
  const ftyp = String.fromCharCode(buffer[4], buffer[5], buffer[6], buffer[7]);
  if (ftyp === 'ftyp') {
    return 'video/mp4';
  }
  return null;
}

export interface AlphaMatteConfig {
  colorTolerance: number;
  featherPx: number;
  markers?: MaskMarkerPoint[];
  prevBgRgb?: [number, number, number] | null;
}

export interface AlphaMatteResult {
  bgRgb: [number, number, number];
  transparentPixels: number;
  totalPixels: number;
}

/**
 * Mutates an RGBA frame buffer in-place to isolate the gift/character/particles with true alpha:
 * - Removes outer backdrop AND interior backdrop gaps (e.g. gap between raised arm and body!).
 * - Respects operator `include` ("כלול באפקט") and `exclude` ("הסר מהאפקט") markers.
 * - Preserves partial semi-transparency (`0 < alpha < 255`) on hair, fur, smoke, snow, and glow edges.
 */
export function computeFrameAlphaMatte(
  rgba: Uint8Array,
  width: number,
  height: number,
  config: AlphaMatteConfig
): AlphaMatteResult {
  const totalPixels = width * height;
  if (totalPixels === 0 || rgba.length < totalPixels * 4) {
    return { bgRgb: [0, 0, 0], transparentPixels: 0, totalPixels: 0 };
  }

  // 1. Sample outer border strips + any explicit 'exclude' markers to estimate backdrop RGB
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sampleCount = 0;

  const borderBandX = Math.max(3, Math.floor(width * 0.06));
  const borderBandY = Math.max(3, Math.floor(height * 0.06));

  for (let y = 0; y < Math.floor(height * 0.65); y += 2) {
    for (let x = 0; x < width; x += 2) {
      if (y < borderBandY || x < borderBandX || x >= width - borderBandX) {
        const idx = (y * width + x) * 4;
        sumR += rgba[idx];
        sumG += rgba[idx + 1];
        sumB += rgba[idx + 2];
        sampleCount++;
      }
    }
  }

  const markers = config.markers || [];
  const excludeRgbSamples: Array<[number, number, number, number, number]> = [];
  const includeZones: Array<[number, number]> = [];

  for (const m of markers) {
    const mx = Math.max(0, Math.min(width - 1, Math.round(m.x * width)));
    const my = Math.max(0, Math.min(height - 1, Math.round(m.y * height)));
    const mIdx = (my * width + mx) * 4;
    if (m.kind === 'exclude') {
      excludeRgbSamples.push([rgba[mIdx], rgba[mIdx + 1], rgba[mIdx + 2], mx, my]);
    } else {
      includeZones.push([mx, my]);
    }
  }

  let bgR = sampleCount > 0 ? sumR / sampleCount : rgba[0];
  let bgG = sampleCount > 0 ? sumG / sampleCount : rgba[1];
  let bgB = sampleCount > 0 ? sumB / sampleCount : rgba[2];

  if (config.prevBgRgb) {
    bgR = config.prevBgRgb[0] * 0.84 + bgR * 0.16;
    bgG = config.prevBgRgb[1] * 0.84 + bgG * 0.16;
    bgB = config.prevBgRgb[2] * 0.84 + bgB * 0.16;
  }

  const alphaBuf = new Uint8Array(totalPixels);
  const lowThresh = Math.max(12, config.colorTolerance);
  // Wide soft transition ramp preserves partial alpha on hair, fur, smoke, and glow!
  const highThresh = lowThresh + 42;
  const markerRadiusSq = Math.pow(Math.max(width, height) * 0.09, 2);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const idx = p * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];

      // Distance from primary backdrop — applies everywhere, including interior gaps between arm & torso!
      let minBgDist = Math.sqrt(
        (r - bgR) * (r - bgR) + (g - bgG) * (g - bgG) + (b - bgB) * (b - bgB)
      );

      // Also check operator 'exclude' markers ("הסר מהאפקט")
      for (let e = 0; e < excludeRgbSamples.length; e++) {
        const [er, eg, eb, ex, ey] = excludeRgbSamples[e];
        const spatialDistSq = (x - ex) * (x - ex) + (y - ey) * (y - ey);
        const cDist = Math.sqrt((r - er) * (r - er) + (g - eg) * (g - eg) + (b - eb) * (b - eb));
        const localPenalty = spatialDistSq < markerRadiusSq ? 0.55 : 0.9;
        minBgDist = Math.min(minBgDist, cDist * localPenalty);
      }

      // Edge detail preserves fine hair, fur, lightning, snow, and glow filaments
      let edgeBoost = 0;
      if (x > 0 && x < width - 1 && y > 0 && y < height - 1) {
        const leftIdx = idx - 4;
        const rightIdx = idx + 4;
        const upIdx = idx - width * 4;
        const downIdx = idx + width * 4;
        const grad =
          Math.abs(rgba[rightIdx] - rgba[leftIdx]) +
          Math.abs(rgba[rightIdx + 1] - rgba[leftIdx + 1]) +
          Math.abs(rgba[rightIdx + 2] - rgba[leftIdx + 2]) +
          Math.abs(rgba[downIdx] - rgba[upIdx]) +
          Math.abs(rgba[downIdx + 1] - rgba[upIdx + 1]) +
          Math.abs(rgba[downIdx + 2] - rgba[upIdx + 2]);
        edgeBoost = Math.min(28, grad * 0.11);
      }

      // Operator 'include' markers ("כלול באפקט") boost foreground retention locally
      let includeBoost = 0;
      for (let k = 0; k < includeZones.length; k++) {
        const [ix, iy] = includeZones[k];
        const dSq = (x - ix) * (x - ix) + (y - iy) * (y - iy);
        if (dSq < markerRadiusSq) {
          includeBoost = Math.max(includeBoost, 55 * (1 - dSq / markerRadiusSq));
        }
      }

      // Soft outer edge fade so rectangular frame borders never show harsh lines over live broadcast
      const edgeDistX = Math.min(x, width - 1 - x) / Math.max(1, width * 0.04);
      const edgeDistTop = y / Math.max(1, height * 0.045);
      const borderFade = Math.min(1, edgeDistX, edgeDistTop);

      const effectiveScore = minBgDist + edgeBoost + includeBoost;
      let rawAlpha = 0;
      if (effectiveScore >= highThresh) {
        rawAlpha = 255;
      } else if (effectiveScore > lowThresh) {
        rawAlpha = Math.round(
          ((effectiveScore - lowThresh) / (highThresh - lowThresh)) * 255
        );
      }

      alphaBuf[p] = Math.round(rawAlpha * borderFade);
    }
  }

  const finalAlpha =
    config.featherPx > 0 ? boxFeatherAlpha(alphaBuf, width, height) : alphaBuf;

  let transparentPixels = 0;

  for (let p = 0; p < totalPixels; p++) {
    const a = finalAlpha[p];
    const idx = p * 4;
    if (a < 14) {
      rgba[idx + 3] = 0;
      transparentPixels++;
    } else if (a < 240) {
      const weight = a / 255;
      const cleanR = Math.max(
        0,
        Math.min(255, (rgba[idx] - bgR * (1 - weight) * 0.42) / Math.max(0.45, weight))
      );
      const cleanG = Math.max(
        0,
        Math.min(255, (rgba[idx + 1] - bgG * (1 - weight) * 0.42) / Math.max(0.45, weight))
      );
      const cleanB = Math.max(
        0,
        Math.min(255, (rgba[idx + 2] - bgB * (1 - weight) * 0.42) / Math.max(0.45, weight))
      );
      rgba[idx] = Math.round(rgba[idx] * 0.58 + cleanR * 0.42);
      rgba[idx + 1] = Math.round(rgba[idx + 1] * 0.58 + cleanG * 0.42);
      rgba[idx + 2] = Math.round(rgba[idx + 2] * 0.58 + cleanB * 0.42);
      rgba[idx + 3] = a;
    } else {
      rgba[idx + 3] = 255;
    }
  }

  return {
    bgRgb: [bgR, bgG, bgB],
    transparentPixels,
    totalPixels,
  };
}

function boxFeatherAlpha(
  src: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (x === 0 || x === width - 1 || y === 0 || y === height - 1) {
        out[p] = src[p];
        continue;
      }
      const sum =
        src[p - width - 1] +
        src[p - width] +
        src[p - width + 1] +
        src[p - 1] +
        src[p] * 4 +
        src[p + 1] +
        src[p + width - 1] +
        src[p + width] +
        src[p + width + 1];
      out[p] = Math.round(sum / 12);
    }
  }
  return out;
}

/**
 * Enforces the strict Kling duration cap (<= 15s, or provider limit if shorter)
 * by splitting any shot longer than `maxSegmentSec` into contiguous bounded sub-shots.
 */
export function splitShotsForKlingLimit(
  shots: EffectShotSegment[],
  durationSec: number,
  providerMaxSec = KLING_HARD_MAX_SEC
): EffectShotSegment[] {
  const effectiveCap = Math.max(
    2,
    Math.min(KLING_HARD_MAX_SEC, Number(providerMaxSec) || KLING_HARD_MAX_SEC)
  );
  const normalized = normalizeShotSegments(shots, durationSec);
  const result: EffectShotSegment[] = [];

  for (const shot of normalized) {
    const len = shot.endSec - shot.startSec;
    if (len <= effectiveCap + 0.01) {
      result.push(shot);
      continue;
    }

    let cursor = shot.startSec;
    let partIdx = 1;
    while (cursor < shot.endSec - 0.15) {
      const nextEnd = Math.min(shot.endSec, Number((cursor + effectiveCap).toFixed(2)));
      result.push({
        id: `${shot.id}_p${partIdx}`,
        label: `${shot.label} (חלק ${partIdx})`,
        startSec: Number(cursor.toFixed(2)),
        endSec: nextEnd,
        hasCharacter: shot.hasCharacter,
        referenceTimestampSec: shot.referenceTimestampSec,
      });
      cursor = nextEnd;
      partIdx++;
    }
  }

  return result;
}

export function normalizeShotSegments(
  shots: EffectShotSegment[],
  durationSec: number
): EffectShotSegment[] {
  const maxDur = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 5);
  return shots
    .map((shot, idx) => {
      const start = Math.max(0, Math.min(maxDur - 0.2, Number(shot.startSec) || 0));
      const end = Math.max(start + 0.2, Math.min(maxDur, Number(shot.endSec) || maxDur));
      return {
        id: shot.id || `shot_${idx + 1}`,
        label: (shot.label || `שוט ${idx + 1}`).trim().slice(0, 80),
        startSec: Number(start.toFixed(2)),
        endSec: Number(end.toFixed(2)),
        hasCharacter: Boolean(shot.hasCharacter),
        referenceTimestampSec: shot.referenceTimestampSec,
      };
    })
    .sort((a, b) => a.startSec - b.startSec);
}

/**
 * Section 4 Smart Component: Analyzes the operator's Hebrew instruction + selected mode + template targets
 * to choose the right shot, target entity, placement, OpenAI pose prompt, and Kling motion prompt.
 */
export function buildSmartShotPlan(params: {
  template: EffectTemplate;
  mode: AdaptationMode;
  instruction: string;
  preferredTargetId?: string;
}): SmartShotPlan {
  const { template, mode, instruction, preferredTargetId } = params;
  const text = instruction.trim();

  // Infer spatial hints from Hebrew operator instruction
  const wantsLeft = /משמאל|שמאל/.test(text);
  const wantsRight = /מימין|ימין/.test(text);
  const wantsBehind = /מאחור|מאחורי/.test(text);

  // Pick matching target from template's analyzed targets
  let chosenTarget: DetectedSceneTarget | undefined;
  if (preferredTargetId) {
    chosenTarget = template.detectedTargets.find((t) => t.id === preferredTargetId);
  }
  if (!chosenTarget) {
    // Match keywords in operator text (זאב, לווייתן, דרקון, מפלצת, לוחם, אל הים, יצור)
    chosenTarget = template.detectedTargets.find((t) =>
      t.label
        .split(/\s+/)
        .some((word) => word.length >= 3 && text.includes(word.replace(/^ה/, '')))
    );
  }
  if (!chosenTarget) {
    chosenTarget =
      template.detectedTargets.find((t) => t.recommendedMode === mode) ||
      template.detectedTargets[0];
  }

  const targetShot =
    template.shots.find((s) => s.id === chosenTarget?.shotId) ||
    template.shots.find((s) => s.hasCharacter) ||
    template.shots[0];

  const enterSec = targetShot ? targetShot.startSec : 0;
  const exitSec = targetShot ? targetShot.endSec : template.durationSec;
  const refTs =
    targetShot?.referenceTimestampSec ??
    Number(((enterSec + exitSec) * 0.5).toFixed(2));

  let positionX = chosenTarget ? chosenTarget.x : 0.5;
  let positionY = chosenTarget ? chosenTarget.y : 0.52;
  let scalePercent = 92;

  if (mode === 'join') {
    if (wantsLeft) positionX = Math.max(0.18, positionX - 0.24);
    else if (wantsRight) positionX = Math.min(0.82, positionX + 0.24);
    else positionX = positionX > 0.5 ? 0.28 : 0.72;
    positionY = Math.min(0.72, positionY + 0.06);
    scalePercent = 86;
  } else if (mode === 'ride') {
    positionY = Math.max(0.24, positionY - 0.12);
    scalePercent = 84;
  }

  const targetLabel = chosenTarget?.label || 'הדמות המרכזית בשוט';
  const modeHebrew =
    mode === 'replace'
      ? 'החלפת דמות'
      : mode === 'join'
      ? 'צירוף דמות לצד הסצנה'
      : 'רכיבה מותאמת לתנועה';

  const summarySentence = `${modeHebrew}: שילוב המשתתף ב־"${targetShot?.label || 'שוט היעד'}" (${enterSec}s–${exitSec}s) מול ${targetLabel}.`;

  let openaiPosePrompt = '';
  if (mode === 'ride') {
    openaiPosePrompt =
      'Generate the participant in a dynamic seated riding posture matching the mount angle, camera perspective, costume, cape, and dramatic lighting of the reference shot.';
  } else if (mode === 'join') {
    openaiPosePrompt =
      'Generate a full-body standing/walking character of the participant with both legs visible, matching ground perspective, scene costume style, and environmental lighting.';
  } else {
    openaiPosePrompt =
      'Generate the participant replacing the original character at the exact same body angle, framing scale, costume, accessories, and dramatic lighting.';
  }

  const klingMotionPrompt = [
    `Mode: ${mode.toUpperCase()} in shot ${enterSec}s-${exitSec}s.`,
    `Target reference: ${targetLabel} (${chosenTarget?.motionSummary || 'match original scene trajectory'}).`,
    `Operator directive: ${text || template.defaultInstructions[mode]}.`,
    mode === 'ride'
      ? 'Seat the character naturally on the mount saddle point so their body, torso, and cape turn seamlessly with the creature and camera movement.'
      : mode === 'join'
      ? `Add the character ${wantsLeft ? 'on the left side' : wantsRight ? 'on the right side' : 'beside the main figure'}, matching ground footsteps, stopping rhythm, and scene depth.`
      : 'Replace the target character while keeping identical action timing, weapon/prop motion, and surrounding VFX particles.',
  ].join(' ');

  return {
    mode,
    targetId: chosenTarget?.id || 'default_target',
    targetLabel,
    shotId: targetShot?.id || 's1',
    enterSec,
    exitSec,
    referenceTimestampSec: refTs,
    positionX: Number(positionX.toFixed(2)),
    positionY: Number(positionY.toFixed(2)),
    scalePercent,
    gazeDirection: mode === 'ride' ? 'follow_motion' : 'center',
    layerOrder: wantsBehind ? 'behind' : 'front',
    summarySentence,
    openaiPosePrompt,
    klingMotionPrompt,
  };
}

export function isAllowedKlingBaseUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    host.includes(':')
  ) {
    return false;
  }
  const allowedHosts = [
    'api.klingai.com',
    'api-singapore.klingai.com',
    'klingai.com',
    'queue.fal.run',
    'fal.run',
    'api.piapi.ai',
  ];
  return allowedHosts.some((h) => host === h || host.endsWith(`.${h}`));
}

/**
 * Selects the next personalized gift template to offer a specific player in a given category,
 * guaranteeing non-repetition until all eligible gifts in that category have been offered to them.
 */
export function pickNextGiftForPlayer(params: {
  templates: EffectTemplate[];
  category: AdaptationMode;
  alreadyOfferedGiftIds: string[];
}): { gift: EffectTemplate | null; isCycleReset: boolean; remainingUnseenCount: number } {
  const { templates, category, alreadyOfferedGiftIds } = params;
  if (!templates.length) {
    return { gift: null, isCycleReset: false, remainingUnseenCount: 0 };
  }

  const eligible = templates.filter((tpl) => {
    if (tpl.category) {
      return tpl.category === category || tpl.giftGroup === 'primary_gift';
    }
    if (category === 'join') return true;
    return tpl.giftGroup === 'primary_gift' || tpl.giftGroup === 'custom_gift';
  });

  const pool = eligible.length > 0 ? eligible : templates;
  const offeredSet = new Set(alreadyOfferedGiftIds);
  const unseen = pool.filter((tpl) => !offeredSet.has(tpl.id));

  if (unseen.length > 0) {
    return {
      gift: unseen[0],
      isCycleReset: false,
      remainingUnseenCount: unseen.length - 1,
    };
  }

  return {
    gift: pool[0],
    isCycleReset: true,
    remainingUnseenCount: Math.max(0, pool.length - 1),
  };
}

/**
 * Blocks loopback, private RFC1918, link-local, metadata, and IPv6 local addresses.
 */
export function isPrivateOrLoopbackIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (!clean) return true;

  if (clean.includes(':')) {
    if (
      clean === '::1' ||
      clean === '::' ||
      clean.startsWith('fc') ||
      clean.startsWith('fd') ||
      clean.startsWith('fe80:')
    ) {
      return true;
    }
    const v4Mapped = clean.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Mapped) {
      return isPrivateOrLoopbackIp(v4Mapped[1]);
    }
    return false;
  }

  const parts = clean.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

export interface ValidatedRtmpTarget {
  valid: boolean;
  maskedUrl: string | null;
  hostname: string | null;
  error?: string;
}

/**
 * Validates server-side RTMP/RTMPS broadcast target URL and masks stream keys so secrets never leak to UI/logs.
 */
export function validateAndMaskRtmpUrl(rawUrl: string | undefined | null): ValidatedRtmpTarget {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return {
      valid: false,
      maskedUrl: null,
      hostname: null,
      error: 'כתובת RTMP_LIVE_URL אינה מוגדרת עדיין בשרת.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      maskedUrl: null,
      hostname: null,
      error: 'תבנית כתובת RTMP_LIVE_URL אינה תקינה.',
    };
  }

  if (parsed.protocol !== 'rtmp:' && parsed.protocol !== 'rtmps:') {
    return {
      valid: false,
      maskedUrl: null,
      hostname: null,
      error: 'כתובת השידור חייבת להתחיל ב־rtmp:// או rtmps://.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      maskedUrl: null,
      hostname: null,
      error: 'אין לשלב פרטי התחברות בשם המשתמש של כתובת ה־RTMP.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && isPrivateOrLoopbackIp(host)) ||
    (host.includes(':') && isPrivateOrLoopbackIp(host.replace(/^\[|\]$/g, '')))
  ) {
    return {
      valid: false,
      maskedUrl: null,
      hostname: null,
      error: 'יעד RTMP פנימי או מקומי נחסם מטעמי אבטחה.',
    };
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  const appPrefix = segments.length > 1 ? `/${segments[0]}/****` : '/****';
  const portPart = parsed.port ? `:${parsed.port}` : '';
  const maskedUrl = `${parsed.protocol}//${host}${portPart}${appPrefix}`;

  return {
    valid: true,
    maskedUrl,
    hostname: host,
  };
}

/**
 * Pure RGBA pixel renderer for one animation frame of the player's spinning "Preparing Gift..."
 * transparent WebP overlay:
 * - Masks the player's avatar into an anti-aliased circle at the center
 * - Renders a rotating dual-arc futuristic cyan/amber energy conduit ring around the avatar
 * - Keeps outer corners 100% transparent (alpha === 0) for seamless Live overlay compositing
 */
export function renderSpinningAvatarFrameRgba(params: {
  avatarRgba: Uint8Array;
  size: number;
  frameIndex: number;
  totalFrames: number;
}): Uint8Array {
  const { avatarRgba, size, frameIndex, totalFrames } = params;
  const out = new Uint8Array(size * size * 4);
  const cx = (size - 1) * 0.5;
  const cy = (size - 1) * 0.5;

  const avatarRadius = size * 0.31;
  const innerRimRadius = size * 0.335;
  const outerRingInner = size * 0.365;
  const outerRingOuter = size * 0.43;
  const maxGlowRadius = size * 0.475;

  const phase = ((frameIndex % Math.max(1, totalFrames)) / Math.max(1, totalFrames)) * Math.PI * 2;
  const pulse = 0.85 + 0.15 * Math.sin(phase * 2);

  for (let y = 0; y < size; y++) {
    const dy = y - cy;
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const idx = (y * size + x) * 4;

      if (dist > maxGlowRadius) {
        out[idx + 3] = 0;
        continue;
      }

      if (dist <= avatarRadius) {
        const edgeAA = Math.min(1, Math.max(0, avatarRadius - dist + 0.8));
        out[idx] = avatarRgba[idx];
        out[idx + 1] = avatarRgba[idx + 1];
        out[idx + 2] = avatarRgba[idx + 2];
        out[idx + 3] = Math.round(255 * edgeAA);
        continue;
      }

      if (dist > avatarRadius && dist <= innerRimRadius) {
        const rimAlpha = Math.max(0, 1 - Math.abs(dist - (avatarRadius + innerRimRadius) * 0.5) / (size * 0.018));
        out[idx] = 18;
        out[idx + 1] = 212;
        out[idx + 2] = 242;
        out[idx + 3] = Math.round(210 * rimAlpha);
        continue;
      }

      const angle = Math.atan2(dy, dx);
      let relAngle = (angle - phase) % (Math.PI * 2);
      if (relAngle < 0) relAngle += Math.PI * 2;

      // Primary 245-degree rotating plasma conduit arc + secondary counter-arc
      const arcProgress = relAngle / (Math.PI * 1.36);
      const inPrimaryArc = arcProgress <= 1.0;

      let counterAngle = (-angle - phase * 1.5) % (Math.PI * 2);
      if (counterAngle < 0) counterAngle += Math.PI * 2;
      const inCounterArc = counterAngle <= Math.PI * 0.55;

      if (dist >= outerRingInner && dist <= outerRingOuter) {
        const ringCenter = (outerRingInner + outerRingOuter) * 0.5;
        const halfThickness = (outerRingOuter - outerRingInner) * 0.5;
        const radialSoft = Math.max(0, 1 - Math.pow((dist - ringCenter) / halfThickness, 2));

        if (inPrimaryArc) {
          const cometTail = Math.pow(arcProgress, 1.35);
          // Smooth gradient from electric cyan (#06B6D4) to warm reactor amber/rose (#F43F5E) at leading head
          const r = Math.round(6 * (1 - cometTail) + 244 * cometTail);
          const g = Math.round(182 * (1 - cometTail) + 63 * cometTail);
          const b = Math.round(212 * (1 - cometTail) + 94 * cometTail);
          const alpha = Math.min(255, Math.round(255 * radialSoft * (0.28 + 0.72 * cometTail) * pulse));
          out[idx] = r;
          out[idx + 1] = g;
          out[idx + 2] = b;
          out[idx + 3] = alpha;
          continue;
        }

        if (inCounterArc) {
          out[idx] = 56;
          out[idx + 1] = 189;
          out[idx + 2] = 248;
          out[idx + 3] = Math.round(145 * radialSoft);
          continue;
        }

        // Subtle dark-glass conduit track
        out[idx] = 15;
        out[idx + 1] = 23;
        out[idx + 2] = 42;
        out[idx + 3] = Math.round(70 * radialSoft);
        continue;
      }

      // Soft outer plasma halo around the leading arc tip (partial alpha)
      if (dist > outerRingOuter && dist <= maxGlowRadius && inPrimaryArc && arcProgress > 0.55) {
        const haloFalloff = 1 - (dist - outerRingOuter) / (maxGlowRadius - outerRingOuter);
        const tipStrength = (arcProgress - 0.55) / 0.45;
        out[idx] = 244;
        out[idx + 1] = 90;
        out[idx + 2] = 120;
        out[idx + 3] = Math.round(115 * haloFalloff * haloFalloff * tipStrength);
        continue;
      }

      out[idx + 3] = 0;
    }
  }

  return out;
}

