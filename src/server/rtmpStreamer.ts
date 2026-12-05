import { spawn } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import type { RtmpDispatchStatus } from '../types/effects.ts';
import { isPrivateOrLoopbackIp, validateAndMaskRtmpUrl } from '../utils/effectRules.ts';

export interface RtmpPushOutcome {
  status: RtmpDispatchStatus;
  maskedTargetUrl: string;
  message: string;
}

/**
 * Streams an MP4 gift video to the configured live RTMP/RTMPS ingest endpoint via ffmpeg (`-re -f flv`),
 * enforcing strict DNS/IP validation and never exposing raw stream keys in logs or responses.
 */
export async function streamMp4ToLiveRtmp(videoFilePath: string): Promise<RtmpPushOutcome> {
  if (!fs.existsSync(videoFilePath)) {
    return {
      status: 'failed',
      maskedTargetUrl: 'לא זמין',
      message: 'קובץ הווידאו לשידור RTMP לא נמצא באחסון השרת.',
    };
  }

  const rawRtmpUrl = process.env.RTMP_LIVE_URL?.trim() || '';
  const check = validateAndMaskRtmpUrl(rawRtmpUrl);

  if (!rawRtmpUrl) {
    return {
      status: 'unconfigured',
      maskedTargetUrl: 'ממתין ל־RTMP_LIVE_URL ב־Secrets',
      message:
        'המתנה מוכנה ומוצגת בבמת הלייב — להזרמת RTMP אוטומטית החוצה הגדר RTMP_LIVE_URL ב־Settings > Secrets.',
    };
  }

  if (!check.valid || !check.hostname || !check.maskedUrl) {
    return {
      status: 'failed',
      maskedTargetUrl: check.maskedUrl || 'כתובת חסומה',
      message: check.error || 'כתובת RTMP_LIVE_URL אינה תקינה.',
    };
  }

  // Resolve DNS and block loopback / private / link-local addresses
  try {
    const records = await dns.lookup(check.hostname, { all: true });
    if (!records.length || records.some((r) => isPrivateOrLoopbackIp(r.address))) {
      return {
        status: 'failed',
        maskedTargetUrl: check.maskedUrl,
        message: 'כתובת שרת ה־RTMP מצביעה לרשת פנימית ונחסמה מטעמי אבטחה.',
      };
    }
  } catch {
    return {
      status: 'failed',
      maskedTargetUrl: check.maskedUrl,
      message: `לא ניתן היה לאמת את דומיין שרת ה־RTMP (${check.hostname}).`,
    };
  }

  return new Promise<RtmpPushOutcome>((resolve) => {
    const proc = spawn('ffmpeg', [
      '-v',
      'error',
      '-re',
      '-i',
      videoFilePath,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-tune',
      'zerolatency',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '48',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-ar',
      '44100',
      '-f',
      'flv',
      rawRtmpUrl,
    ]);

    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill('SIGTERM');
      resolve({
        status: 'failed',
        maskedTargetUrl: check.maskedUrl!,
        message: 'תם הזמן הקצוב לשידור ה־RTMP (90 שניות).',
      });
    }, 90_000);

    let stderrText = '';
    proc.stderr.on('data', (chunk: Buffer) => {
      if (stderrText.length < 400) {
        stderrText += chunk.toString('utf-8');
      }
    });

    proc.on('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve({
        status: 'failed',
        maskedTargetUrl: check.maskedUrl!,
        message: 'שגיאה בהפעלת משדר הווידאו ל־RTMP.',
      });
    });

    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (code === 0) {
        resolve({
          status: 'sent',
          maskedTargetUrl: check.maskedUrl!,
          message: `המתנה שודרה בהצלחה ללייב דרך RTMP (${check.maskedUrl}).`,
        });
      } else {
        resolve({
          status: 'failed',
          maskedTargetUrl: check.maskedUrl!,
          message: `שידור ה־RTMP ליעד ${check.maskedUrl} הסתיים בקוד שגיאה (${code ?? -1}). בדוק ששרת ה־RTMP מאזין לשידור.`,
        });
      }
    });
  });
}
