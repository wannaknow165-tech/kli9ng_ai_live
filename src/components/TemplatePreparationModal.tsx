import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Link2,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AdaptationMode,
  EffectShotSegment,
  EffectTemplate,
  MaskMarkerPoint,
  OverlayMaskSettings,
} from '../types/effects';
import type { VideoItem } from '../types/gallery';
import { formatDuration } from '../utils/tiktokRules';

interface TemplatePreparationModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  template: EffectTemplate | null;
  galleryVideos: VideoItem[];
  initialGalleryVideoId?: string | null;
  defaultCategory?: AdaptationMode;
  onClose: () => void;
  onCreated: (template: EffectTemplate) => void;
  onUpdated: (template: EffectTemplate) => void;
}

const PRESET_ELEMENTS = [
  'הדמות הראשית',
  'שיער ופרווה',
  'גלימה ושריון',
  'חרב / קלשון / אביזר',
  'מים, שלג ועשן',
  'ברקים והילת אור',
];

export const TemplatePreparationModal: React.FC<TemplatePreparationModalProps> = ({
  open,
  mode,
  template,
  galleryVideos,
  initialGalleryVideoId,
  defaultCategory = 'replace',
  onClose,
  onCreated,
  onUpdated,
}) => {
  // Create-mode state
  const [sourceType, setSourceType] = useState<'tiktok' | 'upload' | 'gallery'>('tiktok');
  const [createCategory, setCreateCategory] = useState<AdaptationMode>(defaultCategory);
  const [tiktokUrl, setTiktokUrl] = useState('');
  const [selectedGalleryId, setSelectedGalleryId] = useState('');
  const [uploadedVideoName, setUploadedVideoName] = useState('');
  const [uploadedVideoDataUrl, setUploadedVideoDataUrl] = useState('');
  const [createName, setCreateName] = useState('');
  const [manualCreateBounds, setManualCreateBounds] = useState(false);
  const [createCropTop, setCreateCropTop] = useState(0);
  const [createTrimStart, setCreateTrimStart] = useState(0);
  const [createTrimEnd, setCreateTrimEnd] = useState(10);

  // Edit-mode state
  const [name, setName] = useState('');
  const [trimStartSec, setTrimStartSec] = useState(0);
  const [trimEndSec, setTrimEndSec] = useState(6);
  const [cropTopPercent, setCropTopPercent] = useState(0);
  const [cropBottomPercent, setCropBottomPercent] = useState(0);
  const [refTimestamp, setRefTimestamp] = useState(1.5);
  const [markerBrush, setMarkerBrush] = useState<'include' | 'exclude'>('include');
  const [shots, setShots] = useState<EffectShotSegment[]>([]);
  const [overlayElements, setOverlayElements] = useState<string[]>([]);
  const [customElementInput, setCustomElementInput] = useState('');
  const [maskSettings, setMaskSettings] = useState<OverlayMaskSettings>({
    colorTolerance: 32,
    featherPx: 1,
    stageAnchorX: 0.5,
    stageAnchorY: 0.52,
    stageScalePercent: 95,
    markers: [],
  });

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const frameContainerRef = useRef<HTMLDivElement | null>(null);
  const videoUploadInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setSavedNotice(false);

    if (mode === 'create') {
      if (initialGalleryVideoId) {
        setSourceType('gallery');
        setSelectedGalleryId(initialGalleryVideoId);
        const found = galleryVideos.find((g) => g.id === initialGalleryVideoId);
        setCreateName(found ? found.title.slice(0, 50) : '');
      } else {
        setSourceType('tiktok');
        setSelectedGalleryId(galleryVideos[0]?.id || '');
        setCreateName('');
      }
      setCreateCategory(defaultCategory);
      setTiktokUrl('');
      setUploadedVideoName('');
      setUploadedVideoDataUrl('');
      setManualCreateBounds(false);
      setCreateCropTop(0);
      setCreateTrimStart(0);
      setCreateTrimEnd(10);
    } else if (template) {
      setName(template.name);
      setTrimStartSec(template.trimStartSec);
      setTrimEndSec(template.trimEndSec);
      setCropTopPercent(template.cropTopPercent);
      setCropBottomPercent(template.cropBottomPercent || 0);
      setRefTimestamp(template.referenceTimestampSec);
      setShots(template.shots);
      setOverlayElements(template.overlayElements);
      setMaskSettings({
        ...template.maskSettings,
        markers: template.maskSettings.markers || [],
      });
    }
  }, [open, mode, template, galleryVideos, initialGalleryVideoId, defaultCategory]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleVideoFileChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setErrorMsg(null);
    if (file.size > 45 * 1024 * 1024) {
      setErrorMsg('קובץ הווידאו גדול מדי (עד 45MB).');
      return;
    }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('שגיאה בקריאת קובץ הווידאו.'));
        reader.readAsDataURL(file);
      });
      setUploadedVideoName(file.name);
      setUploadedVideoDataUrl(dataUrl);
      if (!createName) {
        setCreateName(file.name.replace(/\.[^.]+$/, '').slice(0, 48));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'שגיאה בטעינת קובץ הווידאו.');
    }
  };

  const handleFrameMarkerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = frameContainerRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const normX = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
    const normY = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / rect.height));
    const newPoint: MaskMarkerPoint = {
      id: `mk_${Date.now().toString(36)}`,
      x: Number(normX.toFixed(3)),
      y: Number(normY.toFixed(3)),
      kind: markerBrush,
    };
    setMaskSettings((prev) => ({
      ...prev,
      markers: [...(prev.markers || []).slice(-22), newPoint],
    }));
  };

  const toggleElement = (el: string) => {
    setOverlayElements((prev) =>
      prev.includes(el) ? prev.filter((item) => item !== el) : [...prev, el]
    );
  };

  const addCustomElement = () => {
    const clean = customElementInput.trim();
    if (!clean) return;
    if (!overlayElements.includes(clean)) {
      setOverlayElements((prev) => [...prev, clean]);
    }
    setCustomElementInput('');
  };

  const handleAddShot = () => {
    const maxDur = template?.durationSec || 6;
    const lastEnd = shots.length > 0 ? shots[shots.length - 1].endSec : 0;
    const start = Math.min(Math.max(0, maxDur - 0.5), lastEnd);
    setShots((prev) => [
      ...prev,
      {
        id: `shot_${Date.now().toString(36)}`,
        label: `שוט ${prev.length + 1}`,
        startSec: Number(start.toFixed(1)),
        endSec: Number(maxDur.toFixed(1)),
        hasCharacter: true,
      },
    ]);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sourceType === 'upload' && !uploadedVideoDataUrl) {
      setErrorMsg('נא לבחור קובץ וידאו מהמחשב להעלאה.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/effects/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: createName,
          category: createCategory,
          tiktokUrl: sourceType === 'tiktok' ? tiktokUrl : undefined,
          uploadedVideoDataUrl:
            sourceType === 'upload' ? uploadedVideoDataUrl : undefined,
          galleryVideoId: sourceType === 'gallery' ? selectedGalleryId : undefined,
          trimStartSec: manualCreateBounds ? createTrimStart : undefined,
          trimEndSec: manualCreateBounds ? createTrimEnd : undefined,
          cropTopPercent: manualCreateBounds ? createCropTop : undefined,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload.error || 'שגיאה בייבוא וניקוי המתנה.');
      }
      onCreated(payload.template as EffectTemplate);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'שגיאה בהכנת המתנה.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async (rebuildPreviewWebp: boolean) => {
    if (!template) return;
    setSaving(true);
    setErrorMsg(null);
    setSavedNotice(false);
    try {
      const res = await fetch(`/api/effects/templates/${encodeURIComponent(template.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          trimStartSec,
          trimEndSec,
          cropTopPercent,
          cropBottomPercent,
          referenceTimestampSec: refTimestamp,
          shots,
          overlayElements,
          maskSettings,
          rebuildPreviewWebp,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload.error || 'שגיאה בשמירת הגדרות המתנה.');
      }
      onUpdated(payload.template as EffectTemplate);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'שגיאה בעדכון המתנה.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="template-modal-heading"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/75"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl max-h-[92vh] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2
              id="template-modal-heading"
              className="font-display text-lg font-bold text-zinc-950 dark:text-zinc-50"
            >
              {mode === 'create'
                ? 'ייבוא מתנה חדשה וניקוי אוטומטי'
                : `ניקוי סרטון המקור ומסכת שקיפות: ${template?.name}`}
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
              {mode === 'create'
                ? 'ייבא מלינק של טיקטוק, מקובץ וידאו במחשב או מהגלריה — המערכת סורקת את מלוא הסרטון לאיתור האנימציה הנקייה.'
                : 'קבע נקודת התחלה וסיום נקייה וסמן על הפריים אזורי ״כלול באפקט״ או ״הסר מהאפקט״ למעקב לאורך השוט.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="סגור חלון עריכת מתנה"
            className="p-2 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1">
          {errorMsg && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300"
            >
              {errorMsg}
            </div>
          )}

          {mode === 'create' ? (
            <form id="create-template-form" onSubmit={handleCreateSubmit} className="space-y-5">
              {/* Source Switcher */}
              <div className="inline-flex flex-wrap p-1 rounded-xl bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700">
                <button
                  type="button"
                  onClick={() => setSourceType('tiktok')}
                  className={`px-4 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    sourceType === 'tiktok'
                      ? 'bg-white dark:bg-zinc-900 text-zinc-950 dark:text-zinc-50'
                      : 'text-zinc-600 dark:text-zinc-400'
                  }`}
                >
                  לינק מטיקטוק
                </button>
                <button
                  type="button"
                  onClick={() => setSourceType('upload')}
                  className={`px-4 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    sourceType === 'upload'
                      ? 'bg-white dark:bg-zinc-900 text-zinc-950 dark:text-zinc-50'
                      : 'text-zinc-600 dark:text-zinc-400'
                  }`}
                >
                  העלה קובץ וידאו ידנית
                </button>
                <button
                  type="button"
                  onClick={() => setSourceType('gallery')}
                  className={`px-4 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    sourceType === 'gallery'
                      ? 'bg-white dark:bg-zinc-900 text-zinc-950 dark:text-zinc-50'
                      : 'text-zinc-600 dark:text-zinc-400'
                  }`}
                >
                  סרטון שמור מהגלריה ({galleryVideos.length})
                </button>
              </div>

              {sourceType === 'tiktok' && (
                <div>
                  <label
                    htmlFor="tpl-tiktok-url"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                  >
                    כתובת קישור של סרטון המתנה בטיקטוק
                  </label>
                  <div className="relative">
                    <Link2 className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
                    <input
                      id="tpl-tiktok-url"
                      type="url"
                      dir="ltr"
                      required
                      value={tiktokUrl}
                      onChange={(e) => setTiktokUrl(e.target.value)}
                      placeholder="https://vt.tiktok.com/..."
                      className="w-full h-11 pr-10 pl-4 text-left text-sm rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-600"
                    />
                  </div>
                </div>
              )}

              {sourceType === 'upload' && (
                <div className="space-y-2">
                  <label
                    htmlFor="tpl-video-upload"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                  >
                    בחר קובץ וידאו של מתנה מהמחשב (MP4 / MOV)
                  </label>
                  <input
                    ref={videoUploadInputRef}
                    id="tpl-video-upload"
                    type="file"
                    accept="video/mp4,video/quicktime,video/x-m4v"
                    onChange={handleVideoFileChosen}
                    className="sr-only"
                  />
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => videoUploadInputRef.current?.click()}
                      className="px-4 h-11 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                    >
                      <Upload className="w-4 h-4" />
                      <span>בחר קובץ וידאו</span>
                    </button>
                    <span className="text-xs text-zinc-600 dark:text-zinc-400 truncate">
                      {uploadedVideoName || 'טרם נבחר קובץ'}
                    </span>
                  </div>
                </div>
              )}

              {sourceType === 'gallery' && (
                <div>
                  <label
                    htmlFor="tpl-gallery-select"
                    className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                  >
                    בחר סרטון מתוך הגלריה
                  </label>
                  <div className="relative">
                    <select
                      id="tpl-gallery-select"
                      value={selectedGalleryId}
                      onChange={(e) => setSelectedGalleryId(e.target.value)}
                      className="w-full h-11 pr-3.5 pl-9 appearance-none text-sm rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-600"
                    >
                      {galleryVideos.map((vid) => (
                        <option key={vid.id} value={vid.id}>
                          {vid.title} (@{vid.authorHandle} · {formatDuration(vid.durationSec)})
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
                  </div>
                </div>
              )}

              <div>
                <label
                  htmlFor="tpl-create-name"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  שם המתנה בדשבורד
                </label>
                <input
                  id="tpl-create-name"
                  type="text"
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  placeholder="לדוגמה: מתנת דרקון הקרח / אביר האור"
                  className="w-full h-11 px-3.5 text-sm rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-cyan-500"
                />
              </div>

              <div>
                <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
                  שיוך לקטגוריה מבין שלוש הקטגוריות (להצעות ב־API)
                </span>
                <div
                  role="group"
                  aria-label="בחירת קטגוריה למתנה החדשה"
                  className="grid grid-cols-1 sm:grid-cols-3 gap-2"
                >
                  {(
                    [
                      { id: 'replace', label: 'החלפת דמות' },
                      { id: 'join', label: 'צירוף דמות' },
                      { id: 'ride', label: 'רכיבה על יצור או עצם' },
                    ] as Array<{ id: AdaptationMode; label: string }>
                  ).map((cat) => {
                    const active = createCategory === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setCreateCategory(cat.id)}
                        className={`h-10 px-3 rounded-xl border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                          active
                            ? 'border-cyan-500 bg-cyan-500 text-slate-950 font-semibold'
                            : 'border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                        }`}
                      >
                        {cat.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={manualCreateBounds}
                    onChange={(e) => setManualCreateBounds(e.target.checked)}
                    className="rounded accent-rose-600"
                  />
                  <span>הגדר חיתוך זמנים ידני מראש (אופציונלי — כברירת מחדל המערכת מזהה אוטומטית)</span>
                </label>

                {manualCreateBounds && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label
                        htmlFor="tpl-trim-start"
                        className="block text-xs text-zinc-600 dark:text-zinc-400 mb-1"
                      >
                        התחלת מתנה נקייה (שניות)
                      </label>
                      <input
                        id="tpl-trim-start"
                        type="number"
                        step="0.1"
                        min={0}
                        value={createTrimStart}
                        onChange={(e) => setCreateTrimStart(Number(e.target.value) || 0)}
                        className="w-full h-10 px-3 text-sm font-mono-tabular rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="tpl-trim-end"
                        className="block text-xs text-zinc-600 dark:text-zinc-400 mb-1"
                      >
                        סיום מתנה נקייה (שניות)
                      </label>
                      <input
                        id="tpl-trim-end"
                        type="number"
                        step="0.1"
                        min={0.5}
                        value={createTrimEnd}
                        onChange={(e) => setCreateTrimEnd(Number(e.target.value) || 5)}
                        className="w-full h-10 px-3 text-sm font-mono-tabular rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="tpl-crop-top"
                        className="block text-xs text-zinc-600 dark:text-zinc-400 mb-1"
                      >
                        חיתוך ממשק עליון (% מהגובה)
                      </label>
                      <input
                        id="tpl-crop-top"
                        type="number"
                        min={0}
                        max={55}
                        value={createCropTop}
                        onChange={(e) => setCreateCropTop(Number(e.target.value) || 0)}
                        className="w-full h-10 px-3 text-sm font-mono-tabular rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950"
                      />
                    </div>
                  </div>
                )}
              </div>
            </form>
          ) : (
            template && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Right Column (5 cols): Interactive Include / Exclude Mask Editor + Clean Video Player */}
                <div className="lg:col-span-5 space-y-4">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        סימון אזורים על הפריים (נעקבים לאורך השוט)
                      </span>
                      <div className="inline-flex p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700">
                        <button
                          type="button"
                          onClick={() => setMarkerBrush('include')}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                            markerBrush === 'include'
                              ? 'bg-emerald-600 text-white'
                              : 'text-zinc-600 dark:text-zinc-400'
                          }`}
                        >
                          <Plus className="w-3 h-3" />
                          <span>כלול באפקט</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setMarkerBrush('exclude')}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                            markerBrush === 'exclude'
                              ? 'bg-red-600 text-white'
                              : 'text-zinc-600 dark:text-zinc-400'
                          }`}
                        >
                          <Minus className="w-3 h-3" />
                          <span>הסר מהאפקט</span>
                        </button>
                      </div>
                    </div>

                    {/* Interactive Frame + Vector SVG Markers (Zero inline styles) */}
                    <div
                      ref={frameContainerRef}
                      onClick={handleFrameMarkerClick}
                      role="button"
                      tabIndex={0}
                      aria-label="פריים ייחוס של המתנה — לחץ להוספת נקודת כלול באפקט או הסר מהאפקט"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setMaskSettings((prev) => ({
                            ...prev,
                            markers: [
                              ...(prev.markers || []),
                              {
                                id: `mk_${Date.now().toString(36)}`,
                                x: 0.5,
                                y: 0.5,
                                kind: markerBrush,
                              },
                            ],
                          }));
                        }
                      }}
                      className="relative aspect-[9/16] max-h-96 mx-auto rounded-xl overflow-hidden bg-zinc-950 border border-zinc-300 dark:border-zinc-700 cursor-crosshair select-none"
                    >
                      <img
                        src={template.referenceFrameUrl}
                        alt={template.name}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover pointer-events-none"
                      />

                      <svg
                        viewBox="0 0 100 100"
                        preserveAspectRatio="none"
                        className="pointer-events-none absolute inset-0 w-full h-full"
                      >
                        {(maskSettings.markers || []).map((mk) => (
                          <g key={mk.id}>
                            <circle
                              cx={mk.x * 100}
                              cy={mk.y * 100}
                              r="3.2"
                              fill={mk.kind === 'include' ? '#16a34a' : '#dc2626'}
                              stroke="#ffffff"
                              strokeWidth="0.8"
                            />
                            <text
                              x={mk.x * 100}
                              y={mk.y * 100 + 1.1}
                              textAnchor="middle"
                              fill="#ffffff"
                              fontSize="3.8"
                              fontWeight="bold"
                            >
                              {mk.kind === 'include' ? '+' : '−'}
                            </text>
                          </g>
                        ))}
                      </svg>
                    </div>

                    <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                      <span>
                        נקודות פעילות: {(maskSettings.markers || []).length} (ירוק = כלול, אדום = הסר)
                      </span>
                      {(maskSettings.markers || []).length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setMaskSettings((prev) => ({ ...prev, markers: [] }))
                          }
                          className="inline-flex items-center gap-1 text-zinc-600 dark:text-zinc-300 hover:text-red-600 cursor-pointer whitespace-nowrap"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>נקה סימונים</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Clean Base Video Player */}
                  <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
                    <span className="block text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      נגן הווידאו הנקי השמור בתבנית (
                      <span dir="ltr" className="font-mono-tabular">
                        {template.width}×{template.height}
                      </span>
                      )
                    </span>
                    <video
                      src={template.cleanVideoUrl}
                      controls
                      playsInline
                      className="w-full max-h-56 rounded-xl bg-black object-contain"
                    />
                  </div>
                </div>

                {/* Left Column (7 cols): Trim Controls, Alpha Sensitivity, Elements & Shots */}
                <div className="lg:col-span-7 space-y-5">
                  <div>
                    <label
                      htmlFor="edit-tpl-name"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                    >
                      שם המתנה
                    </label>
                    <input
                      id="edit-tpl-name"
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full h-10 px-3 text-sm rounded-xl border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950"
                    />
                  </div>

                  {/* Video Trim & UI Border Crop Controls */}
                  <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-950/60 border border-zinc-200 dark:border-zinc-800 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        חיתוך הקטע הנקי מתוך סרטון המקור (אורך מקור מלא:{' '}
                        <span dir="ltr" className="font-mono-tabular">
                          {template.rawDurationSec}s
                        </span>
                        )
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <label
                          htmlFor="edit-trim-start"
                          className="block text-[11px] text-zinc-600 dark:text-zinc-400 mb-1"
                        >
                          התחלה (שניות)
                        </label>
                        <input
                          id="edit-trim-start"
                          type="number"
                          step="0.1"
                          min={0}
                          value={trimStartSec}
                          onChange={(e) => setTrimStartSec(Number(e.target.value) || 0)}
                          className="w-full h-9 px-2.5 text-xs font-mono-tabular rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="edit-trim-end"
                          className="block text-[11px] text-zinc-600 dark:text-zinc-400 mb-1"
                        >
                          סיום (שניות)
                        </label>
                        <input
                          id="edit-trim-end"
                          type="number"
                          step="0.1"
                          min={0.5}
                          value={trimEndSec}
                          onChange={(e) => setTrimEndSec(Number(e.target.value) || 5)}
                          className="w-full h-9 px-2.5 text-xs font-mono-tabular rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="edit-crop-top"
                          className="block text-[11px] text-zinc-600 dark:text-zinc-400 mb-1"
                        >
                          חיתוך עליון (%)
                        </label>
                        <input
                          id="edit-crop-top"
                          type="number"
                          min={0}
                          max={55}
                          value={cropTopPercent}
                          onChange={(e) => setCropTopPercent(Number(e.target.value) || 0)}
                          className="w-full h-9 px-2.5 text-xs font-mono-tabular rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="edit-ref-ts"
                          className="block text-[11px] text-zinc-600 dark:text-zinc-400 mb-1"
                        >
                          פריים ייחוס (שנייה)
                        </label>
                        <input
                          id="edit-ref-ts"
                          type="number"
                          step="0.1"
                          min={0}
                          max={template.durationSec}
                          value={refTimestamp}
                          onChange={(e) => setRefTimestamp(Number(e.target.value) || 0)}
                          className="w-full h-9 px-2.5 text-xs font-mono-tabular rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                      <div>
                        <label
                          htmlFor="edit-tpl-tolerance"
                          className="block text-xs text-zinc-700 dark:text-zinc-300 mb-1"
                        >
                          רגישות ניקוי רקע וחללים פנימיים ({maskSettings.colorTolerance})
                        </label>
                        <input
                          id="edit-tpl-tolerance"
                          type="range"
                          min={16}
                          max={68}
                          value={maskSettings.colorTolerance}
                          onChange={(e) =>
                            setMaskSettings((prev) => ({
                              ...prev,
                              colorTolerance: Number(e.target.value),
                            }))
                          }
                          className="w-full accent-rose-600"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="edit-tpl-feather"
                          className="block text-xs text-zinc-700 dark:text-zinc-300 mb-1"
                        >
                          ריכוך קצוות לשיער, עשן והילה ({maskSettings.featherPx}px)
                        </label>
                        <input
                          id="edit-tpl-feather"
                          type="range"
                          min={0}
                          max={3}
                          value={maskSettings.featherPx}
                          onChange={(e) =>
                            setMaskSettings((prev) => ({
                              ...prev,
                              featherPx: Number(e.target.value),
                            }))
                          }
                          className="w-full accent-rose-600"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Overlay Elements */}
                  <div className="space-y-2 pt-1">
                    <span className="block text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      אלמנטים לשימור בשקיפות (דמות, שיער, פרווה, כלי נשק, עשן, ברקים והילה)
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {Array.from(new Set([...PRESET_ELEMENTS, ...overlayElements])).map(
                        (el) => {
                          const active = overlayElements.includes(el);
                          return (
                            <button
                              key={el}
                              type="button"
                              onClick={() => toggleElement(el)}
                              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                                active
                                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                                  : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                              }`}
                            >
                              {el}
                            </button>
                          );
                        }
                      )}
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      <label htmlFor="custom-overlay-element" className="sr-only">
                        אלמנט נוסף
                      </label>
                      <input
                        id="custom-overlay-element"
                        type="text"
                        value={customElementInput}
                        onChange={(e) => setCustomElementInput(e.target.value)}
                        placeholder="הוסף אלמנט נוסף (למשל: כנפי דרקון, שובל כוכבים)..."
                        className="flex-1 h-9 px-3 text-xs rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950"
                      />
                      <button
                        type="button"
                        onClick={addCustomElement}
                        className="px-3 h-9 rounded-lg border border-zinc-200 dark:border-zinc-700 text-xs font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer whitespace-nowrap"
                      >
                        הוסף
                      </button>
                    </div>
                  </div>

                  {/* Shot Breakdown */}
                  <div className="space-y-2.5 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="block text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          חלוקת שוטים במתנה (עד 15 שניות לקטע ב־Kling)
                        </span>
                        <span className="text-xs text-zinc-500 dark:text-zinc-400">
                          שוטים ללא משתתף מועתקים ישירות מהווידאו הנקי ומחוברים מחדש ברצף.
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={handleAddShot}
                        className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 dark:text-rose-400 hover:underline whitespace-nowrap cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>הוסף שוט</span>
                      </button>
                    </div>

                    <div className="space-y-2 max-h-48 overflow-y-auto pl-1">
                      {shots.map((shot, idx) => (
                        <div
                          key={shot.id}
                          className="flex flex-wrap sm:flex-nowrap items-center gap-2 p-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50 text-xs"
                        >
                          <input
                            type="text"
                            aria-label={`תיאור שוט ${idx + 1}`}
                            value={shot.label}
                            onChange={(e) =>
                              setShots((prev) =>
                                prev.map((s, i) =>
                                  i === idx ? { ...s, label: e.target.value } : s
                                )
                              )
                            }
                            className="flex-1 min-w-[130px] h-8 px-2.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900"
                          />
                          <div className="flex items-center gap-1 font-mono-tabular" dir="ltr">
                            <input
                              type="number"
                              step="0.1"
                              aria-label={`התחלת שוט ${idx + 1}`}
                              value={shot.startSec}
                              onChange={(e) =>
                                setShots((prev) =>
                                  prev.map((s, i) =>
                                    i === idx
                                      ? { ...s, startSec: Number(e.target.value) || 0 }
                                      : s
                                  )
                                )
                              }
                              className="w-16 h-8 px-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-center"
                            />
                            <span>-</span>
                            <input
                              type="number"
                              step="0.1"
                              aria-label={`סיום שוט ${idx + 1}`}
                              value={shot.endSec}
                              onChange={(e) =>
                                setShots((prev) =>
                                  prev.map((s, i) =>
                                    i === idx
                                      ? { ...s, endSec: Number(e.target.value) || 0 }
                                      : s
                                  )
                                )
                              }
                              className="w-16 h-8 px-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-center"
                            />
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              setShots((prev) =>
                                prev.map((s, i) =>
                                  i === idx ? { ...s, hasCharacter: !s.hasCharacter } : s
                                )
                              )
                            }
                            className={`px-2.5 h-8 rounded-lg font-medium transition-colors whitespace-nowrap cursor-pointer ${
                              shot.hasCharacter
                                ? 'bg-rose-600 text-white'
                                : 'bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300'
                            }`}
                          >
                            {shot.hasCharacter ? 'עריכת דמות (Kling)' : 'העתק מהמקור'}
                          </button>

                          {shots.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setShots((prev) => prev.filter((_, i) => i !== idx))
                              }
                              aria-label={`מחק שוט ${idx + 1}`}
                              className="p-1.5 text-zinc-400 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3 shrink-0 bg-zinc-50/70 dark:bg-zinc-950/50">
          <div className="flex items-center gap-2 text-xs">
            {savedNotice && (
              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                <Check className="w-4 h-4" />
                <span>המתנה הנקייה, המסכה והגדרות השוטים נשמרו בהצלחה</span>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer whitespace-nowrap"
            >
              סגור
            </button>

            {mode === 'create' ? (
              <button
                type="submit"
                form="create-template-form"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-60 cursor-pointer whitespace-nowrap"
              >
                {saving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>סורק וידאו ומבודד מתנה נקייה...</span>
                  </>
                ) : (
                  <span>ייבא ושמור מתנה נקייה</span>
                )}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSaveEdit(true)}
                  className="px-4 py-2.5 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-60 cursor-pointer whitespace-nowrap"
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  <span>שמור ועדכן תצוגת WebP שקוף</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSaveEdit(false)}
                  className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold disabled:opacity-60 cursor-pointer whitespace-nowrap"
                >
                  שמור הגדרות
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
