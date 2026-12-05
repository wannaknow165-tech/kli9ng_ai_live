export type AdaptationMode = 'replace' | 'join' | 'ride';

export interface MaskMarkerPoint {
  id: string;
  /** Normalized X (0..1) */
  x: number;
  /** Normalized Y (0..1) */
  y: number;
  /** 'include' = כלול באפקט, 'exclude' = הסר מהאפקט */
  kind: 'include' | 'exclude';
}

export interface DetectedSceneTarget {
  id: string;
  label: string;
  kind: 'character' | 'creature' | 'object' | 'open_spot';
  shotId: string;
  /** Normalized X (0..1) on frame */
  x: number;
  /** Normalized Y (0..1) on frame */
  y: number;
  width: number;
  height: number;
  recommendedMode: AdaptationMode;
  motionSummary: string;
}

export interface EffectShotSegment {
  id: string;
  label: string;
  startSec: number;
  endSec: number;
  /** True = edited by Kling when participant appears in this shot; False = copied from clean base */
  hasCharacter: boolean;
  referenceTimestampSec?: number;
}

export interface OverlayMaskSettings {
  /** Sensitivity to background color difference (16..75) */
  colorTolerance: number;
  /** Edge feather radius in pixels (0..3) for partial alpha on hair/smoke/glow */
  featherPx: number;
  /** Fixed normalized X anchor on live stage (0..1) */
  stageAnchorX: number;
  /** Fixed normalized Y anchor on live stage (0..1) */
  stageAnchorY: number;
  /** Fixed scale percentage on live stage (50..130) */
  stageScalePercent: number;
  /** Operator include/exclude points tracked across the shot */
  markers: MaskMarkerPoint[];
}

export interface SmartShotPlan {
  mode: AdaptationMode;
  targetId: string;
  targetLabel: string;
  shotId: string;
  enterSec: number;
  exitSec: number;
  referenceTimestampSec: number;
  positionX: number;
  positionY: number;
  scalePercent: number;
  gazeDirection: 'center' | 'left' | 'right' | 'follow_motion';
  layerOrder: 'front' | 'behind';
  summarySentence: string;
  openaiPosePrompt: string;
  klingMotionPrompt: string;
}

export interface ParticipantRoleAssignment {
  participantId: string;
  roleLabel: string;
  positionX: number;
  positionY: number;
  enterSec: number;
  exitSec: number;
}

export interface EffectTemplate {
  id: string;
  name: string;
  category?: AdaptationMode;
  giftGroup: 'primary_gift' | 'join_example' | 'custom_gift';
  sourceOrigin: 'tiktok_link' | 'uploaded_video' | 'attached_m4v';
  rawSourceUrl: string;
  rawDurationSec: number;
  cleanVideoUrl: string;
  referenceFrameUrl: string;
  previewWebpUrl?: string;
  durationSec: number;
  width: number;
  height: number;
  trimStartSec: number;
  trimEndSec: number;
  cropTopPercent: number;
  cropBottomPercent: number;
  referenceTimestampSec: number;
  defaultInstructions: Record<AdaptationMode, string>;
  detectedTargets: DetectedSceneTarget[];
  shots: EffectShotSegment[];
  overlayElements: string[];
  maskSettings: OverlayMaskSettings;
  createdAt: string;
}

export interface LiveParticipant {
  id: string;
  name: string;
  handle: string;
  avatarUrl: string;
  isManualUpload?: boolean;
  joinedAt: string;
}

/**
 * Exact 5-stage live status requested in Section 8:
 * מכין קטע → יוצר דמות ב־OpenAI → עורך ב־Kling → מייצא WebP שקוף → מוכן ללייב
 */
export type PipelineStageId =
  | 'preparing_segment'
  | 'creating_character_openai'
  | 'editing_kling'
  | 'exporting_webp'
  | 'ready_for_live';

export type PipelineJobStatus =
  | 'running'
  | 'awaiting_character_approval'
  | 'completed'
  | 'failed';

export type RtmpDispatchStatus =
  | 'idle'
  | 'queued'
  | 'streaming'
  | 'sent'
  | 'failed'
  | 'unconfigured';

export interface WebpTransparencyReport {
  isWebp: boolean;
  hasAlphaChannel: boolean;
  isAnimated: boolean;
  width: number;
  height: number;
  fileSizeBytes: number;
  transparentPixelRatio: number;
  frameCount: number;
}

export interface KlingEncodedSpec {
  width: number;
  height: number;
  fps: number;
  codec: string;
  durationSec: number;
  fileSizeBytes: number;
  maxAllowedSec: number;
  segmentsCount: number;
}

export interface SavedPersonalizedGift {
  id: string;
  giftId: string;
  giftName: string;
  participantIds: string[];
  primaryParticipantId: string;
  participantSummary: string;
  participantAvatarUrl: string;
  adaptationMode: AdaptationMode;
  operatorInstruction: string;
  characterImageUrl: string;
  editedVideoUrl: string;
  webpOverlayUrl: string;
  transparencyReport: WebpTransparencyReport;
  stageAnchorX: number;
  stageAnchorY: number;
  stageScalePercent: number;
  /** Strictly true ONLY after the final WebP file is verified on disk and playable */
  readyForLive: boolean;
  rtmpLastSentAt?: string;
  createdAt: string;
}

export interface PipelineJob {
  id: string;
  giftId: string;
  primaryParticipantId: string;
  roleAssignments: ParticipantRoleAssignment[];
  adaptationMode: AdaptationMode;
  operatorInstruction: string;
  controlMode: 'auto' | 'manual';
  shotPlan: SmartShotPlan;
  stage: PipelineStageId;
  failedStage?: PipelineStageId;
  status: PipelineJobStatus;
  klingTaskIds: Record<string, string>;
  encodedSpec?: KlingEncodedSpec;
  savedPreparedSegmentPaths: Record<string, string>;
  savedCharacterImagePath?: string;
  savedEditedShotPaths: Record<string, string>;
  preparingWebpUrl?: string;
  autoPushRtmp?: boolean;
  rtmpStatus?: RtmpDispatchStatus;
  characterImageUrl?: string;
  editedVideoUrl?: string;
  webpOverlayUrl?: string;
  personalizedGiftId?: string;
  errorMessage?: string;
  stepLog: string;
  createdAt: string;
  updatedAt: string;
}

export interface PlayerOfferEvent {
  id: string;
  giftId: string;
  giftName: string;
  category: AdaptationMode;
  jobId: string;
  preparingWebpUrl: string;
  finalWebpUrl?: string;
  rtmpStatus: RtmpDispatchStatus;
  offeredAt: string;
  updatedAt: string;
}

export interface PlayerTrackingRecord {
  playerId: string;
  playerName: string;
  playerHandle: string;
  avatarUrl: string;
  offeredGiftIds: string[];
  completedGiftIds: string[];
  rtmpSentCount: number;
  activePreparingWebpUrl?: string;
  activeJobId?: string;
  lastCategory?: AdaptationMode;
  lastOfferAt: string;
  events: PlayerOfferEvent[];
}

export interface RtmpBroadcastRecord {
  id: string;
  jobId?: string;
  giftId: string;
  giftName: string;
  playerId?: string;
  playerName?: string;
  maskedTargetUrl: string;
  status: RtmpDispatchStatus;
  startedAt: string;
  finishedAt?: string;
  message: string;
}

export interface EffectsProviderStatus {
  openaiConfigured: boolean;
  klingConfigured: boolean;
  klingMaxSegmentSec: number;
  rtmpConfigured?: boolean;
  rtmpMaskedTarget?: string | null;
  liveWebhookTokenConfigured?: boolean;
}

export interface EffectsStudioSnapshot {
  templates: EffectTemplate[];
  participants: LiveParticipant[];
  personalizedGifts: SavedPersonalizedGift[];
  jobs: PipelineJob[];
  providers: EffectsProviderStatus;
  playerLedger: PlayerTrackingRecord[];
  rtmpBroadcasts: RtmpBroadcastRecord[];
}

