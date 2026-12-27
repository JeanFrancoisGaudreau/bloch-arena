import { useRef } from 'react';
import { Brain, FolderOpen, LogOut, Users } from 'lucide-react';
import { useAuthStore } from '../store/useAuthStore';
import { useExamStore } from '../store/useExamStore';
import { assetUrl } from '../utils/assetUrl';

function SpineIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <rect x="18" y="4" width="12" height="5.5" rx="2" />
      <rect x="17" y="12" width="14" height="5.5" rx="2" />
      <rect x="16" y="20" width="16" height="6" rx="2" />
      <rect x="15.5" y="28.5" width="17" height="6.2" rx="2" />
      <path d="M17 37.5 L31 37.5 L26.5 44 L21.5 44 Z" />
      <path d="M12 7 L18 7 M30 7 L36 7 M11 15 L17 15 M31 15 L37 15 M10 23 L16 23 M32 23 L38 23 M10 31.5 L15.5 31.5 M32.5 31.5 L38 31.5" opacity="0.65" />
    </svg>
  );
}

function ShoulderIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className={className}>
      {/* Clavicle + Acromion */}
      <path d="M8 15 Q17 11 26 13 C30 13.5 33 14.5 35 16.5" />
      {/* Scapula body & glenoid fossa */}
      <path d="M12 20 L25 18 C27.5 18 28.5 22.5 27 26.5 C25 28.5 22 30 17 34 L13 28 Z" opacity="0.82" />
      {/* Humeral head & proximal shaft */}
      <path d="M31.5 18.5 C36.5 18 40 21.5 39.5 26 C39 29.5 37.2 31.5 36.2 33.5 L35.5 43" />
      <path d="M31.5 18.5 C29.5 20.5 29.2 25 30.8 28 C31.6 29.8 31.2 32.5 31 43" />
      {/* Glenohumeral joint space */}
      <path d="M29 20 Q28.2 24 29.5 27.5" opacity="0.55" strokeDasharray="2 2" />
    </svg>
  );
}

function KneeIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className={className}>
      {/* Femur */}
      <path d="M18 4 V16 C15 17 14 21 17 23 C19.5 24.5 21.5 23 23 22 C24.5 23 26.5 24.5 29 23 C32 21 31 17 28 16 V4" />
      {/* Patella */}
      <ellipse cx="35.5" cy="21" rx="3.2" ry="4.6" opacity="0.85" />
      {/* Tibia */}
      <path d="M16 27.5 C19.5 26 26.5 26 30 27.5 L27.5 33 V44 M18.5 44 V33 L16 27.5" />
      {/* Joint space / meniscus line */}
      <path d="M17 25.2 Q23 26.6 29 25.2" opacity="0.6" strokeDasharray="2 2" />
    </svg>
  );
}

function AbdomenIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className={className}>
      {/* Torso silhouette */}
      <path d="M11 6 C9 15 8 24 10 34 C11 38 13 42 16 44 M37 6 C39 15 40 24 38 34 C37 38 35 42 32 44" opacity="0.55" />
      {/* Liver */}
      <path d="M14 14 C18 11 26 12 29 14 C25 18 19 22 14 20 Z" />
      {/* Kidneys */}
      <path d="M18 26 C15 26 14 29 15.5 31.5 C17 33.5 19.5 32.5 19.5 30 C19.5 28 19.5 26 18 26 Z" opacity="0.9" />
      <path d="M30 26 C33 26 34 29 32.5 31.5 C31 33.5 28.5 32.5 28.5 30 C28.5 28 28.5 26 30 26 Z" opacity="0.9" />
      {/* Spine center & pelvis curve */}
      <line x1="24" y1="18" x2="24" y2="39" opacity="0.45" strokeDasharray="2 3" />
      <path d="M15 39 Q24 44 33 39" opacity="0.7" />
    </svg>
  );
}

export function RegionPickerModal() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const authUser = useAuthStore((s) => s.user);
  const signOut = useAuthStore((s) => s.signOut);
  const setShowAdminUsersModal = useAuthStore((s) => s.setShowAdminUsersModal);

  const loadAnatomy = useExamStore((s) => s.loadAnatomy);
  const openExamFromFile = useExamStore((s) => s.openExamFromFile);
  const isLoading = useExamStore((s) => s.isLoadingAnatomy);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void openExamFromFile(file);
    }
    e.target.value = '';
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#06090f]/94 backdrop-blur-md flex items-center justify-center p-6">
      <div className="w-full max-w-[820px] bg-[#0e1420] border border-[#243247] rounded-2xl shadow-2xl p-8 flex flex-col items-center gap-6">
        {/* Brand Header */}
        <div className="flex items-center gap-4">
          <img
            src={assetUrl('kspace-studio-icon.png')}
            alt="K-Space Studio icon"
            className="w-16 h-16 rounded-2xl object-contain drop-shadow-lg"
          />
          <img
            src={assetUrl('kspace-studio-wordmark.png')}
            alt="K-Space Studio"
            className="h-14 w-auto object-contain drop-shadow"
          />
        </div>

        {/* Simplified 5 Region Cards with Icons */}
        <div className="w-full grid grid-cols-6 gap-4">
          {/* Brain */}
          <button
            disabled={isLoading}
            onClick={() => void loadAnatomy('brain')}
            className="col-span-2 group flex flex-col items-center justify-center gap-3 bg-[#090d14] hover:bg-[#131d2e] border border-[#1f2937] hover:border-cyan-400/70 rounded-xl p-6 transition-all disabled:opacity-50"
          >
            <Brain className="w-11 h-11 text-cyan-300 group-hover:scale-105 transition-transform" strokeWidth={1.75} />
            <span className="text-lg font-bold text-white group-hover:text-cyan-200 transition-colors">
              Brain
            </span>
          </button>

          {/* Shoulder */}
          <button
            disabled={isLoading}
            onClick={() => void loadAnatomy('shoulder')}
            className="col-span-2 group flex flex-col items-center justify-center gap-3 bg-[#090d14] hover:bg-[#131d2e] border border-[#1f2937] hover:border-violet-400/70 rounded-xl p-6 transition-all disabled:opacity-50"
          >
            <ShoulderIcon className="w-11 h-11 text-violet-300 group-hover:scale-105 transition-transform" />
            <span className="text-lg font-bold text-white group-hover:text-violet-200 transition-colors">
              Shoulder
            </span>
          </button>

          {/* Knee */}
          <button
            disabled={isLoading}
            onClick={() => void loadAnatomy('knee')}
            className="col-span-2 group flex flex-col items-center justify-center gap-3 bg-[#090d14] hover:bg-[#131d2e] border border-[#1f2937] hover:border-emerald-400/70 rounded-xl p-6 transition-all disabled:opacity-50"
          >
            <KneeIcon className="w-11 h-11 text-emerald-300 group-hover:scale-105 transition-transform" />
            <span className="text-lg font-bold text-white group-hover:text-emerald-200 transition-colors">
              Knee
            </span>
          </button>

          {/* Spine */}
          <div className="col-span-3 bg-[#090d14] border border-[#1f2937] rounded-xl p-5 flex flex-col items-center justify-center gap-3">
            <div className="flex items-center gap-2.5">
              <SpineIcon className="w-9 h-9 text-amber-300" />
              <span className="text-lg font-bold text-white">Spine</span>
            </div>
            <div className="w-full grid grid-cols-3 gap-1.5">
              <button
                disabled={isLoading}
                onClick={() => void loadAnatomy('spine', 'cervical')}
                className="py-2 px-1 rounded-lg bg-[#111827] hover:bg-cyan-500 hover:text-slate-950 border border-cyan-500/40 text-cyan-200 text-[11px] font-semibold transition-colors whitespace-nowrap disabled:opacity-50"
              >
                Cervical Scout
              </button>
              <button
                disabled={isLoading}
                onClick={() => void loadAnatomy('spine', 'thoracic')}
                className="py-2 px-1 rounded-lg bg-[#111827] hover:bg-cyan-500 hover:text-slate-950 border border-cyan-500/40 text-cyan-200 text-[11px] font-semibold transition-colors whitespace-nowrap disabled:opacity-50"
              >
                Thoracic Scout
              </button>
              <button
                disabled={isLoading}
                onClick={() => void loadAnatomy('spine', 'lumbar')}
                className="py-2 px-1 rounded-lg bg-[#111827] hover:bg-cyan-500 hover:text-slate-950 border border-cyan-500/40 text-cyan-200 text-[11px] font-semibold transition-colors whitespace-nowrap disabled:opacity-50"
              >
                Lumbar Scout
              </button>
            </div>
          </div>

          {/* Abdomen */}
          <button
            disabled={isLoading}
            onClick={() => void loadAnatomy('abdomen')}
            className="col-span-3 group flex flex-col items-center justify-center gap-3 bg-[#090d14] hover:bg-[#131d2e] border border-[#1f2937] hover:border-sky-400/70 rounded-xl p-6 transition-all disabled:opacity-50"
          >
            <AbdomenIcon className="w-11 h-11 text-sky-300 group-hover:scale-105 transition-transform" />
            <span className="text-lg font-bold text-white group-hover:text-sky-200 transition-colors">
              Abdomen
            </span>
          </button>
        </div>

        {/* Open Saved Exam + Account Actions */}
        <div className="w-full pt-3 border-t border-[#1f2937] flex flex-wrap items-center justify-between gap-2.5">
          <button
            disabled={isLoading}
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[#111827] hover:bg-[#1a2538] border border-[#263449] text-sky-300 text-xs font-semibold transition-colors disabled:opacity-50"
          >
            <FolderOpen className="w-4 h-4" />
            <span>Open Saved Exam (.kspace)</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".kspace,.json,.gz"
            onChange={handleFileChange}
            className="hidden"
          />

          <div className="flex items-center gap-2">
            {authUser?.role === 'admin' && (
              <button
                type="button"
                onClick={() => setShowAdminUsersModal(true)}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/45 text-cyan-200 text-xs font-semibold transition-colors"
              >
                <Users className="w-3.5 h-3.5" />
                <span>Manage Users</span>
              </button>
            )}
            {authUser && (
              <button
                type="button"
                onClick={signOut}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#111827] hover:bg-[#1e293b] border border-[#263449] text-slate-300 hover:text-white text-xs font-medium transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out ({authUser.username})</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
