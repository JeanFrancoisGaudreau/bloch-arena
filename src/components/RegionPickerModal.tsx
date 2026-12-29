import { useRef } from 'react';
import { Brain, FolderOpen, LogOut, Users } from 'lucide-react';
import { useAuthStore } from '../store/useAuthStore';
import { useExamStore } from '../store/useExamStore';
import { assetUrl } from '../utils/assetUrl';

function SpineIcon({ className }: { className?: string }) {
  // Sagittal view of the lumbar spine (anterior on left, posterior spinous processes on right)
  return (
    <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={className}>
      {/* L1 vertebral body + spinous process */}
      <path d="M16 4 L25 4.6 C26.2 4.7 26.8 5.4 26.7 6.5 L26.3 9.2 C26.2 10.1 25.4 10.6 24.4 10.5 L15.6 10 C14.6 9.9 14.1 9.2 14.2 8.2 L14.6 5.4 C14.7 4.5 15.2 4 16 4 Z" />
      <path d="M26.5 7 L34 8.5 L33.5 10.6 L26.2 9.4" opacity="0.82" />
      {/* L2 vertebral body + spinous process */}
      <path d="M14.2 12.2 L23.5 12.6 C24.6 12.7 25.2 13.4 25.1 14.4 L24.8 17.2 C24.7 18.2 24 18.8 22.9 18.7 L13.8 18.3 C12.7 18.2 12.2 17.5 12.3 16.5 L12.7 13.6 C12.8 12.7 13.4 12.2 14.2 12.2 Z" />
      <path d="M25 15 L32.8 16.2 L32.5 18.4 L24.7 17.3" opacity="0.82" />
      {/* L3 vertebral body + spinous process */}
      <path d="M13.3 20.6 L22.8 20.8 C23.9 20.8 24.5 21.5 24.5 22.5 L24.4 25.4 C24.3 26.4 23.6 27 22.6 27 L13.1 26.8 C12.1 26.7 11.5 26 11.6 25 L11.8 22.1 C11.9 21.2 12.4 20.6 13.3 20.6 Z" />
      <path d="M24.4 23.1 L32.6 24 L32.4 26.2 L24.3 25.5" opacity="0.82" />
      {/* L4 vertebral body + spinous process */}
      <path d="M14 29 L23.6 28.6 C24.7 28.6 25.4 29.2 25.5 30.2 L25.8 33.1 C25.9 34.1 25.3 34.8 24.2 34.8 L14.6 35.1 C13.5 35.1 12.9 34.5 12.8 33.5 L12.6 30.6 C12.5 29.6 13.1 29 14 29 Z" />
      <path d="M25.6 30.9 L33.8 31.3 L33.8 33.4 L25.8 33.3" opacity="0.82" />
      {/* L5 vertebral body + spinous process */}
      <path d="M16.2 37.2 L25.8 36.2 C26.9 36.1 27.6 36.6 27.8 37.6 L28.4 40.3 C28.6 41.3 28.1 42 27.1 42.1 L17.6 43.1 C16.6 43.2 15.8 42.7 15.6 41.7 L15 39 C14.8 38 15.3 37.3 16.2 37.2 Z" />
      <path d="M28 38.4 L35.2 38.4 L35.3 40.2 L28.4 40.6" opacity="0.82" />
      {/* Curved sacrum base */}
      <path d="M19.8 44.6 C23.8 44.4 27.8 43.6 30.4 42.8 C31.2 44.2 32.5 45.2 34.2 45.6" opacity="0.72" />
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
