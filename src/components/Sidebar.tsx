import React from 'react';
import {
  Bookmark,
  Compass,
  Film,
  Gift,
  HardDrive,
  Repeat,
  UserPlus,
  X,
} from 'lucide-react';
import type { AdaptationMode } from '../types/effects';
import type { GalleryStats } from '../types/gallery';
import { formatBytes } from '../utils/tiktokRules';

export type GiftCategoryFilter = 'all' | AdaptationMode;

interface SidebarProps {
  activeWorkspace: 'gifts' | 'gallery';
  onSelectWorkspace: (workspace: 'gifts' | 'gallery') => void;
  activeGiftCategory: GiftCategoryFilter;
  onSelectGiftCategory: (category: GiftCategoryFilter) => void;
  stats: GalleryStats;
  activeGalleryFilter: string;
  onSelectGalleryFilter: (id: string) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const PREDEFINED_GIFT_CATEGORIES: Array<{
  id: AdaptationMode;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'replace', label: 'החלפת דמות', icon: Repeat },
  { id: 'join', label: 'צירוף דמות', icon: UserPlus },
  { id: 'ride', label: 'רכיבה על יצור או עצם', icon: Compass },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeWorkspace,
  onSelectWorkspace,
  activeGiftCategory,
  onSelectGiftCategory,
  stats,
  activeGalleryFilter,
  onSelectGalleryFilter,
  mobileOpen,
  onCloseMobile,
}) => {
  const handleSelectGiftCategory = (cat: GiftCategoryFilter) => {
    onSelectWorkspace('gifts');
    onSelectGiftCategory(cat);
    onCloseMobile();
  };

  const handleSelectGallery = (filterId: string) => {
    onSelectWorkspace('gallery');
    onSelectGalleryFilter(filterId);
    onCloseMobile();
  };

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-white dark:bg-[#090E1A] border-l border-slate-200 dark:border-slate-800/90">
      <div>
        {/* Brand Header */}
        <div className="flex items-center justify-between px-5 h-16 border-b border-slate-200 dark:border-slate-800/90">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              handleSelectGiftCategory('all');
            }}
            className="font-display text-lg font-bold tracking-tight text-slate-950 dark:text-slate-50 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-500"
          >
            ReelsVault
          </a>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="סגור תפריט צד"
            className="lg:hidden p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Main Navigation: Strictly the 3 Predefined Categories + Source Gallery */}
        <nav aria-label="ניווט קטגוריות לייב וגלריה" className="p-4 space-y-6">
          <div className="space-y-1">
            <p className="px-3 pb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
              כור מתנות לייב (3D + API)
            </p>
            <button
              type="button"
              onClick={() => handleSelectGiftCategory('all')}
              className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeWorkspace === 'gifts' && activeGiftCategory === 'all'
                  ? 'bg-cyan-500 text-slate-950 font-semibold'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Gift className="w-4 h-4 shrink-0" />
                <span className="truncate">כל המתנות</span>
              </span>
            </button>
          </div>

          {/* The 3 Predefined Categories */}
          <div className="space-y-1 pt-2 border-t border-slate-200/80 dark:border-slate-800/80">
            <p className="px-3 pb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
              שלוש הקטגוריות
            </p>
            {PREDEFINED_GIFT_CATEGORIES.map((cat) => {
              const Icon = cat.icon;
              const isSelected =
                activeWorkspace === 'gifts' && activeGiftCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => handleSelectGiftCategory(cat.id)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    isSelected
                      ? 'bg-cyan-500 text-slate-950 font-semibold'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{cat.label}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* Source TikTok Videos Archive */}
          <div className="space-y-1 pt-2 border-t border-slate-200/80 dark:border-slate-800/80">
            <p className="px-3 pb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
              גלריית סרטוני מקור
            </p>
            <button
              type="button"
              onClick={() => handleSelectGallery('all')}
              className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeWorkspace === 'gallery' && activeGalleryFilter === 'all'
                  ? 'bg-cyan-500 text-slate-950 font-semibold'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Film className="w-4 h-4 shrink-0" />
                <span className="truncate">כל סרטוני המקור</span>
              </span>
              <span className="font-mono-tabular text-xs opacity-80">
                {stats.totalVideos}
              </span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectGallery('favorites')}
              className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeWorkspace === 'gallery' && activeGalleryFilter === 'favorites'
                  ? 'bg-cyan-500 text-slate-950 font-semibold'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Bookmark className="w-4 h-4 shrink-0" />
                <span className="truncate">שמורים ומועדפים</span>
              </span>
              <span className="font-mono-tabular text-xs opacity-80">
                {stats.favoritesCount}
              </span>
            </button>
          </div>
        </nav>
      </div>

      {/* Real Storage Summary Footer */}
      <div className="p-4 border-t border-slate-200 dark:border-slate-800/90">
        <div className="flex items-center gap-3 px-2 py-1">
          <HardDrive className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-slate-700 dark:text-slate-300 truncate">
              סרטוני מקור שמורים בשרת
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular mt-0.5 flex items-center gap-1.5">
              <span>{stats.totalVideos} קבצים</span>
              <span aria-hidden="true">·</span>
              <span dir="ltr">{formatBytes(stats.totalBytes)}</span>
            </p>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 h-screen sticky top-0">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/50 transition-opacity"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-72 max-w-[85vw] h-full">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
};
