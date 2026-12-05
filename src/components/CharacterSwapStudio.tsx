import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  Download,
  Eye,
  Loader2,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import type {
  AdaptationMode,
  EffectTemplate,
  EffectsProviderStatus,
  LiveParticipant,
  ParticipantRoleAssignment,
  PipelineJob,
  PipelineStageId,
  PlayerTrackingRecord,
  RtmpBroadcastRecord,
  SavedPersonalizedGift,
  SmartShotPlan,
} from '../types/effects';
import type { VideoItem } from '../types/gallery';
import { buildSmartShotPlan } from '../utils/effectRules';
import { formatBytes, formatDuration } from '../utils/tiktokRules';
import { LiveApiAndPlayerTrackerPanel } from './LiveApiAndPlayerTrackerPanel';
import { TemplatePreparationModal } from './TemplatePreparationModal';
import { ThreePipelineReactor } from './ThreePipelineReactor';

interface CharacterSwapStudioProps {
  galleryVideos: VideoItem[];
  activeCategory: 'all' | AdaptationMode;
  onSelectCategory: (cat: 'all' | AdaptationMode) => void;
  pendingGalleryTemplateVideoId: string | null;
  onClearPendingGalleryVideo: () => void;
  onGalleryNeedsRefresh: () => void;
}

const PIPELINE_STAGES: Array<{ id: PipelineStageId; label: string }> = [
  { id: 'preparing_segment', label: 'מכין קטע' },
  { id: 'creating_character_openai', label: 'יוצר דמות ב־OpenAI' },
  { id: 'editing_kling', label: 'עורך ב־Kling' },
  { id: 'exporting_webp', label: 'מייצא WebP שקוף' },
  { id: 'ready_for_live', label: 'מוכן ללייב' },
];

const MODE_LABELS: Record<AdaptationMode, string> = {
  replace: 'החלפת דמות',
  join: 'צירוף דמות',
  ride: 'רכיבה על יצור או עצם',
};

type PreviewSurfaceMode = 'dark' | 'light' | 'checkerboard' | 'live_stage';
type GiftFilterTab = 'all' | AdaptationMode;

interface PerGiftDraftState {
  mode: AdaptationMode;
  instructionsByMode: Record<AdaptationMode, string>;
}

export const CharacterSwapStudio: React.FC<CharacterSwapStudioProps> = ({
  galleryVideos,
  activeCategory,
  onSelectCategory,
  pendingGalleryTemplateVideoId,
  onClearPendingGalleryVideo,
  onGalleryNeedsRefresh,
}) => {
  const [templates, setTemplates] = useState<EffectTemplate[]>([]);
  const [participants, setParticipants] = useState<LiveParticipant[]>([]);
  const [personalizedGifts, setPersonalizedGifts] = useState<SavedPersonalizedGift[]>([]);
  const [playerLedger, setPlayerLedger] = useState<PlayerTrackingRecord[]>([]);
  const [rtmpBroadcasts, setRtmpBroadcasts] = useState<RtmpBroadcastRecord[]>([]);
  const [providers, setProviders] = useState<EffectsProviderStatus>({
    openaiConfigured: false,
    klingConfigured: false,
    klingMaxSegmentSec: 15,
  });
  const [loading, setLoading] = useState(true);
  const [pushingGiftRtmp, setPushingGiftRtmp] = useState(false);

  const giftFilter: GiftFilterTab = activeCategory;
  const [selectedGiftId, setSelectedGiftId] = useState<string>('');
  const [selectedParticipantId, setSelectedParticipantId] = useState<string>('');
  const [giftDrafts, setGiftDrafts] = useState<Record<string, PerGiftDraftState>>({});

  // Smart Component Control Mode ('auto' vs 'manual') + Manual Overrides
  const [controlMode, setControlMode] = useState<'auto' | 'manual'>('auto');
  const [preferredTargetId, setPreferredTargetId] = useState<string>('');
  const [manualOverrides, setManualOverrides] = useState<{
    shotId?: string;
    enterSec?: number;
    exitSec?: number;
    positionX?: number;
    positionY?: number;
    scalePercent?: number;
    gazeDirection?: SmartShotPlan['gazeDirection'];
    layerOrder?: SmartShotPlan['layerOrder'];
  }>({});

  // Multi-participant assignments for "צירוף דמות"
  const [extraJoinAssignments, setExtraJoinAssignments] = useState<
    ParticipantRoleAssignment[]
  >([]);

  const [previewSurface, setPreviewSurface] = useState<PreviewSurfaceMode>('dark');
  const [inspectingBaseTemplate, setInspectingBaseTemplate] = useState(false);

  // Active Pipeline Job State
  const [currentJob, setCurrentJob] = useState<PipelineJob | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Live Broadcast Stage State
  const [liveActiveGift, setLiveActiveGift] = useState<SavedPersonalizedGift | null>(null);
  const [liveReplayNonce, setLiveReplayNonce] = useState(0);
  const [livePlayCount, setLivePlayCount] = useState(0);

  // Manual Participant Photo Upload
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  // Template Preparation / Mask Cleaning Modal
  const [templateModal, setTemplateModal] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    template: EffectTemplate | null;
    initialGalleryVideoId?: string | null;
  }>({
    open: false,
    mode: 'create',
    template: null,
  });

  const initDraftsFromTemplates = (tplList: EffectTemplate[]) => {
    setGiftDrafts((prev) => {
      const next = { ...prev };
      for (const tpl of tplList) {
        if (!next[tpl.id]) {
          const initialMode: AdaptationMode =
            tpl.giftGroup === 'join_example' ? 'join' : 'replace';
          next[tpl.id] = {
            mode: initialMode,
            instructionsByMode: { ...tpl.defaultInstructions },
          };
        }
      }
      return next;
    });
  };

  const loadStudioState = async () => {
    setLoading(true);
    try {
      const [stateRes, liveRes] = await Promise.all([
        fetch('/api/effects/state'),
        fetch('/api/live/participants'),
      ]);
      if (!stateRes.ok) throw new Error('שגיאה בטעינת מערכת המתנות האישיות.');
      const data = await stateRes.json();
      const liveData = liveRes.ok ? await liveRes.json() : null;

      const tplList = (data.templates || []) as EffectTemplate[];
      const partList = (liveData?.participants || data.participants || []) as LiveParticipant[];

      setTemplates(tplList);
      initDraftsFromTemplates(tplList);
      setParticipants(partList);
      setPersonalizedGifts(data.personalizedGifts || []);
      setPlayerLedger(data.playerLedger || []);
      setRtmpBroadcasts(data.rtmpBroadcasts || []);
      setProviders(
        data.providers || {
          openaiConfigured: false,
          klingConfigured: false,
          klingMaxSegmentSec: 15,
        }
      );

      if (Array.isArray(data.jobs) && data.jobs.length > 0 && !currentJob) {
        setCurrentJob(data.jobs[0]);
      }
      if (partList.length > 0 && !selectedParticipantId) {
        setSelectedParticipantId(partList[0].id);
      }
      if (tplList.length > 0 && !selectedGiftId) {
        setSelectedGiftId(tplList[0].id);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'שגיאה בטעינת הדשבורד.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadStudioState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (pendingGalleryTemplateVideoId) {
      setTemplateModal({
        open: true,
        mode: 'create',
        template: null,
        initialGalleryVideoId: pendingGalleryTemplateVideoId,
      });
      onClearPendingGalleryVideo();
    }
  }, [pendingGalleryTemplateVideoId, onClearPendingGalleryVideo]);

  // Poll running job status
  useEffect(() => {
    if (!currentJob || currentJob.status !== 'running') return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/effects/jobs/${encodeURIComponent(currentJob.id)}`);
        if (!res.ok) return;
        const payload = await res.json();
        if (payload.job) {
          setCurrentJob(payload.job);
        }
        if (Array.isArray(payload.personalizedGifts)) {
          setPersonalizedGifts(payload.personalizedGifts);
        }
        if (Array.isArray(payload.playerLedger)) {
          setPlayerLedger(payload.playerLedger);
        }
        if (Array.isArray(payload.rtmpBroadcasts)) {
          setRtmpBroadcasts(payload.rtmpBroadcasts);
        }
      } catch {
        // Ignore transient poll hiccup
      }
    }, 1400);
    return () => clearInterval(timer);
  }, [currentJob]);

  const filteredTemplates = useMemo(() => {
    if (giftFilter === 'all') return templates;
    if (giftFilter === 'join') {
      return templates.filter(
        (t) =>
          !t.category ||
          t.category === 'join' ||
          t.giftGroup === 'primary_gift' ||
          t.giftGroup === 'join_example'
      );
    }
    return templates.filter((t) => {
      if (t.category) return t.category === giftFilter;
      return t.giftGroup === 'primary_gift' || t.giftGroup === 'custom_gift';
    });
  }, [templates, giftFilter]);

  // When switching to one of the 3 predefined categories, align visible gifts' active mode to that category
  useEffect(() => {
    if (giftFilter === 'all' || templates.length === 0) return;
    setGiftDrafts((prev) => {
      const next = { ...prev };
      for (const tpl of templates) {
        const existing = next[tpl.id] || {
          mode: giftFilter,
          instructionsByMode: { ...tpl.defaultInstructions },
        };
        next[tpl.id] = {
          ...existing,
          mode: giftFilter,
          instructionsByMode: {
            ...existing.instructionsByMode,
            [giftFilter]:
              existing.instructionsByMode[giftFilter] ||
              tpl.defaultInstructions[giftFilter],
          },
        };
      }
      return next;
    });
    if (
      filteredTemplates.length > 0 &&
      !filteredTemplates.some((t) => t.id === selectedGiftId)
    ) {
      setSelectedGiftId(filteredTemplates[0].id);
    }
  }, [giftFilter, templates, filteredTemplates, selectedGiftId]);

  const selectedTemplate = useMemo(
    () =>
      filteredTemplates.find((t) => t.id === selectedGiftId) ||
      filteredTemplates[0] ||
      templates[0] ||
      null,
    [filteredTemplates, templates, selectedGiftId]
  );

  const selectedParticipant = useMemo(
    () => participants.find((p) => p.id === selectedParticipantId) || null,
    [participants, selectedParticipantId]
  );

  const activeDraft: PerGiftDraftState = useMemo(() => {
    if (!selectedTemplate) {
      return {
        mode: 'replace',
        instructionsByMode: { replace: '', join: '', ride: '' },
      };
    }
    return (
      giftDrafts[selectedTemplate.id] || {
        mode: selectedTemplate.giftGroup === 'join_example' ? 'join' : 'replace',
        instructionsByMode: { ...selectedTemplate.defaultInstructions },
      }
    );
  }, [selectedTemplate, giftDrafts]);

  const activeMode = activeDraft.mode;
  const activeInstruction = activeDraft.instructionsByMode[activeMode] || '';

  // Compute Smart Shot Plan dynamically from selected gift + mode + operator Hebrew instruction
  const smartPlan = useMemo(() => {
    if (!selectedTemplate) return null;
    const base = buildSmartShotPlan({
      template: selectedTemplate,
      mode: activeMode,
      instruction: activeInstruction,
      preferredTargetId: preferredTargetId || undefined,
    });
    if (controlMode !== 'manual') return base;
    return {
      ...base,
      shotId: manualOverrides.shotId || base.shotId,
      enterSec:
        typeof manualOverrides.enterSec === 'number'
          ? manualOverrides.enterSec
          : base.enterSec,
      exitSec:
        typeof manualOverrides.exitSec === 'number'
          ? manualOverrides.exitSec
          : base.exitSec,
      positionX:
        typeof manualOverrides.positionX === 'number'
          ? manualOverrides.positionX
          : base.positionX,
      positionY:
        typeof manualOverrides.positionY === 'number'
          ? manualOverrides.positionY
          : base.positionY,
      scalePercent:
        typeof manualOverrides.scalePercent === 'number'
          ? manualOverrides.scalePercent
          : base.scalePercent,
      gazeDirection: manualOverrides.gazeDirection || base.gazeDirection,
      layerOrder: manualOverrides.layerOrder || base.layerOrder,
    };
  }, [
    selectedTemplate,
    activeMode,
    activeInstruction,
    preferredTargetId,
    controlMode,
    manualOverrides,
  ]);

  // Reset target overrides when switching gifts
  useEffect(() => {
    setPreferredTargetId('');
    setManualOverrides({});
  }, [selectedGiftId]);

  const setGiftMode = (gift: EffectTemplate, mode: AdaptationMode) => {
    setSelectedGiftId(gift.id);
    setGiftDrafts((prev) => {
      const existing = prev[gift.id] || {
        mode,
        instructionsByMode: { ...gift.defaultInstructions },
      };
      return {
        ...prev,
        [gift.id]: {
          ...existing,
          mode,
          instructionsByMode: {
            ...existing.instructionsByMode,
            [mode]:
              existing.instructionsByMode[mode] || gift.defaultInstructions[mode],
          },
        },
      };
    });
  };

  const setGiftInstruction = (gift: EffectTemplate, text: string) => {
    setSelectedGiftId(gift.id);
    setGiftDrafts((prev) => {
      const currentMode =
        prev[gift.id]?.mode ||
        (gift.giftGroup === 'join_example' ? 'join' : 'replace');
      const existing = prev[gift.id] || {
        mode: currentMode,
        instructionsByMode: { ...gift.defaultInstructions },
      };
      return {
        ...prev,
        [gift.id]: {
          ...existing,
          instructionsByMode: {
            ...existing.instructionsByMode,
            [currentMode]: text,
          },
        },
      };
    });
  };

  // All participant role assignments for current run
  const combinedRoleAssignments = useMemo<ParticipantRoleAssignment[]>(() => {
    if (!selectedParticipant || !smartPlan) return [];
    const primary: ParticipantRoleAssignment = {
      participantId: selectedParticipant.id,
      roleLabel:
        activeMode === 'ride'
          ? 'רוכב מרכזי'
          : activeMode === 'join'
          ? 'משתתף מצורף 1 (ראשי)'
          : 'הדמות הראשית',
      positionX: smartPlan.positionX,
      positionY: smartPlan.positionY,
      enterSec: smartPlan.enterSec,
      exitSec: smartPlan.exitSec,
    };
    if (activeMode !== 'join') return [primary];
    return [primary, ...extraJoinAssignments];
  }, [selectedParticipant, smartPlan, activeMode, extraJoinAssignments]);

  const handleAddSecondParticipant = () => {
    const candidate = participants.find(
      (p) =>
        p.id !== selectedParticipantId &&
        !extraJoinAssignments.some((a) => a.participantId === p.id)
    );
    if (!candidate || !smartPlan) return;
    setExtraJoinAssignments((prev) => [
      ...prev,
      {
        participantId: candidate.id,
        roleLabel: `משתתף מצורף ${prev.length + 2} (מימין)`,
        positionX: 0.74,
        positionY: smartPlan.positionY,
        enterSec: smartPlan.enterSec,
        exitSec: smartPlan.exitSec,
      },
    ]);
  };

  // Ready-for-Live personalized gift matching current selection (STRICTLY verified readyForLive === true)
  const readyGiftForSelection = useMemo(
    () =>
      personalizedGifts.find(
        (g) =>
          g.readyForLive &&
          g.giftId === selectedTemplate?.id &&
          g.primaryParticipantId === selectedParticipantId &&
          g.adaptationMode === activeMode
      ) || null,
    [personalizedGifts, selectedTemplate, selectedParticipantId, activeMode]
  );

  const jobMatchesCurrentSelection = Boolean(
    currentJob &&
      selectedTemplate &&
      currentJob.giftId === selectedTemplate.id &&
      currentJob.primaryParticipantId === selectedParticipantId
  );

  const activeStageIndex = useMemo(() => {
    if (jobMatchesCurrentSelection && currentJob) {
      return PIPELINE_STAGES.findIndex((s) => s.id === currentJob.stage);
    }
    if (readyGiftForSelection) {
      return 4; // מוכן ללייב
    }
    return -1;
  }, [jobMatchesCurrentSelection, currentJob, readyGiftForSelection]);

  const handleManualPhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setActionError(null);
    setUploadingPhoto(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('שגיאה בקריאת הקובץ מהמחשב.'));
        reader.readAsDataURL(file);
      });
      const baseName = file.name.replace(/\.[^.]+$/, '').slice(0, 36) || 'תמונה ידנית';
      const res = await fetch('/api/effects/participants/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: baseName, dataUrl }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || 'העלאת התמונה נכשלה.');
      const created = payload.participant as LiveParticipant;
      setParticipants((prev) => [created, ...prev]);
      setSelectedParticipantId(created.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'שגיאה בהעלאת התמונה.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleStartPersonalizedGift = async () => {
    if (!selectedTemplate || !selectedParticipantId) {
      setActionError('יש לבחור מתנה ומשתתף לפני היצירה.');
      return;
    }
    setActionError(null);
    setInspectingBaseTemplate(false);

    try {
      const res = await fetch('/api/effects/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          giftId: selectedTemplate.id,
          primaryParticipantId: selectedParticipantId,
          roleAssignments: combinedRoleAssignments,
          adaptationMode: activeMode,
          operatorInstruction: activeInstruction,
          controlMode,
          manualPlanOverride:
            controlMode === 'manual'
              ? {
                  targetId: preferredTargetId || smartPlan?.targetId,
                  ...manualOverrides,
                }
              : preferredTargetId
              ? { targetId: preferredTargetId }
              : undefined,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || 'שגיאה בהפעלת יצירת המתנה.');
      setCurrentJob(payload.job as PipelineJob);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'שגיאה ביצירת המשימה.');
    }
  };

  const handleApproveCharacter = async () => {
    if (!currentJob) return;
    setActionError(null);
    try {
      const res = await fetch(
        `/api/effects/jobs/${encodeURIComponent(currentJob.id)}/approve-character`,
        { method: 'POST' }
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || 'שגיאה באישור הדמות.');
      setCurrentJob(payload.job as PipelineJob);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'שגיאה בהמשך התהליך.');
    }
  };

  const handleRetryFailedStage = async (regenerateCharacter = false) => {
    if (!currentJob) return;
    setActionError(null);
    try {
      const res = await fetch(
        `/api/effects/jobs/${encodeURIComponent(currentJob.id)}/retry`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ regenerateCharacter }),
        }
      );
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || 'שגיאה בניסיון החוזר.');
      setCurrentJob(payload.job as PipelineJob);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'שגיאה בניסיון החוזר.');
    }
  };

  const handlePlayInLive = (gift: SavedPersonalizedGift) => {
    setLiveActiveGift(gift);
    setInspectingBaseTemplate(false);
    setPreviewSurface('live_stage');
    setLiveReplayNonce((n) => n + 1);
    setLivePlayCount((c) => c + 1);
  };

  const handlePushPersonalizedGiftToRtmp = async (gift: SavedPersonalizedGift) => {
    setPushingGiftRtmp(true);
    setActionError(null);
    try {
      const res = await fetch('/api/live/rtmp/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ personalizedGiftId: gift.id }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || 'שגיאה בשידור המתנה ל־RTMP.');
      if (Array.isArray(payload.playerLedger)) setPlayerLedger(payload.playerLedger);
      if (Array.isArray(payload.rtmpBroadcasts)) setRtmpBroadcasts(payload.rtmpBroadcasts);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'שגיאה בשידור RTMP.');
    } finally {
      setPushingGiftRtmp(false);
    }
  };

  const activePreparingSpinnerUrl = useMemo(() => {
    if (currentJob?.status === 'running' && currentJob.preparingWebpUrl) {
      return currentJob.preparingWebpUrl;
    }
    const tracked = playerLedger.find((r) => r.activePreparingWebpUrl);
    return tracked?.activePreparingWebpUrl;
  }, [currentJob, playerLedger]);

  const displayedWebpUrl = useMemo(() => {
    if (previewSurface === 'live_stage' && liveActiveGift) {
      const sep = liveActiveGift.webpOverlayUrl.includes('?') ? '&' : '?';
      return `${liveActiveGift.webpOverlayUrl}${sep}replay=${liveReplayNonce}`;
    }
    if (
      !inspectingBaseTemplate &&
      jobMatchesCurrentSelection &&
      currentJob?.status === 'running' &&
      currentJob.preparingWebpUrl
    ) {
      return currentJob.preparingWebpUrl;
    }
    if (!inspectingBaseTemplate && readyGiftForSelection) {
      return readyGiftForSelection.webpOverlayUrl;
    }
    return selectedTemplate?.previewWebpUrl || '';
  }, [
    previewSurface,
    liveActiveGift,
    liveReplayNonce,
    inspectingBaseTemplate,
    jobMatchesCurrentSelection,
    currentJob,
    readyGiftForSelection,
    selectedTemplate,
  ]);

  const displayedCharacterImageUrl = useMemo(() => {
    if (jobMatchesCurrentSelection && currentJob?.characterImageUrl) {
      return currentJob.characterImageUrl;
    }
    return readyGiftForSelection?.characterImageUrl || '';
  }, [jobMatchesCurrentSelection, currentJob, readyGiftForSelection]);

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-[480px] rounded-3xl bg-white dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-80 rounded-2xl bg-white dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800"
            />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Futuristic Three.js 3D Conduit & Pipes Reactor Viewport */}
      <ThreePipelineReactor
        activeCategory={activeCategory}
        activeStage={currentJob?.stage || (readyGiftForSelection ? 'ready_for_live' : null)}
        isJobRunning={currentJob?.status === 'running'}
        rtmpStatus={currentJob?.rtmpStatus || rtmpBroadcasts[0]?.status}
        templatesCount={templates.length}
        playersTrackedCount={playerLedger.length}
        readyGiftsCount={personalizedGifts.filter((g) => g.readyForLive).length}
        preparingSpinnerUrl={activePreparingSpinnerUrl}
        onSelectCategory={onSelectCategory}
      />

      {/* Continuous Intake + 5-Stage Real-Time Pipeline Bar */}
      <section
        aria-labelledby="gifts-studio-heading"
        className="bg-white dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 sm:p-6 space-y-5"
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2
              id="gifts-studio-heading"
              className="font-display text-lg sm:text-xl font-bold tracking-tight text-slate-950 dark:text-slate-50"
            >
              קו ייצור אוטומטי למתנות לייב (העלאה רציפה ← OpenAI ← Kling ← RTMP)
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              המשך להעלות לינקים מטיקטוק או קובצי וידאו לשלוש הקטגוריות — ה־API מחזיר לשחקן אנימציית אווטאר מסתובבת בזמן ההפקה ומשדר ללייב ב־RTMP בסיום.
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() =>
                setTemplateModal({ open: true, mode: 'create', template: null })
              }
              className="px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-xs font-semibold text-slate-950 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>ייבוא מתנה חדשה (לינק / קובץ וידאו)</span>
            </button>
          </div>
        </div>

        {/* Exact 5-Stage Pipeline Bar: מכין קטע → יוצר דמות ב־OpenAI → עורך ב־Kling → מייצא WebP שקוף → מוכן ללייב */}
        <div
          aria-label="סטטוס יצירת מתנה אישית"
          className="pt-4 border-t border-zinc-200 dark:border-zinc-800 space-y-3"
        >
          <ol className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
            {PIPELINE_STAGES.map((stage, idx) => {
              const isRunningHere =
                jobMatchesCurrentSelection &&
                currentJob?.status === 'running' &&
                activeStageIndex === idx;
              const isWaitingApprovalHere =
                jobMatchesCurrentSelection &&
                currentJob?.status === 'awaiting_character_approval' &&
                stage.id === 'creating_character_openai';
              const isFailedHere =
                jobMatchesCurrentSelection &&
                currentJob?.status === 'failed' &&
                (currentJob.failedStage === stage.id || activeStageIndex === idx);
              const isDone =
                !isFailedHere &&
                !isRunningHere &&
                !isWaitingApprovalHere &&
                (activeStageIndex > idx ||
                  (stage.id === 'ready_for_live' && Boolean(readyGiftForSelection)));

              return (
                <li
                  key={stage.id}
                  className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border text-xs transition-colors ${
                    isFailedHere
                      ? 'border-red-300 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 text-red-800 dark:text-red-300 font-semibold'
                      : isWaitingApprovalHere
                      ? 'border-amber-400 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30 text-zinc-950 dark:text-zinc-50 font-semibold'
                      : isRunningHere
                      ? 'border-rose-600 bg-rose-50/60 dark:bg-rose-950/30 text-zinc-950 dark:text-zinc-50 font-semibold'
                      : isDone
                      ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 text-zinc-900 dark:text-zinc-100 font-medium'
                      : 'border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-full flex items-center justify-center font-mono-tabular text-[11px] shrink-0 ${
                      isFailedHere
                        ? 'bg-red-600 text-white'
                        : isWaitingApprovalHere
                        ? 'bg-amber-600 text-white'
                        : isRunningHere
                        ? 'bg-rose-600 text-white'
                        : isDone
                        ? 'bg-emerald-600 text-white'
                        : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    {isRunningHere ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : isDone ? (
                      <Check className="w-3 h-3" />
                    ) : (
                      idx + 1
                    )}
                  </span>
                  <span className="truncate">{stage.label}</span>
                </li>
              );
            })}
          </ol>

          {/* Job Live Feedback / Manual Approval Gate / Stage-Specific Retry */}
          {(jobMatchesCurrentSelection || actionError) && (
            <div
              role={
                actionError || currentJob?.status === 'failed' ? 'alert' : 'status'
              }
              className={`px-4 py-3 rounded-xl text-xs flex flex-wrap items-center justify-between gap-3 ${
                actionError || currentJob?.status === 'failed'
                  ? 'bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
                  : currentJob?.status === 'awaiting_character_approval'
                  ? 'bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                  : 'bg-zinc-100 dark:bg-zinc-800/70 text-zinc-700 dark:text-zinc-200'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {(actionError || currentJob?.status === 'failed') && (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                <span>{actionError || currentJob?.stepLog}</span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {currentJob?.status === 'awaiting_character_approval' && (
                  <>
                    <button
                      type="button"
                      onClick={handleApproveCharacter}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer whitespace-nowrap"
                    >
                      אשר והמשך
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRetryFailedStage(true)}
                      className="px-3 py-1.5 rounded-lg border border-amber-400 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/40 font-medium cursor-pointer whitespace-nowrap"
                    >
                      צור מחדש
                    </button>
                  </>
                )}

                {currentJob?.status === 'failed' && (
                  <button
                    type="button"
                    onClick={() => handleRetryFailedStage(false)}
                    className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>נסה שלב זה מחדש</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Live API Player Offer Ledger, Immediate Spinning WebP & RTMP Broadcast Streamer */}
      <LiveApiAndPlayerTrackerPanel
        templates={templates}
        participants={participants}
        playerLedger={playerLedger}
        rtmpBroadcasts={rtmpBroadcasts}
        providers={providers}
        activeCategory={activeCategory}
        selectedGiftId={selectedTemplate?.id || selectedGiftId}
        selectedParticipantId={selectedParticipantId}
        onSelectParticipant={(id) => {
          setSelectedParticipantId(id);
          setActionError(null);
        }}
        onSelectGift={(id) => setSelectedGiftId(id)}
        onApiTriggerCompleted={(payload) => {
          setParticipants((prev) => {
            const exists = prev.some((p) => p.id === payload.player.id);
            return exists ? prev : [payload.player, ...prev];
          });
          setPlayerLedger((prev) => {
            const idx = prev.findIndex((r) => r.playerId === payload.ledgerRecord.playerId);
            if (idx >= 0) {
              return prev.map((r, i) => (i === idx ? payload.ledgerRecord : r));
            }
            return [payload.ledgerRecord, ...prev];
          });
          setSelectedParticipantId(payload.player.id);
          setSelectedGiftId(payload.selectedGift.id);
          setInspectingBaseTemplate(false);
          setCurrentJob(payload.job);
        }}
        onRtmpBroadcastCompleted={(payload) => {
          setPlayerLedger(payload.playerLedger || []);
          setRtmpBroadcasts(payload.rtmpBroadcasts || []);
        }}
      />

      {/* Section 1 & 2: Imported Gifts Grid — EVERY Gift Card Displays the 3 Modes + "מה לעשות עם הדמות?" */}
      <section aria-labelledby="gifts-catalog-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2
              id="gifts-catalog-heading"
              className="font-display text-base sm:text-lg font-bold text-zinc-950 dark:text-zinc-50"
            >
              קטלוג המתנות לפי שלוש הקטגוריות
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              שלוש הקטגוריות שהוגדרו מראש: החלפת דמות, צירוף דמות, ורכיבה על יצור או עצם.
            </p>
          </div>

          <div
            role="group"
            aria-label="שלוש קטגוריות המתנות"
            className="flex flex-wrap max-w-full gap-1 p-1 rounded-xl bg-zinc-200/70 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800"
          >
            {(
              [
                { id: 'all', label: `כל המתנות (${templates.length})` },
                { id: 'replace', label: 'החלפת דמות' },
                { id: 'join', label: 'צירוף דמות' },
                { id: 'ride', label: 'רכיבה על יצור או עצם' },
              ] as Array<{ id: GiftFilterTab; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectCategory(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  giftFilter === tab.id
                    ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-zinc-50'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filteredTemplates.map((gift) => {
            const isSelected = selectedTemplate?.id === gift.id;
            const draft = giftDrafts[gift.id] || {
              mode: gift.giftGroup === 'join_example' ? 'join' : 'replace',
              instructionsByMode: { ...gift.defaultInstructions },
            };
            const readyCountForGift = personalizedGifts.filter(
              (g) => g.readyForLive && g.giftId === gift.id
            ).length;

            return (
              <article
                key={gift.id}
                onClick={() => setSelectedGiftId(gift.id)}
                className={`rounded-2xl border p-4 bg-white dark:bg-[#0B1120] transition-colors flex flex-col justify-between gap-4 cursor-pointer ${
                  isSelected
                    ? 'border-cyan-500 ring-1 ring-cyan-500'
                    : 'border-slate-200 dark:border-slate-800/90 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="space-y-3">
                  {/* Top Media + Clean Metadata Row */}
                  <div className="flex items-start gap-3.5">
                    <div className="relative w-20 aspect-[9/16] rounded-xl overflow-hidden bg-zinc-950 shrink-0 border border-zinc-200 dark:border-zinc-800">
                      <img
                        src={gift.referenceFrameUrl}
                        alt={gift.name}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-display text-sm font-bold text-zinc-950 dark:text-zinc-50 leading-snug">
                          {gift.name}
                        </h3>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setTemplateModal({
                              open: true,
                              mode: 'edit',
                              template: gift,
                            });
                          }}
                          aria-label={`ניקוי סרטון ומסכה עבור ${gift.name}`}
                          className="p-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white shrink-0 cursor-pointer"
                        >
                          <Settings2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {/* Zero-pill metadata line */}
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400 font-mono-tabular">
                        <span>{formatDuration(gift.durationSec)} נקי</span>
                        <span aria-hidden="true">·</span>
                        <span dir="ltr">
                          {gift.width}×{gift.height}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{gift.shots.length} שוטים</span>
                      </div>

                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        {readyCountForGift > 0
                          ? `${readyCountForGift} מתנות אישיות מוכנות ללייב`
                          : 'תבנית נקייה מוכנה ליצירה אישית'}
                      </p>
                    </div>
                  </div>

                  {/* Three Adaptation Modes (החלפת דמות / צירוף דמות / רכיבה על יצור או עצם) */}
                  <div
                    role="group"
                    aria-label={`סוג התאמה עבור ${gift.name}`}
                    className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {(['replace', 'join', 'ride'] as AdaptationMode[]).map((m) => {
                      const active = draft.mode === m;
                      return (
                        <button
                          key={m}
                          type="button"
                          title={MODE_LABELS[m]}
                          onClick={() => setGiftMode(gift, m)}
                          className={`py-1.5 px-1.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            active
                              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950 font-semibold'
                              : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100'
                          }`}
                        >
                          {m === 'ride' ? 'רכיבה על יצור' : MODE_LABELS[m]}
                        </button>
                      );
                    })}
                  </div>

                  {/* Operator Instruction Textbox ("מה לעשות עם הדמות?") */}
                  <div onClick={(e) => e.stopPropagation()} className="space-y-1">
                    <label
                      htmlFor={`gift-instruction-${gift.id}`}
                      className="block text-xs font-semibold text-zinc-800 dark:text-zinc-200"
                    >
                      מה לעשות עם הדמות?
                    </label>
                    <textarea
                      id={`gift-instruction-${gift.id}`}
                      rows={2}
                      value={draft.instructionsByMode[draft.mode] || ''}
                      onChange={(e) => setGiftInstruction(gift, e.target.value)}
                      onFocus={() => setSelectedGiftId(gift.id)}
                      className="w-full p-2.5 text-xs leading-relaxed rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-600 resize-none"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-zinc-100 dark:border-zinc-800/80 text-xs">
                  <span
                    className={
                      isSelected
                        ? 'font-semibold text-rose-600 dark:text-rose-400'
                        : 'text-zinc-500 dark:text-zinc-400'
                    }
                  >
                    {isSelected ? 'מתנה פעילה בעמדת היצירה' : 'לחץ לבחירת מתנה זו'}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedGiftId(gift.id);
                      setInspectingBaseTemplate(true);
                    }}
                    className="text-zinc-600 dark:text-zinc-300 hover:text-rose-600 dark:hover:text-rose-400 font-medium cursor-pointer whitespace-nowrap"
                  >
                    בדוק תבנית שקופה
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Main 12-Column Operator Production & Live Playback Console */}
      {selectedTemplate && smartPlan && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Right Column (5 cols): Smart Shot Planner (Auto / Manual) + Live Participant Selection + Create CTA */}
          <div className="lg:col-span-5 space-y-6">
            {/* Section 4: Smart Shot Component (Auto vs Manual) */}
            <section
              aria-labelledby="smart-planner-heading"
              className="bg-white dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 space-y-4"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-rose-600 shrink-0" />
                  <h3
                    id="smart-planner-heading"
                    className="font-display text-sm font-bold text-zinc-950 dark:text-zinc-50"
                  >
                    תכנון שוט חכם ({selectedTemplate.name})
                  </h3>
                </div>

                {/* Auto / Manual Switch */}
                <div
                  role="group"
                  aria-label="מצב שליטה בשוט"
                  className="inline-flex p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700"
                >
                  <button
                    type="button"
                    onClick={() => setControlMode('auto')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
                      controlMode === 'auto'
                        ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-zinc-50'
                        : 'text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    מצב אוטומטי
                  </button>
                  <button
                    type="button"
                    onClick={() => setControlMode('manual')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
                      controlMode === 'manual'
                        ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-zinc-50'
                        : 'text-zinc-600 dark:text-zinc-400'
                    }`}
                  >
                    מצב ידני
                  </button>
                </div>
              </div>

              {/* 1-Sentence Proposal */}
              <p className="text-xs leading-relaxed text-zinc-700 dark:text-zinc-300 bg-zinc-50 dark:bg-zinc-950/70 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3">
                {smartPlan.summarySentence}
              </p>

              {/* Visual Reference Frame with Clickable Target Markers */}
              <div className="grid grid-cols-12 gap-3 items-center">
                <div className="col-span-5">
                  <div className="relative aspect-[9/16] rounded-xl overflow-hidden bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                    <img
                      src={selectedTemplate.referenceFrameUrl}
                      alt="פריים ייחוס וסימון יעדים"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                    <svg
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                      className="absolute inset-0 w-full h-full pointer-events-none"
                    >
                      {selectedTemplate.detectedTargets.map((t) => {
                        const isChosen = t.id === smartPlan.targetId;
                        return (
                          <rect
                            key={t.id}
                            x={Math.max(2, (t.x - t.width / 2) * 100)}
                            y={Math.max(2, (t.y - t.height / 2) * 100)}
                            width={Math.min(96, t.width * 100)}
                            height={Math.min(96, t.height * 100)}
                            rx="3"
                            fill={isChosen ? 'rgba(225,29,72,0.16)' : 'rgba(255,255,255,0.05)'}
                            stroke={isChosen ? '#e11d48' : '#a1a1aa'}
                            strokeWidth={isChosen ? '1.6' : '0.8'}
                            strokeDasharray={isChosen ? undefined : '2 2'}
                          />
                        );
                      })}
                      {/* Participant Placement Crosshair */}
                      <circle
                        cx={smartPlan.positionX * 100}
                        cy={smartPlan.positionY * 100}
                        r="3.2"
                        fill="#e11d48"
                        stroke="#ffffff"
                        strokeWidth="1"
                      />
                    </svg>
                  </div>
                </div>

                <div className="col-span-7 space-y-2">
                  <span className="block text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    יעדים שזוהו בסצנה (לחץ להחלפת יעד):
                  </span>
                  <div className="space-y-1.5">
                    {selectedTemplate.detectedTargets.map((target) => {
                      const active = target.id === smartPlan.targetId;
                      return (
                        <button
                          key={target.id}
                          type="button"
                          onClick={() => setPreferredTargetId(target.id)}
                          className={`w-full text-right p-2 rounded-xl border text-xs transition-colors cursor-pointer ${
                            active
                              ? 'border-rose-600 bg-rose-50/50 dark:bg-rose-950/30 text-zinc-950 dark:text-zinc-50 font-semibold'
                              : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-800/50'
                          }`}
                        >
                          <p className="truncate">{target.label}</p>
                          <p className="text-[11px] font-normal text-zinc-500 dark:text-zinc-400 truncate">
                            {target.motionSummary}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Manual Mode Controls (Section 4) */}
              {controlMode === 'manual' && (
                <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-3 text-xs">
                  <p className="text-zinc-500 dark:text-zinc-400">
                    במצב ידני המערכת תעצור לאישור תמונת הדמות מ־OpenAI לפני השליחה ל־Kling.
                  </p>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="manual-shot-select"
                        className="block text-zinc-700 dark:text-zinc-300 mb-1"
                      >
                        שוט יעד במתנה
                      </label>
                      <div className="relative">
                        <select
                          id="manual-shot-select"
                          value={smartPlan.shotId}
                          onChange={(e) =>
                            setManualOverrides((p) => ({ ...p, shotId: e.target.value }))
                          }
                          className="w-full h-9 pr-2.5 pl-7 appearance-none rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950"
                        >
                          {selectedTemplate.shots.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.label} ({s.startSec}s–{s.endSec}s)
                            </option>
                          ))}
                        </select>
                        <ChevronDown className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-400" />
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="manual-layer-select"
                        className="block text-zinc-700 dark:text-zinc-300 mb-1"
                      >
                        שכבת עומק בסצנה
                      </label>
                      <div className="relative">
                        <select
                          id="manual-layer-select"
                          value={smartPlan.layerOrder}
                          onChange={(e) =>
                            setManualOverrides((p) => ({
                              ...p,
                              layerOrder: e.target.value as 'front' | 'behind',
                            }))
                          }
                          className="w-full h-9 pr-2.5 pl-7 appearance-none rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950"
                        >
                          <option value="front">לפני אובייקט / בקדמת השוט</option>
                          <option value="behind">מאחורי אובייקט בסצנה</option>
                        </select>
                        <ChevronDown className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-400" />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2.5">
                    <div>
                      <label
                        htmlFor="manual-pos-x"
                        className="block text-zinc-700 dark:text-zinc-300 mb-1"
                      >
                        מיקום אופקי ({Math.round(smartPlan.positionX * 100)}%)
                      </label>
                      <input
                        id="manual-pos-x"
                        type="range"
                        min={15}
                        max={85}
                        value={Math.round(smartPlan.positionX * 100)}
                        onChange={(e) =>
                          setManualOverrides((p) => ({
                            ...p,
                            positionX: Number(e.target.value) / 100,
                          }))
                        }
                        className="w-full accent-rose-600"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="manual-pos-y"
                        className="block text-zinc-700 dark:text-zinc-300 mb-1"
                      >
                        מיקום אנכי ({Math.round(smartPlan.positionY * 100)}%)
                      </label>
                      <input
                        id="manual-pos-y"
                        type="range"
                        min={20}
                        max={80}
                        value={Math.round(smartPlan.positionY * 100)}
                        onChange={(e) =>
                          setManualOverrides((p) => ({
                            ...p,
                            positionY: Number(e.target.value) / 100,
                          }))
                        }
                        className="w-full accent-rose-600"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="manual-scale"
                        className="block text-zinc-700 dark:text-zinc-300 mb-1"
                      >
                        גודל דמות ({smartPlan.scalePercent}%)
                      </label>
                      <input
                        id="manual-scale"
                        type="range"
                        min={55}
                        max={125}
                        value={smartPlan.scalePercent}
                        onChange={(e) =>
                          setManualOverrides((p) => ({
                            ...p,
                            scalePercent: Number(e.target.value),
                          }))
                        }
                        className="w-full accent-rose-600"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2.5">
                    <div>
                      <label
                        htmlFor="manual-enter-sec"
                        className="block text-zinc-700 dark:text-zinc-300 mb-1"
                      >
                        זמן כניסה (שנ׳)
                      </label>
                      <input
                        id="manual-enter-sec"
                        type="number"
                        step="0.1"
                        min={0}
                        value={smartPlan.enterSec}
                        onChange={(e) =>
                          setManualOverrides((p) => ({
                            ...p,
                            enterSec: Number(e.target.value) || 0,
                          }))
                        }
                        className="w-full h-8 px-2 font-mono-tabular rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="manual-exit-sec"
                        className="block text-zinc-700 dark:text-zinc-300 mb-1"
                      >
                        זמן יציאה (שנ׳)
                      </label>
                      <input
                        id="manual-exit-sec"
                        type="number"
                        step="0.1"
                        min={0.5}
                        value={smartPlan.exitSec}
                        onChange={(e) =>
                          setManualOverrides((p) => ({
                            ...p,
                            exitSec: Number(e.target.value) || 1,
                          }))
                        }
                        className="w-full h-8 px-2 font-mono-tabular rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="manual-gaze"
                        className="block text-zinc-700 dark:text-zinc-300 mb-1"
                      >
                        כיוון מבט
                      </label>
                      <div className="relative">
                        <select
                          id="manual-gaze"
                          value={smartPlan.gazeDirection}
                          onChange={(e) =>
                            setManualOverrides((p) => ({
                              ...p,
                              gazeDirection:
                                e.target.value as SmartShotPlan['gazeDirection'],
                            }))
                          }
                          className="w-full h-8 pr-2 pl-6 appearance-none rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950"
                        >
                          <option value="center">למצלמה</option>
                          <option value="follow_motion">עם התנועה</option>
                          <option value="right">ימינה</option>
                          <option value="left">שמאלה</option>
                        </select>
                        <ChevronDown className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 w-3 h-3 text-zinc-400" />
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Section 5: Live Participants List + Manual Photo Upload + Multi-Participant Join + Create CTA */}
            <section
              aria-labelledby="live-participants-heading"
              className="bg-white dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 space-y-4"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3
                    id="live-participants-heading"
                    className="font-display text-sm font-bold text-zinc-950 dark:text-zinc-50"
                  >
                    בחירת משתתף מהלייב (אווטאר ל־OpenAI)
                  </h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    השרת מושך את האווטאר מ־API הלייב או מתמונה שהועלתה ידנית
                  </p>
                </div>

                <div>
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleManualPhotoSelected}
                    className="sr-only"
                    id="manual-photo-upload-input"
                  />
                  <button
                    type="button"
                    disabled={uploadingPhoto}
                    onClick={() => photoInputRef.current?.click()}
                    className="px-3 py-2 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {uploadingPhoto ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>העלה תמונה ידנית</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {participants.map((p) => {
                  const isSelected = p.id === selectedParticipantId;
                  const isReadyForCurrent = personalizedGifts.some(
                    (g) =>
                      g.readyForLive &&
                      g.giftId === selectedTemplate.id &&
                      g.primaryParticipantId === p.id &&
                      g.adaptationMode === activeMode
                  );

                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setSelectedParticipantId(p.id);
                        setActionError(null);
                      }}
                      className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-right transition-colors cursor-pointer min-w-0 ${
                        isSelected
                          ? 'border-rose-600 bg-rose-50/50 dark:bg-rose-950/30'
                          : 'border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800/50'
                      }`}
                    >
                      <img
                        src={p.avatarUrl}
                        alt={p.name}
                        referrerPolicy="no-referrer"
                        className="w-10 h-10 rounded-full object-cover bg-zinc-800 shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {p.name}
                        </p>
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                          {isReadyForCurrent ? (
                            'מוכנה ללייב'
                          ) : p.isManualUpload ? (
                            'תמונה ידנית'
                          ) : (
                            <span dir="ltr">@{p.handle}</span>
                          )}
                        </p>
                      </div>
                      {isSelected && (
                        <UserCheck className="w-4 h-4 text-rose-600 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Multi-Participant Role Mapping when mode === 'join' */}
              {activeMode === 'join' && (
                <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-950/60 border border-zinc-200 dark:border-zinc-800 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                      שיוך משתתפים לתפקידים בסצנה ({combinedRoleAssignments.length})
                    </span>
                    {extraJoinAssignments.length < participants.length - 1 && (
                      <button
                        type="button"
                        onClick={handleAddSecondParticipant}
                        className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-medium hover:underline cursor-pointer whitespace-nowrap"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        <span>צרף משתתף נוסף</span>
                      </button>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    {combinedRoleAssignments.map((assign, idx) => {
                      const part = participants.find((p) => p.id === assign.participantId);
                      if (!part) return null;
                      return (
                        <div
                          key={`${assign.participantId}_${idx}`}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <img
                              src={part.avatarUrl}
                              alt={part.name}
                              referrerPolicy="no-referrer"
                              className="w-6 h-6 rounded-full object-cover shrink-0"
                            />
                            <span className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                              {part.name}
                            </span>
                            <span aria-hidden="true" className="text-zinc-400">
                              ·
                            </span>
                            <span className="text-zinc-500 dark:text-zinc-400 truncate">
                              {assign.roleLabel}
                            </span>
                          </div>
                          {idx > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setExtraJoinAssignments((prev) =>
                                  prev.filter((_, i) => i !== idx - 1)
                                )
                              }
                              aria-label={`הסר את ${part.name} מהצירוף`}
                              className="p-1 text-zinc-400 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Primary CTA: צור מתנה אישית */}
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <button
                  type="button"
                  disabled={
                    jobMatchesCurrentSelection && currentJob?.status === 'running'
                  }
                  onClick={handleStartPersonalizedGift}
                  className="w-full h-12 px-5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60 cursor-pointer whitespace-nowrap"
                >
                  {jobMatchesCurrentSelection && currentJob?.status === 'running' ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                      <span>מייצר מתנה אישית...</span>
                    </>
                  ) : (
                    <span>צור מתנה אישית</span>
                  )}
                </button>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center">
                  סדר קבוע ומאומת: הכנת קטע (עד {providers.klingMaxSegmentSec} שנ׳,{' '}
                  <span dir="ltr" className="font-mono-tabular">
                    720×1280
                  </span>
                  ) ← יצירת דמות ב־OpenAI ← עריכת וידאו ב־Kling ← WebP שקוף ← שידור RTMP.
                </p>
              </div>
            </section>
          </div>

          {/* Left Column (7 cols): WebP Transparency Preview (Dark/Light/Live) + OpenAI Character Card + Ready Gifts */}
          <div className="lg:col-span-7 space-y-6">
            {/* Section 7 & 8: Animated Transparent WebP Preview + Live Broadcast Trigger */}
            <section
              aria-labelledby="webp-stage-heading"
              className="bg-white dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3
                    id="webp-stage-heading"
                    className="font-display text-base font-bold text-zinc-950 dark:text-zinc-50"
                  >
                    תצוגה מקדימה של WebP מונפש ושקוף (כהה / בהיר / לייב)
                  </h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    אימות שקיפות אמיתית סביב שיער, גלימה, עשן וחללים פנימיים לפני שידור מעל הלייב
                  </p>
                </div>

                {/* Dark / Light / Checkerboard / Live Switcher */}
                <div
                  role="group"
                  aria-label="רקע בדיקת שקיפות"
                  className="flex flex-wrap max-w-full items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700"
                >
                  {[
                    { id: 'dark', label: 'רקע כהה' },
                    { id: 'light', label: 'רקע בהיר' },
                    { id: 'checkerboard', label: 'רשת שקיפות' },
                    { id: 'live_stage', label: 'שידור לייב' },
                  ].map((bg) => (
                    <button
                      key={bg.id}
                      type="button"
                      onClick={() => setPreviewSurface(bg.id as PreviewSurfaceMode)}
                      aria-pressed={previewSurface === bg.id}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        previewSurface === bg.id
                          ? 'bg-white dark:bg-zinc-950 text-zinc-950 dark:text-zinc-50'
                          : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      {bg.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Preview Stage */}
              <div
                data-testid="webp-alpha-stage"
                className={`relative h-[430px] sm:h-[470px] w-full rounded-2xl overflow-hidden border flex items-center justify-center transition-colors ${
                  previewSurface === 'dark'
                    ? 'bg-[#09090B] border-zinc-800'
                    : previewSurface === 'light'
                    ? 'bg-[#F4F4F5] border-zinc-300'
                    : previewSurface === 'checkerboard'
                    ? 'border-zinc-300 dark:border-zinc-700 bg-[conic-gradient(#d4d4d8_90deg,#ffffff_90deg_180deg,#d4d4d8_180deg_270deg,#ffffff_270deg)] bg-[length:24px_24px]'
                    : 'bg-gradient-to-br from-slate-900 via-zinc-900 to-rose-950 border-zinc-800'
                }`}
              >
                {previewSurface === 'live_stage' && (
                  <div className="pointer-events-none absolute inset-0 flex flex-col justify-between p-4">
                    <div className="flex items-center justify-between text-xs text-white/90">
                      <span className="font-semibold bg-black/60 px-2.5 py-1 rounded-md">
                        שידור לייב פעיל ·{' '}
                        {liveActiveGift
                          ? `${liveActiveGift.participantSummary} — ${liveActiveGift.giftName}`
                          : 'תצוגת מתנה על גבי השידור'}
                      </span>
                      <span className="font-mono-tabular bg-black/60 px-2.5 py-1 rounded-md">
                        הפעלות בלייב: {livePlayCount}
                      </span>
                    </div>
                  </div>
                )}

                {displayedWebpUrl ? (
                  <img
                    key={displayedWebpUrl}
                    src={displayedWebpUrl}
                    alt="תצוגת WebP מונפש ושקוף"
                    referrerPolicy="no-referrer"
                    className="max-h-[92%] w-auto object-contain select-none"
                  />
                ) : (
                  <p className="text-sm text-zinc-500">בחר מתנה לתצוגה מקדימה</p>
                )}
              </div>

              {/* Section 8 Action Bar: "תצוגה מקדימה", "הורד WebP שקוף", "הפעל בלייב" ONLY when readyForLive! */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs">
                {readyGiftForSelection ? (
                  <>
                    <div className="flex flex-wrap items-center gap-1.5 text-zinc-600 dark:text-zinc-400">
                      <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                        מוכנה ללייב
                      </span>
                      <span aria-hidden="true">·</span>
                      <span dir="ltr" className="font-mono-tabular">
                        {readyGiftForSelection.transparencyReport.width}×
                        {readyGiftForSelection.transparencyReport.height}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span dir="ltr" className="font-mono-tabular">
                        {formatBytes(readyGiftForSelection.transparencyReport.fileSizeBytes)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setInspectingBaseTemplate(false);
                          setPreviewSurface('dark');
                        }}
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>תצוגה מקדימה</span>
                      </button>

                      <a
                        href={`${readyGiftForSelection.webpOverlayUrl.split('?')[0]}?download=1`}
                        download
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>הורד WebP שקוף</span>
                      </a>

                      <button
                        type="button"
                        disabled={pushingGiftRtmp}
                        onClick={() => handlePushPersonalizedGiftToRtmp(readyGiftForSelection)}
                        className="px-3.5 py-2 rounded-xl border border-rose-500/70 bg-rose-600 hover:bg-rose-500 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-60"
                      >
                        <Radio className="w-3.5 h-3.5" />
                        <span>שדר ב־RTMP ללייב</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handlePlayInLive(readyGiftForSelection)}
                        className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>הפעל בלייב</span>
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 w-full text-slate-500 dark:text-slate-400">
                    <span>
                      {jobMatchesCurrentSelection &&
                      currentJob?.status === 'running' &&
                      currentJob.preparingWebpUrl
                        ? 'מוצג כעת קובץ ה־WebP המסתובב והשקוף שנשלח מיידית ב־API בזמן ש־OpenAI ו־Kling מכינים את המתנה.'
                        : 'מוצגת כעת תצוגת הבסיס הנקייה והשקופה של המתנה. מתנה אישית תסומן כ״מוכנה ללייב״ רק לאחר סיום יצירת הקובץ הסופי.'}
                    </span>
                    {selectedTemplate.previewWebpUrl && (
                      <a
                        href={`${selectedTemplate.previewWebpUrl.split('?')[0]}?download=1`}
                        download
                        className="text-cyan-700 dark:text-cyan-300 hover:underline font-medium whitespace-nowrap"
                      >
                        הורד תבנית WebP בסיסית
                      </a>
                    )}
                  </div>
                )}
              </div>
            </section>

            {/* Bottom 2-Card Row: OpenAI Character Image + Ready-for-Live Saved Gifts */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* OpenAI Character Output Card */}
              <section
                aria-labelledby="openai-char-heading"
                className="bg-white dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 flex flex-col justify-between gap-4"
              >
                <div>
                  <h4
                    id="openai-char-heading"
                    className="font-display text-sm font-bold text-zinc-950 dark:text-zinc-50"
                  >
                    דמות המשתתף לשוט (OpenAI)
                  </h4>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                    נוצרת תמיד מהאווטאר + פריים הייחוס + הנחיית התנוחה ונשמרת בשרת לפני שליחה ל־Kling.
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-2 items-center">
                  <div className="space-y-1 text-center">
                    {selectedParticipant && (
                      <img
                        src={selectedParticipant.avatarUrl}
                        alt={selectedParticipant.name}
                        referrerPolicy="no-referrer"
                        className="w-full aspect-square rounded-xl object-cover bg-zinc-800 border border-zinc-200 dark:border-zinc-800"
                      />
                    )}
                    <p className="text-[11px] text-zinc-500 truncate">אווטאר לייב</p>
                  </div>

                  <div className="space-y-1 text-center">
                    <img
                      src={selectedTemplate.referenceFrameUrl}
                      alt="פריים שוט"
                      referrerPolicy="no-referrer"
                      className="w-full aspect-square rounded-xl object-cover bg-zinc-800 border border-zinc-200 dark:border-zinc-800"
                    />
                    <p className="text-[11px] text-zinc-500 truncate">פריים השוט</p>
                  </div>

                  <div className="space-y-1 text-center">
                    {displayedCharacterImageUrl ? (
                      <img
                        src={displayedCharacterImageUrl}
                        alt="דמות שנוצרה ב־OpenAI"
                        referrerPolicy="no-referrer"
                        className="w-full aspect-square rounded-xl object-cover bg-zinc-900 border-2 border-rose-600"
                      />
                    ) : (
                      <div className="w-full aspect-square rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 flex items-center justify-center p-2 text-[11px] text-zinc-400">
                        נוצרת בלחיצה על ״צור מתנה אישית״
                      </div>
                    )}
                    <p className="text-[11px] font-medium text-zinc-800 dark:text-zinc-200 truncate">
                      דמות OpenAI
                    </p>
                  </div>
                </div>
              </section>

              {/* Saved Ready-for-Live Personalized Gifts Cache */}
              <section
                aria-labelledby="ready-gifts-heading"
                className="bg-white dark:bg-[#0B1120] border border-slate-200 dark:border-slate-800/90 rounded-2xl p-5 flex flex-col justify-between gap-3"
              >
                <div>
                  <h4
                    id="ready-gifts-heading"
                    className="font-display text-sm font-bold text-zinc-950 dark:text-zinc-50"
                  >
                    מתנות אישיות מוכנות ללייב ({personalizedGifts.length})
                  </h4>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                    נשמרות בשרת לפי מתנה ומשתתף להפעלה מיידית בשידורים חוזרים
                  </p>
                </div>

                {personalizedGifts.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 p-4 text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
                    טרם נשמרו מתנות אישיות מוכנות ללייב. מתנה מופיעה כאן רק לאחר ש־OpenAI יצר את הדמות, Kling ערך את השוט ונוצר קובץ WebP שקוף ומוכן לניגון.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-44 overflow-y-auto">
                    {personalizedGifts.map((pg) => (
                      <div
                        key={pg.id}
                        className="flex items-center justify-between gap-2 p-2 rounded-xl border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800/40"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedGiftId(pg.giftId);
                            setSelectedParticipantId(pg.primaryParticipantId);
                          }}
                          className="flex items-center gap-2.5 text-right min-w-0 flex-1 cursor-pointer"
                        >
                          <img
                            src={pg.participantAvatarUrl}
                            alt={pg.participantSummary}
                            referrerPolicy="no-referrer"
                            className="w-8 h-8 rounded-full object-cover shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                              {pg.participantSummary}
                            </p>
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                              {pg.giftName} · {MODE_LABELS[pg.adaptationMode]}
                            </p>
                          </div>
                        </button>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <a
                            href={`${pg.webpOverlayUrl.split('?')[0]}?download=1`}
                            download
                            aria-label={`הורד WebP שקוף עבור ${pg.participantSummary}`}
                            className="p-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => handlePlayInLive(pg)}
                            className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <Play className="w-3 h-3 fill-current" />
                            <span>הפעל בלייב</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      )}

      {/* Template Import / Clean Mask Modal */}
      <TemplatePreparationModal
        open={templateModal.open}
        mode={templateModal.mode}
        template={templateModal.template}
        galleryVideos={galleryVideos}
        initialGalleryVideoId={templateModal.initialGalleryVideoId}
        defaultCategory={activeCategory === 'all' ? 'replace' : activeCategory}
        onClose={() => setTemplateModal((prev) => ({ ...prev, open: false }))}
        onCreated={(created) => {
          setTemplates((prev) => [created, ...prev]);
          initDraftsFromTemplates([created]);
          setSelectedGiftId(created.id);
          setTemplateModal({
            open: true,
            mode: 'edit',
            template: created,
          });
          onGalleryNeedsRefresh();
        }}
        onUpdated={(updated) => {
          setTemplates((prev) =>
            prev.map((t) => (t.id === updated.id ? updated : t))
          );
          setTemplateModal((prev) => ({ ...prev, template: updated }));
        }}
      />
    </div>
  );
};
