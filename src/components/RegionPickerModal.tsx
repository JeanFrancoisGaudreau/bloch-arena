import { useRef } from 'react';
import { FolderOpen, LogOut, Users } from 'lucide-react';
import { useAuthStore } from '../store/useAuthStore';
import { useExamStore } from '../store/useExamStore';
import { assetUrl } from '../utils/assetUrl';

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
      <div className="w-full max-w-[780px] bg-[#0e1420] border border-[#243247] rounded-2xl shadow-2xl p-8 flex flex-col items-center gap-6">
        {/* Custom Brand Icon + Wordmark Graphic (no text lettering) */}
        <div className="flex flex-col items-center gap-3">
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
          <p className="text-xs font-mono uppercase tracking-[0.2em] text-cyan-300/80">
            Select an anatomical region to start simulation
          </p>
        </div>

        {/* 4 Region Cards */}
        <div className="w-full grid grid-cols-2 gap-3.5">
          {/* Brain */}
          <button
            disabled={isLoading}
            onClick={() => void loadAnatomy('brain')}
            className="group text-left bg-[#090d14] hover:bg-[#131d2e] border border-[#1f2937] hover:border-amber-500/70 rounded-xl p-5 transition-all disabled:opacity-50"
          >
            <div className="flex items-center justify-between">
              <span className="text-base font-bold text-white group-hover:text-amber-300 transition-colors">
                Brain
              </span>
              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                1.0 mm iso
              </span>
            </div>
            <p className="text-[11px] font-mono text-slate-400 mt-2">
              Full head 3D T1/T2/PD/FLAIR · AC-PC &amp; oblique neuro planning
            </p>
          </button>

          {/* Spine with 3 direct scout buttons */}
          <div className="bg-[#090d14] border border-[#1f2937] rounded-xl p-5 flex flex-col justify-between gap-2.5">
            <div className="flex items-center justify-between">
              <span className="text-base font-bold text-white">Spine</span>
              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                3 Regions
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                disabled={isLoading}
                onClick={() => void loadAnatomy('spine', 'cervical')}
                className="py-2 px-1.5 rounded-lg bg-[#111827] hover:bg-cyan-500 hover:text-slate-950 border border-cyan-500/40 text-cyan-200 text-[10.5px] font-semibold transition-colors whitespace-nowrap disabled:opacity-50"
              >
                Cervical Scout
              </button>
              <button
                disabled={isLoading}
                onClick={() => void loadAnatomy('spine', 'thoracic')}
                className="py-2 px-1.5 rounded-lg bg-[#111827] hover:bg-cyan-500 hover:text-slate-950 border border-cyan-500/40 text-cyan-200 text-[10.5px] font-semibold transition-colors whitespace-nowrap disabled:opacity-50"
              >
                Thoracic Scout
              </button>
              <button
                disabled={isLoading}
                onClick={() => void loadAnatomy('spine', 'lumbar')}
                className="py-2 px-1.5 rounded-lg bg-[#111827] hover:bg-cyan-500 hover:text-slate-950 border border-cyan-500/40 text-cyan-200 text-[10.5px] font-semibold transition-colors whitespace-nowrap disabled:opacity-50"
              >
                Lumbar Scout
              </button>
            </div>
          </div>

          {/* Knee */}
          <button
            disabled={isLoading}
            onClick={() => void loadAnatomy('knee')}
            className="group text-left bg-[#090d14] hover:bg-[#131d2e] border border-[#1f2937] hover:border-amber-500/70 rounded-xl p-5 transition-all disabled:opacity-50"
          >
            <div className="flex items-center justify-between">
              <span className="text-base font-bold text-white group-hover:text-amber-300 transition-colors">
                Knee
              </span>
              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                0.95 mm iso
              </span>
            </div>
            <p className="text-[11px] font-mono text-slate-400 mt-2">
              In-vivo femur to tibia · Complete 360° axial &amp; ACL/meniscus planning
            </p>
          </button>

          {/* Abdomen */}
          <button
            disabled={isLoading}
            onClick={() => void loadAnatomy('abdomen')}
            className="group text-left bg-[#090d14] hover:bg-[#131d2e] border border-[#1f2937] hover:border-amber-500/70 rounded-xl p-5 transition-all disabled:opacity-50"
          >
            <div className="flex items-center justify-between">
              <span className="text-base font-bold text-white group-hover:text-amber-300 transition-colors">
                Abdomen
              </span>
              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                Full Torso
              </span>
            </div>
            <p className="text-[11px] font-mono text-slate-400 mt-2">
              Mid-lungs through full pelvis · Liver, kidneys, bowel &amp; pelvic floor
            </p>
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
