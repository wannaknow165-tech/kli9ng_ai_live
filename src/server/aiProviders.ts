import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type {
  AdaptationMode,
  EffectTemplate,
  EffectsProviderStatus,
  KlingEncodedSpec,
  SmartShotPlan,
} from '../types/effects.ts';
import {
  KLING_HARD_MAX_SEC,
  isAllowedKlingBaseUrl,
  validateAndMaskRtmpUrl,
} from '../utils/effectRules.ts';

export function getEffectiveKlingMaxSec(): number {
  const raw = Number.parseFloat(process.env.KLING_PROVIDER_MAX_SEC || '');
  if (Number.isFinite(raw) && raw >= 2) {
    return Math.min(KLING_HARD_MAX_SEC, raw);
  }
  return KLING_HARD_MAX_SEC;
}

export function getProvidersConfigurationStatus(): EffectsProviderStatus {
  const openaiConfigured = Boolean(process.env.OPENAI_API_KEY?.trim());
  const klingConfigured = Boolean(
    process.env.KLING_API_KEY?.trim() ||
      (process.env.KLING_ACCESS_KEY?.trim() && process.env.KLING_SECRET_KEY?.trim())
  );
  const rtmpCheck = validateAndMaskRtmpUrl(process.env.RTMP_LIVE_URL);
  return {
    openaiConfigured,
    klingConfigured,
    klingMaxSegmentSec: getEffectiveKlingMaxSec(),
    rtmpConfigured: rtmpCheck.valid,
    rtmpMaskedTarget: rtmpCheck.maskedUrl,
    liveWebhookTokenConfigured: Boolean(process.env.LIVE_API_WEBHOOK_TOKEN?.trim()),
  };
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf-8') : input;
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function buildKlingBearerToken(): string {
  const directKey = process.env.KLING_API_KEY?.trim();
  if (directKey) {
    return directKey;
  }

  const accessKey = process.env.KLING_ACCESS_KEY?.trim();
  const secretKey = process.env.KLING_SECRET_KEY?.trim();
  if (!accessKey || !secretKey) {
    throw new Error(
      'חיבור Kling אינו מוגדר עדיין בשרת. הגדר את KLING_ACCESS_KEY ו־KLING_SECRET_KEY (או KLING_API_KEY) בחלונית Settings > Secrets.'
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: accessKey,
      exp: nowSec + 1800,
      nbf: nowSec - 5,
    })
  );
  const signingInput = `${header}.${payload}`;
  const signature = base64UrlEncode(
    crypto.createHmac('sha256', secretKey).update(signingInput).digest()
  );

  return `${signingInput}.${signature}`;
}

function resolveValidatedKlingBaseUrl(): string {
  const configuredBase = (
    process.env.KLING_API_BASE_URL?.trim() || 'https://api.klingai.com'
  ).replace(/\/+$/, '');

  if (!isAllowedKlingBaseUrl(configuredBase)) {
    throw new Error('כתובת KLING_API_BASE_URL אינה ברשימת השרתים המורשים.');
  }
  return configuredBase;
}

export interface GenerateCharacterImageParams {
  participantImagePaths: string[];
  referenceFramePath: string;
  template: EffectTemplate;
  shotPlan: SmartShotPlan;
  adaptationMode: AdaptationMode;
  operatorInstruction: string;
  roleSummary: string;
  outputPngPath: string;
}

/**
 * Section 5 (Mandatory): ALWAYS calls OpenAI (`gpt-image-1`) first with 3 combined inputs:
 * 1. Participant avatar/photo(s)
 * 2. Reference frame from the target gift shot
 * 3. Tailored role & pose instruction (riding posture / full body with visible legs / matched replacement angle)
 * Saves the synthesized character image on disk BEFORE Kling is ever invoked.
 */
export async function generateCharacterRoleImageWithOpenAI(
  params: GenerateCharacterImageParams
): Promise<void> {
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  if (!openaiKey) {
    throw new Error(
      'מפתח OPENAI_API_KEY אינו מוגדר בשרת. הוסף את OPENAI_API_KEY בחלונית Settings > Secrets כדי ש־OpenAI ייצור את דמות המשתתף מהאווטאר.'
    );
  }

  if (
    params.participantImagePaths.length === 0 ||
    params.participantImagePaths.some((p) => !fs.existsSync(p)) ||
    !fs.existsSync(params.referenceFramePath)
  ) {
    throw new Error('אווטאר המשתתף או פריים הייחוס של השוט חסרים בשרת.');
  }

  const [participantBuffers, refFrameBytes] = await Promise.all([
    Promise.all(params.participantImagePaths.map((p) => fsp.readFile(p))),
    fsp.readFile(params.referenceFramePath),
  ]);

  const elementsText = params.template.overlayElements.join(', ');
  const prompt = [
    `Create a single shot-ready vertical 9:16 character image for the live gift "${params.template.name}".`,
    params.participantImagePaths.length > 1
      ? `Input portraits (Images 1..${params.participantImagePaths.length}) are the live participants (${params.roleSummary}) — preserve each participant's recognizable face, skin tone, and identity.`
      : `Image 1 is the live participant portrait (${params.roleSummary}) — preserve their exact recognizable face, facial structure, skin tone, and expression.`,
    'The final reference image is the target frame from the gift shot — match its exact lighting, color palette, camera angle, costume aesthetic, and fantasy rendering quality.',
    params.shotPlan.openaiPosePrompt,
    `Operator instruction: ${params.operatorInstruction || params.template.defaultInstructions[params.adaptationMode]}.`,
    `Gaze direction: ${params.shotPlan.gazeDirection}; scale: ${params.shotPlan.scalePercent}%; keep clean contour details (${elementsText}) ready for Kling video integration.`,
  ].join(' ');

  const form = new FormData();
  form.append('model', 'gpt-image-1');
  form.append('prompt', prompt);
  form.append('size', '1024x1536');

  participantBuffers.forEach((buf, idx) => {
    form.append(
      'image[]',
      new Blob([buf], { type: 'image/png' }),
      `participant_${idx + 1}.png`
    );
  });

  form.append(
    'image[]',
    new Blob([refFrameBytes], { type: 'image/jpeg' }),
    'shot_reference_frame.jpg'
  );

  const response = await fetch('https://api.openai.com/v1/images/edits', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${openaiKey}`,
    },
    body: form,
    signal: AbortSignal.timeout(90000),
  });

  const payload = (await response.json().catch(() => ({}))) as {
    error?: { message?: string; code?: string };
    data?: Array<{ b64_json?: string; url?: string }>;
  };

  if (response.ok) {
    const first = payload.data?.[0];
    if (first?.b64_json) {
      const imgBuf = Buffer.from(first.b64_json, 'base64');
      await fsp.writeFile(params.outputPngPath, imgBuf);
      return;
    }

    if (first?.url && isAllowedOpenAiAssetUrl(first.url)) {
      const imgRes = await fetch(first.url, { signal: AbortSignal.timeout(30000) });
      if (!imgRes.ok) {
        throw new Error('לא ניתן היה להוריד את תמונת הדמות שנוצרה ב־OpenAI.');
      }
      const arr = Buffer.from(await imgRes.arrayBuffer());
      await fsp.writeFile(params.outputPngPath, arr);
      return;
    }
  }

  const errMsg = payload.error?.message || '';
  const shouldFallbackToVisionDalle3 =
    !response.ok &&
    (errMsg.includes('gpt-image-1') ||
      errMsg.toLowerCase().includes('does not exist') ||
      errMsg.toLowerCase().includes('verified') ||
      payload.error?.code === 'model_not_found');

  if (!shouldFallbackToVisionDalle3) {
    throw new Error(
      `שגיאה מ־OpenAI ביצירת הדמות מהאווטאר: ${errMsg || `HTTP ${response.status}`}`
    );
  }

  // Fallback for OpenAI accounts without gpt-image-1 access:
  // 1) Analyze participant avatar(s) + gift reference frame with gpt-4o-mini vision
  // 2) Synthesize vertical 1024x1792 shot-ready character image via dall-e-3 (b64_json)
  const visionContent: Array<Record<string, unknown>> = [
    {
      type: 'text',
      text: [
        'Analyze the attached participant portrait(s) and the final gift shot reference frame.',
        'Write a single detailed English image-generation prompt (max 900 chars) depicting the participant with their exact facial structure, hair, skin tone, age, and expression cast into the costume, armor/robe, lighting, camera angle, and fantasy style of the final reference frame.',
        prompt,
        'Return ONLY the prompt text.',
      ].join(' '),
    },
    ...participantBuffers.map((buf) => ({
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${buf.toString('base64')}` },
    })),
    {
      type: 'image_url',
      image_url: { url: `data:image/jpeg;base64,${refFrameBytes.toString('base64')}` },
    },
  ];

  let synthesizedPrompt = prompt;
  const visionRes = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${openaiKey}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: visionContent }],
      max_tokens: 380,
    }),
    signal: AbortSignal.timeout(45000),
  });

  if (visionRes.ok) {
    const visionJson = (await visionRes.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const extracted = visionJson.choices?.[0]?.message?.content?.trim();
    if (extracted) {
      synthesizedPrompt = `${extracted} Vertical 9:16 full-character composition ready for VFX video compositing.`;
    }
  }

  const dalleRes = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${openaiKey}`,
    },
    body: JSON.stringify({
      model: 'dall-e-3',
      prompt: synthesizedPrompt.slice(0, 3800),
      n: 1,
      size: '1024x1792',
      response_format: 'b64_json',
    }),
    signal: AbortSignal.timeout(90000),
  });

  const dalleJson = (await dalleRes.json().catch(() => ({}))) as {
    error?: { message?: string };
    data?: Array<{ b64_json?: string; url?: string }>;
  };

  if (!dalleRes.ok) {
    throw new Error(
      `שגיאה מ־OpenAI ביצירת הדמות מהאווטאר: ${dalleJson.error?.message || `HTTP ${dalleRes.status}`}`
    );
  }

  const dalleFirst = dalleJson.data?.[0];
  if (dalleFirst?.b64_json) {
    await fsp.writeFile(params.outputPngPath, Buffer.from(dalleFirst.b64_json, 'base64'));
    return;
  }

  if (dalleFirst?.url && isAllowedOpenAiAssetUrl(dalleFirst.url)) {
    const imgRes = await fetch(dalleFirst.url, { signal: AbortSignal.timeout(30000) });
    if (!imgRes.ok) {
      throw new Error('לא ניתן היה להוריד את תמונת הדמות שנוצרה ב־OpenAI.');
    }
    await fsp.writeFile(params.outputPngPath, Buffer.from(await imgRes.arrayBuffer()));
    return;
  }

  throw new Error('OpenAI לא החזיר תמונת דמות תקינה.');
}

function isAllowedOpenAiAssetUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host.endsWith('.blob.core.windows.net') ||
      host.endsWith('.oaiusercontent.com') ||
      host.endsWith('.openai.com')
    );
  } catch {
    return false;
  }
}

export interface SubmitKlingShotParams {
  segmentVideoPublicUrl: string;
  segmentSpec: KlingEncodedSpec;
  characterImageLocalPath: string;
  template: EffectTemplate;
  shotPlan: SmartShotPlan;
  shotLabel: string;
}

/**
 * Submits a verified <= 15s 720x1280 H.264 video segment + OpenAI character image to Kling
 * and immediately returns the persistent `taskId` so the server saves it before polling.
 */
export async function submitKlingShotEditTask(
  params: SubmitKlingShotParams
): Promise<string> {
  if (!fs.existsSync(params.characterImageLocalPath)) {
    throw new Error('לא ניתן לשלוח ל־Kling לפני שתמונת הדמות מ־OpenAI נשמרה בשרת.');
  }
  if (params.segmentSpec.durationSec > KLING_HARD_MAX_SEC + 0.35) {
    throw new Error(
      `קטע הווידאו (${params.segmentSpec.durationSec}s) ארוך מתקרת 15 השניות המותרת ל־Kling.`
    );
  }

  const token = buildKlingBearerToken();
  const baseUrl = resolveValidatedKlingBaseUrl();
  const charImgBase64 = (
    await fsp.readFile(params.characterImageLocalPath)
  ).toString('base64');

  const editPrompt = [
    params.shotPlan.klingMotionPrompt,
    `Shot segment: ${params.shotLabel}.`,
    `Placement anchor: (${Math.round(params.shotPlan.positionX * 100)}%, ${Math.round(
      params.shotPlan.positionY * 100
    )}%), scale ${params.shotPlan.scalePercent}%, layer ${params.shotPlan.layerOrder}.`,
    `Preserve original camera motion, timing, lighting, and surrounding VFX (${params.template.overlayElements.join(', ')}).`,
  ].join(' ');

  const createRes = await fetch(`${baseUrl}/v1/videos/omni-video`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      model_name: 'kling-video-o1',
      prompt: editPrompt,
      image_list: [{ image: charImgBase64 }],
      video_list: [
        {
          video_url: params.segmentVideoPublicUrl,
          refer_type: 'base',
          keep_original_sound: 'yes',
        },
      ],
      mode: 'pro',
    }),
    signal: AbortSignal.timeout(45000),
  });

  const createJson = (await createRes.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: { task_id?: string };
  };

  if (!createRes.ok || (typeof createJson.code === 'number' && createJson.code !== 0)) {
    throw new Error(
      `שגיאה בשליחת הקטע ל־Kling: ${createJson.message || `HTTP ${createRes.status}`}`
    );
  }

  const taskId = createJson.data?.task_id;
  if (!taskId || !/^[a-zA-Z0-9_-]{1,80}$/.test(taskId)) {
    throw new Error('Kling לא החזיר מזהה משימה תקין.');
  }

  return taskId;
}

/**
 * Polls an existing Kling `taskId` (including across page reloads / server restarts)
 * and writes the resulting MP4 to `outputEditedMp4Path`.
 */
export async function pollKlingShotEditTask(params: {
  taskId: string;
  outputEditedMp4Path: string;
}): Promise<void> {
  const baseUrl = resolveValidatedKlingBaseUrl();

  for (let attempt = 0; attempt < 54; attempt++) {
    await new Promise((r) => setTimeout(r, 5000));

    const pollToken = buildKlingBearerToken();
    const pollRes = await fetch(
      `${baseUrl}/v1/videos/omni-video/${encodeURIComponent(params.taskId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${pollToken}`,
        },
        signal: AbortSignal.timeout(20000),
      }
    );

    if (!pollRes.ok) continue;

    const pollJson = (await pollRes.json().catch(() => ({}))) as {
      data?: {
        task_status?: string;
        task_status_msg?: string;
        task_result?: {
          videos?: Array<{ url?: string }>;
        };
      };
    };

    const status = pollJson.data?.task_status;
    if (status === 'failed') {
      throw new Error(
        `עריכת השוט ב־Kling נכשלה: ${pollJson.data?.task_status_msg || 'שגיאה במשימה'}`
      );
    }

    if (status === 'succeed') {
      const resultVideoUrl = pollJson.data?.task_result?.videos?.[0]?.url;
      if (!resultVideoUrl || !resultVideoUrl.startsWith('https://')) {
        throw new Error('Kling סיים את העריכה אך לא החזיר כתובת וידאו תקינה.');
      }

      const dlRes = await fetch(resultVideoUrl, { signal: AbortSignal.timeout(60000) });
      if (!dlRes.ok) {
        throw new Error('שגיאה בהורדת הווידאו הערוך מ־Kling.');
      }
      const videoBuf = Buffer.from(await dlRes.arrayBuffer());
      await fsp.writeFile(params.outputEditedMp4Path, videoBuf);
      return;
    }
  }

  throw new Error('תם הזמן המוקצב להמתנה לתוצאת הווידאו מ־Kling.');
}
