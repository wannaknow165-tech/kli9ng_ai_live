import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSmartShotPlan,
  computeFrameAlphaMatte,
  detectSafeImageMime,
  detectSafeVideoMime,
  isAllowedKlingBaseUrl,
  isPrivateOrLoopbackIp,
  parseWebpTransparencyHeader,
  pickNextGiftForPlayer,
  renderSpinningAvatarFrameRgba,
  splitShotsForKlingLimit,
  validateAndMaskRtmpUrl,
} from './effectRules';
import type { EffectTemplate } from '../types/effects';

test('parseWebpTransparencyHeader detects animated WebP with true alpha channel', () => {
  const buf = new Uint8Array(30);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  buf.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  buf[20] = 0x12; // Alpha + Animation
  buf[24] = 0x67;
  buf[25] = 0x01;
  buf[26] = 0x00;
  buf[27] = 0x7f;
  buf[28] = 0x02;
  buf[29] = 0x00;

  const parsed = parseWebpTransparencyHeader(buf);
  assert.equal(parsed.isWebp, true);
  assert.equal(parsed.hasAlphaChannel, true);
  assert.equal(parsed.isAnimated, true);
  assert.equal(parsed.width, 360);
  assert.equal(parsed.height, 640);
});

test('computeFrameAlphaMatte exposes interior gaps (e.g. between raised arm and body) to alpha=0', () => {
  const width = 50;
  const height = 60;
  const rgba = new Uint8Array(width * height * 4);

  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = 80;
    rgba[i * 4 + 1] = 140;
    rgba[i * 4 + 2] = 200;
    rgba[i * 4 + 3] = 255;
  }

  for (let y = 20; y < 50; y++) {
    for (let x = 20; x < 30; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx] = 230;
      rgba[idx + 1] = 180;
      rgba[idx + 2] = 60;
    }
  }
  for (let y = 20; y < 40; y++) {
    for (let x = 10; x < 15; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx] = 230;
      rgba[idx + 1] = 180;
      rgba[idx + 2] = 60;
    }
  }

  computeFrameAlphaMatte(rgba, width, height, {
    colorTolerance: 28,
    featherPx: 0,
  });

  assert.equal(rgba[(30 * width + 25) * 4 + 3], 255);
  assert.equal(rgba[(30 * width + 12) * 4 + 3], 255);
  assert.equal(rgba[(30 * width + 17) * 4 + 3], 0);
});

test('splitShotsForKlingLimit enforces <= 15s ceiling (or shorter provider cap)', () => {
  const split = splitShotsForKlingLimit(
    [
      {
        id: 'long_shot',
        label: 'שוט ארוך',
        startSec: 0,
        endSec: 34,
        hasCharacter: true,
      },
    ],
    34,
    15
  );

  assert.equal(split.length, 3);
  assert.equal(split[0].startSec, 0);
  assert.equal(split[0].endSec, 15);
  assert.equal(split[1].startSec, 15);
  assert.equal(split[1].endSec, 30);
  assert.equal(split[2].startSec, 30);
  assert.equal(split[2].endSec, 34);
  assert.equal(split.every((s) => s.endSec - s.startSec <= 15), true);
});

test('buildSmartShotPlan selects riding posture on wolf vs joining on left side', () => {
  const mockTemplate: EffectTemplate = {
    id: 'gift_3',
    name: 'מלכת השלג והזאב',
    giftGroup: 'primary_gift',
    sourceOrigin: 'tiktok_link',
    rawSourceUrl: 'https://vt.tiktok.com/ZSstNyjxt/',
    rawDurationSec: 64,
    cleanVideoUrl: '/api/effects/media/clean/gift_3',
    referenceFrameUrl: '/api/effects/media/ref/gift_3',
    durationSec: 11.4,
    width: 720,
    height: 1280,
    trimStartSec: 0.5,
    trimEndSec: 11.4,
    cropTopPercent: 0,
    cropBottomPercent: 0,
    referenceTimestampSec: 5.0,
    defaultInstructions: {
      replace: 'החלף את דמות השלג במשתתפת.',
      join: 'צרף את המשתתף לצד הזאב.',
      ride: 'הושב את המשתתפת על הזאב בשלג.',
    },
    detectedTargets: [
      {
        id: 't_wolf',
        label: 'הזאב בשלג',
        kind: 'creature',
        shotId: 's_wolf',
        x: 0.55,
        y: 0.62,
        width: 0.4,
        height: 0.35,
        recommendedMode: 'ride',
        motionSummary: 'ריצה ופנייה בשלג לאור הירח',
      },
      {
        id: 't_queen',
        label: 'דמות השלג הראשית',
        kind: 'character',
        shotId: 's_queen',
        x: 0.5,
        y: 0.48,
        width: 0.55,
        height: 0.75,
        recommendedMode: 'replace',
        motionSummary: 'סיבוב גלימת פרווה לבנה',
      },
    ],
    shots: [
      { id: 's_wolf', label: 'ריצת הזאב בשלג', startSec: 1.0, endSec: 3.8, hasCharacter: true, referenceTimestampSec: 2.4 },
      { id: 's_queen', label: 'דמות השלג בתקריב', startSec: 3.8, endSec: 11.4, hasCharacter: true, referenceTimestampSec: 6.0 },
    ],
    overlayElements: ['פרווה', 'גלימה', 'שלג'],
    maskSettings: {
      colorTolerance: 32,
      featherPx: 1,
      stageAnchorX: 0.5,
      stageAnchorY: 0.5,
      stageScalePercent: 95,
      markers: [],
    },
    createdAt: '2026-12-04T17:00:00.000Z',
  };

  const ridePlan = buildSmartShotPlan({
    template: mockTemplate,
    mode: 'ride',
    instruction: 'תושיב אותה על הזאב כשהוא פונה',
  });
  assert.equal(ridePlan.shotId, 's_wolf');
  assert.equal(ridePlan.openaiPosePrompt.includes('seated riding posture'), true);

  const joinLeftPlan = buildSmartShotPlan({
    template: mockTemplate,
    mode: 'join',
    instruction: 'כשהזאב נעצר בשלג, צרף את המשתתף משמאל',
  });
  assert.equal(joinLeftPlan.positionX < 0.55, true);
  assert.equal(joinLeftPlan.openaiPosePrompt.includes('legs visible'), true);
});

test('detectSafeImageMime and detectSafeVideoMime validate magic bytes safely', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  assert.equal(detectSafeImageMime(png), 'image/png');
  assert.equal(detectSafeImageMime(new TextEncoder().encode('<script>')), null);

  const mp4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);
  assert.equal(detectSafeVideoMime(mp4), 'video/mp4');
  assert.equal(isAllowedKlingBaseUrl('https://api.klingai.com'), true);
});

test('pickNextGiftForPlayer tracks offered gifts per player without repeating until cycle completes', () => {
  const baseTpl = (id: string, category: 'replace' | 'join' | 'ride'): EffectTemplate => ({
    id,
    name: id,
    category,
    giftGroup: 'custom_gift',
    sourceOrigin: 'tiktok_link',
    rawSourceUrl: 'https://vt.tiktok.com/ZSstNm9mM/',
    rawDurationSec: 10,
    cleanVideoUrl: `/api/effects/media/clean/${id}`,
    referenceFrameUrl: `/api/effects/media/ref/${id}`,
    durationSec: 6,
    width: 720,
    height: 1280,
    trimStartSec: 0,
    trimEndSec: 6,
    cropTopPercent: 0,
    cropBottomPercent: 0,
    referenceTimestampSec: 2,
    defaultInstructions: { replace: 'a', join: 'b', ride: 'c' },
    detectedTargets: [],
    shots: [],
    overlayElements: [],
    maskSettings: {
      colorTolerance: 30,
      featherPx: 1,
      stageAnchorX: 0.5,
      stageAnchorY: 0.5,
      stageScalePercent: 95,
      markers: [],
    },
    createdAt: '2026-12-04T18:00:00.000Z',
  });

  const templates = [baseTpl('g1', 'replace'), baseTpl('g2', 'replace'), baseTpl('g3', 'ride')];

  const offer1 = pickNextGiftForPlayer({
    templates,
    category: 'replace',
    alreadyOfferedGiftIds: [],
  });
  assert.equal(offer1.gift?.id, 'g1');
  assert.equal(offer1.isCycleReset, false);

  const offer2 = pickNextGiftForPlayer({
    templates,
    category: 'replace',
    alreadyOfferedGiftIds: ['g1'],
  });
  assert.equal(offer2.gift?.id, 'g2');
  assert.equal(offer2.isCycleReset, false);

  const offer3Cycle = pickNextGiftForPlayer({
    templates,
    category: 'replace',
    alreadyOfferedGiftIds: ['g1', 'g2'],
  });
  assert.equal(offer3Cycle.gift?.id, 'g1');
  assert.equal(offer3Cycle.isCycleReset, true);
});

test('validateAndMaskRtmpUrl masks stream keys and blocks private/loopback targets', () => {
  const ok = validateAndMaskRtmpUrl('rtmps://push.live-stream.example.com/live/super_secret_key_999');
  assert.equal(ok.valid, true);
  assert.equal(ok.maskedUrl, 'rtmps://push.live-stream.example.com/live/****');
  assert.equal(ok.maskedUrl?.includes('super_secret_key_999'), false);

  const blockedLocal = validateAndMaskRtmpUrl('rtmp://127.0.0.1/live/stream');
  assert.equal(blockedLocal.valid, false);
  assert.equal(isPrivateOrLoopbackIp('192.168.1.25'), true);
  assert.equal(isPrivateOrLoopbackIp('169.254.169.254'), true);
  assert.equal(isPrivateOrLoopbackIp('8.8.8.8'), false);
});

test('renderSpinningAvatarFrameRgba preserves circular avatar center, rotating ring, and alpha=0 corners', () => {
  const size = 64;
  const avatar = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    avatar[i * 4] = 200;
    avatar[i * 4 + 1] = 120;
    avatar[i * 4 + 2] = 90;
    avatar[i * 4 + 3] = 255;
  }

  const f0 = renderSpinningAvatarFrameRgba({ avatarRgba: avatar, size, frameIndex: 0, totalFrames: 16 });
  const f4 = renderSpinningAvatarFrameRgba({ avatarRgba: avatar, size, frameIndex: 4, totalFrames: 16 });

  // Outer corner (0,0) is 100% transparent
  assert.equal(f0[3], 0);
  // Center pixel (32,32) preserves avatar opaque face
  const centerIdx = (32 * size + 32) * 4;
  assert.equal(f0[centerIdx], 200);
  assert.equal(f0[centerIdx + 3], 255);
  // Ring rotates across frames (ring sample at x=56, y=32 changes between frame 0 and frame 4)
  const ringSample = (32 * size + 56) * 4;
  assert.notEqual(f0[ringSample + 3], f4[ringSample + 3]);
});

