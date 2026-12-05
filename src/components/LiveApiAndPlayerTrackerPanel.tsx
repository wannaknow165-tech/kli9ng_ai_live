import React, { useMemo, useState } from 'react';
import {
  Loader2,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Terminal,
  UserPlus,
} from 'lucide-react';
import type {
  AdaptationMode,
  EffectTemplate,
  EffectsProviderStatus,
  LiveParticipant,
  PipelineJob,
  PlayerTrackingRecord,
  RtmpBroadcastRecord,
} from '../types/effects';
import { pickNextGiftForPlayer } from '../utils/effectRules';

interface LiveApiAndPlayerTrackerPanelProps {
  templates: EffectTemplate[];
  participants: LiveParticipant[];
  playerLedger: PlayerTrackingRecord[];
  rtmpBroadcasts: RtmpBroadcastRecord[];
  providers: EffectsProviderStatus;
  activeCategory: 'all' | AdaptationMode;
  selectedGiftId: string;
  selectedParticipantId: string;
  onSelectParticipant: (id: string) => void;
  onSelectGift: (id: string) => void;
  onApiTriggerCompleted: (payload: {
    job: PipelineJob;
    player: LiveParticipant;
    ledgerRecord: PlayerTrackingRecord;
    selectedGift: EffectTemplate;
    preparingOverlayWebpUrl: string;
  }) => void;
  onRtmpBroadcastCompleted: (payload: {
    broadcast: RtmpBroadcastRecord;
    playerLedger: PlayerTrackingRecord[];
    rtmpBroadcasts: RtmpBroadcastRecord[];
  }) => void;
}

const CATEGORY_LABELS: Record<AdaptationMode, string> = {
  replace: 'החלפת דמות',
  join: 'צירוף דמות',
  ride: 'רכיבה על יצור או עצם',
};

const RTMP_STATUS_LABELS: Record<string, string> = {
  idle: 'ממתין לשידור',
  queued: 'בתור לשידור',
  streaming: 'משדר כעת ב־RTMP',
  sent: 'שודר ללייב',
  failed: 'שגיאת שידור',
  unconfigured: 'ממתין להגדרת שרת RTMP',
};

export const LiveApiAndPlayerTrackerPanel: React.FC<LiveApiAndPlayerTrackerPanelProps> = ({
  templates,
  participants,
  playerLedger,
  rtmpBroadcasts,
  providers,
  activeCategory,
  selectedGiftId,
  selectedParticipantId,
  onSelectParticipant,
  onSelectGift,
  onApiTriggerCompleted,
  onRtmpBroadcastCompleted,
}) => {
  const [triggeringPlayerId, setTriggeringPlayerId] = useState<string | null>(null);
  const [pushingRtmp, setPushingRtmp] = useState(false);
  const [panelMessage, setPanelMessage] = useState<{
    kind: 'info' | 'error';
    text: string;
  } | null>(null);

  // Quick inline test-player registration via API (uses existing local avatar or uploaded photo — zero secrets)
  const [showNewPlayerRow, setShowNewPlayerRow] = useState(false);
  const [newPlayerName, setNewPlayerName] = useState('');
  const [newPlayerHandle, setNewPlayerHandle] = useState('');
  const [addingNewPlayer, setAddingNewPlayer] = useState(false);

  const effectiveCategory: AdaptationMode =
    activeCategory === 'all' ? 'replace' : activeCategory;

  const templateNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const tpl of templates) {
      map.set(tpl.id, tpl.name);
    }
    return map;
  }, [templates]);

  const handleTriggerApiOffer = async (player: {
    participantId?: string;
    playerId?: string;
    playerName?: string;
    playerHandle?: string;
    avatarUrl?: string;
  }) => {
    const busyKey = player.participantId || player.playerId || 'new';
    setTriggeringPlayerId(busyKey);
    setPanelMessage(null);
    try {
      const res = await fetch('/api/live/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          participantId: player.participantId,
          playerId: player.playerId,
          playerName: player.playerName,
          playerHandle: player.playerHandle,
          avatarUrl: player.avatarUrl,
          category: effectiveCategory,
          autoPushRtmp: true,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload.error || 'שגיאה בהפעלת הצעת המתנה ב־API.');
      }

      onApiTriggerCompleted(payload);
      setPanelMessage({
        kind: 'info',
        text: `ה־API החזיר מיד WebP שקוף ומסתובב עבור ${payload.player.name} ובחר את המתנה ״${payload.selectedGift.name}״ (בסיום תשודר אוטומטית ב־RTMP).`,
      });
    } catch (err) {
      setPanelMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'שגיאה בקריאה ל־API הלייב.',
      });
    } finally {
      setTriggeringPlayerId(null);
    }
  };

  const handleAddAndTriggerNewPlayer = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newPlayerName.trim();
    if (!cleanName) {
      setPanelMessage({ kind: 'error', text: 'נא להזין שם שחקן לבדיקת ה־API.' });
      return;
    }
    setAddingNewPlayer(true);
    setPanelMessage(null);
    try {
      const cleanHandle =
        newPlayerHandle.trim().replace(/^@+/, '') ||
        `player_${Date.now().toString(36).slice(-4)}`;
      const fallbackAvatarParticipant =
        participants.find((p) => p.id === selectedParticipantId) || participants[0];

      // Clone an existing local avatar via data fetch or pass participant reference cleanly
      let avatarDataUrl: string | undefined;
      if (fallbackAvatarParticipant?.avatarUrl) {
        const imgRes = await fetch(fallbackAvatarParticipant.avatarUrl);
        if (imgRes.ok) {
          const blob = await imgRes.blob();
          avatarDataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('שגיאה בהכנת אווטאר השחקן.'));
            reader.readAsDataURL(blob);
          });
        }
      }

      const res = await fetch('/api/live/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playerName: cleanName,
          playerHandle: cleanHandle,
          avatarDataUrl,
          category: effectiveCategory,
          autoPushRtmp: true,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload.error || 'שגיאה ברישום השחקן והפעלת ה־API.');
      }

      setNewPlayerName('');
      setNewPlayerHandle('');
      setShowNewPlayerRow(false);
      onApiTriggerCompleted(payload);
      setPanelMessage({
        kind: 'info',
        text: `שחקן חדש (${payload.player.name}) נקלט ב־API — הוחזר WebP מסתובב מיידי והחלה הפקת ״${payload.selectedGift.name}״.`,
      });
    } catch (err) {
      setPanelMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'שגיאה בהוספת שחקן ב־API.',
      });
    } finally {
      setAddingNewPlayer(false);
    }
  };

  const handleManualRtmpPush = async () => {
    setPushingRtmp(true);
    setPanelMessage(null);
    try {
      const res = await fetch('/api/live/rtmp/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          giftId: selectedGiftId || templates[0]?.id,
          playerId: selectedParticipantId || undefined,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload.error || 'שגיאה בשידור הווידאו ל־RTMP.');
      }
      onRtmpBroadcastCompleted(payload);
      setPanelMessage({
        kind: payload.broadcast?.status === 'failed' ? 'error' : 'info',
        text: payload.broadcast?.message || 'פקודת שידור ה־RTMP בוצעה.',
      });
    } catch (err) {
      setPanelMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'שגיאה בשליחת שידור RTMP.',
      });
    } finally {
      setPushingRtmp(false);
    }
  };

  return (
    <section
      aria-labelledby="live-api-factory-heading"
      className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch"
    >
      {/* Right 7 Columns: Per-Player API Offer Ledger & Immediate Spinning WebP Tracker */}
      <div className="xl:col-span-7 bg-white dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 flex flex-col justify-between gap-4">
        <div className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2
                id="live-api-factory-heading"
                className="font-display text-base sm:text-lg font-bold text-slate-950 dark:text-slate-50"
              >
                מעקב הצעות לשחקנים ב־API ואנימציית הכנה מסתובבת
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                המערכת זוכרת אילו מתנות כבר הוצעו לכל שחקן, בוחרת מתנה חדשה בקטגוריית{' '}
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {CATEGORY_LABELS[effectiveCategory]}
                </span>
                , ומחזירה מיד ב־API אווטאר מסתובב שקוף בזמן ההכנה.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowNewPlayerRow((v) => !v)}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-cyan-500/70 text-xs font-medium text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <UserPlus className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
              <span>דמה קריאת שחקן חדש ב־API</span>
            </button>
          </div>

          {showNewPlayerRow && (
            <form
              onSubmit={handleAddAndTriggerNewPlayer}
              className="pt-3 border-t border-slate-200 dark:border-slate-800/80 flex flex-wrap items-end gap-3"
            >
              <div className="flex-1 min-w-[150px]">
                <label
                  htmlFor="api-new-player-name"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  שם שחקן מהלייב
                </label>
                <input
                  id="api-new-player-name"
                  type="text"
                  required
                  value={newPlayerName}
                  onChange={(e) => setNewPlayerName(e.target.value)}
                  placeholder="למשל: איתי כהן"
                  className="w-full h-9 px-3 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#070B14] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>

              <div className="w-40">
                <label
                  htmlFor="api-new-player-handle"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  מזהה משתמש (@)
                </label>
                <input
                  id="api-new-player-handle"
                  type="text"
                  dir="ltr"
                  value={newPlayerHandle}
                  onChange={(e) => setNewPlayerHandle(e.target.value)}
                  placeholder="@itay_live"
                  className="w-full h-9 px-3 text-xs font-mono-tabular rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#070B14] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>

              <button
                type="submit"
                disabled={addingNewPlayer}
                className="h-9 px-4 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 cursor-pointer whitespace-nowrap"
              >
                {addingNewPlayer ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>שלח אווטאר ב־API והצע מתנה</span>
              </button>
            </form>
          )}

          {panelMessage && (
            <div
              role={panelMessage.kind === 'error' ? 'alert' : 'status'}
              className={`px-3.5 py-2.5 rounded-xl text-xs border ${
                panelMessage.kind === 'error'
                  ? 'border-red-300 dark:border-red-900/80 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                  : 'border-cyan-300 dark:border-cyan-800/80 bg-cyan-50/70 dark:bg-cyan-950/30 text-slate-900 dark:text-cyan-100'
              }`}
            >
              {panelMessage.text}
            </div>
          )}

          {/* High-Density Player Offer Ledger Rows (Hairline Dividers, Zero Static Pills) */}
          <div
            data-testid="player-offer-ledger"
            className="divide-y divide-slate-200 dark:divide-slate-800/80 border-t border-b border-slate-200 dark:border-slate-800/80"
          >
            {playerLedger.map((rec) => {
              const isSelected = rec.playerId === selectedParticipantId;
              const isTriggering = triggeringPlayerId === rec.playerId;
              const nextOffer = pickNextGiftForPlayer({
                templates,
                category: effectiveCategory,
                alreadyOfferedGiftIds: rec.offeredGiftIds,
              });
              const offeredNames = rec.offeredGiftIds
                .map((id) => templateNameById.get(id) || id)
                .slice(-3);

              return (
                <div
                  key={rec.playerId}
                  onClick={() => onSelectParticipant(rec.playerId)}
                  className={`py-3 px-2 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-cyan-50/60 dark:bg-cyan-950/20'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-900/40'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    {/* Shows live spinning transparent WebP while preparing, or avatar when idle */}
                    {rec.activePreparingWebpUrl ? (
                      <img
                        src={rec.activePreparingWebpUrl}
                        alt={`אנימציית הכנה מסתובבת עבור ${rec.playerName}`}
                        referrerPolicy="no-referrer"
                        className="w-11 h-11 object-contain shrink-0"
                      />
                    ) : (
                      <img
                        src={rec.avatarUrl}
                        alt={rec.playerName}
                        referrerPolicy="no-referrer"
                        className="w-10 h-10 rounded-full object-cover bg-slate-800 border border-slate-300 dark:border-slate-700 shrink-0"
                      />
                    )}

                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="font-semibold text-slate-950 dark:text-slate-100 truncate">
                          {rec.playerName}
                        </span>
                        <span aria-hidden="true" className="text-slate-400">
                          ·
                        </span>
                        <span
                          dir="ltr"
                          className="font-mono-tabular text-slate-500 dark:text-slate-400"
                        >
                          @{rec.playerHandle}
                        </span>
                        <span aria-hidden="true" className="text-slate-400">
                          ·
                        </span>
                        <span className="font-mono-tabular text-cyan-700 dark:text-cyan-300">
                          הוצעו: {rec.offeredGiftIds.length} מתנות
                        </span>
                        {rec.rtmpSentCount > 0 && (
                          <>
                            <span aria-hidden="true" className="text-slate-400">
                              ·
                            </span>
                            <span className="font-mono-tabular text-emerald-700 dark:text-emerald-400">
                              שודרו ב־RTMP: {rec.rtmpSentCount}
                            </span>
                          </>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {rec.activePreparingWebpUrl ? (
                          <span className="text-cyan-700 dark:text-cyan-300 font-medium">
                            פעיל כעת: מחזיר WebP מסתובב ב־API ומייצר וידאו...
                          </span>
                        ) : offeredNames.length > 0 ? (
                          <span className="truncate">
                            כבר הוצעו לשחקן: {offeredNames.join(' · ')}
                          </span>
                        ) : (
                          <span>טרם הוצעה מתנה לשחקן זה</span>
                        )}

                        {nextOffer.gift && (
                          <>
                            <span aria-hidden="true">·</span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectGift(nextOffer.gift!.id);
                              }}
                              className="text-slate-700 dark:text-slate-300 hover:text-cyan-500 dark:hover:text-cyan-300 underline-offset-2 hover:underline truncate cursor-pointer"
                            >
                              ההצעה הבאה: {nextOffer.gift.name}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isTriggering}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectParticipant(rec.playerId);
                        void handleTriggerApiOffer({ participantId: rec.playerId });
                      }}
                      className="px-3.5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 cursor-pointer whitespace-nowrap"
                    >
                      {isTriggering ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>הצע מתנה ב־API</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          כל לחיצה על ״הצע מתנה ב־API״ בוחרת עבור השחקן מתנה שטרם הוצעה לו מתוך הקטגוריה, מייצרת תוך שבריר שנייה קובץ WebP שקוף ומסתובב עם האווטאר שלו, ובסיום שולחת את הסרטון המוכן לשידור RTMP.
        </p>
      </div>

      {/* Left 5 Columns: Live RTMP Uplink Streamer & External API Endpoint Reference */}
      <div className="xl:col-span-5 bg-white dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 flex flex-col justify-between gap-4">
        <div className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-base sm:text-lg font-bold text-slate-950 dark:text-slate-50">
                שידור חי ב־RTMP וחיבור API חיצוני
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                <span>יעד שידור בשרת:</span>
                {providers.rtmpConfigured && providers.rtmpMaskedTarget ? (
                  <span
                    dir="ltr"
                    className="font-mono-tabular text-emerald-700 dark:text-emerald-400"
                  >
                    {providers.rtmpMaskedTarget}
                  </span>
                ) : (
                  <span>מוגדר דרך RTMP_LIVE_URL בהגדרות השרת</span>
                )}
              </p>
            </div>

            <button
              type="button"
              disabled={pushingRtmp}
              onClick={handleManualRtmpPush}
              className="px-3.5 py-2 rounded-xl border border-rose-500/70 bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 cursor-pointer whitespace-nowrap"
            >
              {pushingRtmp ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Radio className="w-3.5 h-3.5" />
              )}
              <span>שדר ב־RTMP ללייב</span>
            </button>
          </div>

          {/* API Contract Preview (LTR Monospace) */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#070B14] p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-300">
                <Terminal className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
                <span>קריאת API בזמן אמת מהלייב</span>
              </span>
              <span dir="ltr" className="font-mono-tabular text-cyan-700 dark:text-cyan-300">
                POST /api/live/trigger
              </span>
            </div>
            <pre
              dir="ltr"
              className="text-[11px] leading-relaxed font-mono-tabular text-slate-700 dark:text-slate-300 overflow-x-auto"
            >{`{
  "playerId": "player_402",
  "playerName": "Noa",
  "avatarUrl": "https://.../avatar.jpg",
  "category": "${effectiveCategory}",
  "autoPushRtmp": true
}
// -> 202 Accepted (<0.5s):
// { "preparingOverlayWebpUrl": ".../preparing_player_402.webp" }
// -> On finish: streams H.264/AAC FLV directly to RTMP_LIVE_URL`}</pre>
          </div>

          {/* Recent RTMP Broadcast Dispatches */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                יומן שידורי RTMP אחרונים ({rtmpBroadcasts.length})
              </span>
              <span className="text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
                <RefreshCw className="w-3 h-3" />
                <span>אוטומטי בסיום כל הפקה</span>
              </span>
            </div>

            {rtmpBroadcasts.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-3 border-t border-slate-200 dark:border-slate-800/80">
                טרם בוצע שידור RTMP בסשן זה. לחץ על ״שדר ב־RTMP ללייב״ או הפעל הצעת API לשחקן.
              </p>
            ) : (
              <div
                data-testid="rtmp-broadcast-log"
                className="divide-y divide-slate-200 dark:divide-slate-800/80 border-t border-slate-200 dark:border-slate-800/80 max-h-44 overflow-y-auto"
              >
                {rtmpBroadcasts.slice(0, 6).map((b) => (
                  <div key={b.id} className="py-2 text-xs space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                        {b.giftName}
                        {b.playerName ? ` · ${b.playerName}` : ''}
                      </span>
                      <span
                        className={`font-mono-tabular whitespace-nowrap ${
                          b.status === 'sent'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : b.status === 'failed'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {RTMP_STATUS_LABELS[b.status] || b.status}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {b.message}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800/80 text-[11px] text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1">
            <Play className="w-3 h-3 text-cyan-600 dark:text-cyan-400" />
            <span>מפתחות RTMP ו־API נשמרים מוצפנים בצד השרת בלבד</span>
          </span>
          <span dir="ltr" className="font-mono-tabular">
            FLV · H.264 · AAC
          </span>
        </div>
      </div>
    </section>
  );
};
