import { useRef, useState } from 'react';
import { AlertTriangle, BookOpen, Box, Crosshair, Download, FolderOpen, LogOut, RotateCcw, Save, Users } from 'lucide-react';
import type { AuthUser } from '../services/authService';
import { useAuthStore } from '../store/useAuthStore';
import { useExamStore } from '../store/useExamStore';
import { usePlanningStore } from '../store/usePlanningStore';
import { assetUrl } from '../utils/assetUrl';

const formatUserSignatureName = (user: AuthUser): string => {
  const first = user.firstName?.trim() ?? '';
  const last = user.lastName?.trim() ?? '';
  if (first || last) return `${first} ${last}`.trim();
  const raw = user.username.trim();
  if (!raw) return '';
  return raw
    .split(/[._\-\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
};

export function TopHeaderBar() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  const authUser = useAuthStore((s) => s.user);
  const signOut = useAuthStore((s) => s.signOut);
  const setShowAdminUsersModal = useAuthStore((s) => s.setShowAdminUsersModal);
  const setShowTeacherProtocolsModal = useAuthStore((s) => s.setShowTeacherProtocolsModal);
  const setShowStudentImportModal = useAuthStore((s) => s.setShowStudentImportModal);

  const examStarted = useExamStore((s) => s.examStarted);
  const statusToast = useExamStore((s) => s.statusToast);
  const saveExamToFile = useExamStore((s) => s.saveExamToFile);
  const openExamFromFile = useExamStore((s) => s.openExamFromFile);
  const resetExam = useExamStore((s) => s.resetExam);

  const showCrossRef = usePlanningStore((s) => s.showCrossRef);
  const showBoxView = usePlanningStore((s) => s.showBoxView);
  const setShowCrossRef = usePlanningStore((s) => s.setShowCrossRef);
  const setShowBoxView = usePlanningStore((s) => s.setShowBoxView);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void openExamFromFile(file);
    }
    e.target.value = '';
  };

  return (
    <>
      <header className="h-[52px] shrink-0 bg-[#0d121d] border-b border-[#1f2937] px-3 flex items-center justify-between gap-3 z-20">
        {/* Left: Custom Icon + Custom Wordmark Graphic ONLY */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2.5 shrink-0">
            <img
              src={assetUrl('kspace-studio-icon.png')}
              alt="K-Space Studio icon"
              className="w-9 h-9 rounded-lg object-contain shrink-0 drop-shadow"
            />
            <img
              src={assetUrl('kspace-studio-wordmark.png')}
              alt="K-Space Studio"
              className="h-9 w-auto object-contain shrink-0 drop-shadow"
            />
          </div>

          <div className="h-7 w-px bg-[#1f2937] shrink-0" />

          {/* Save / Open .kspace Exam Buttons */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={saveExamToFile}
              disabled={!examStarted}
              title="Save all simulated sequences and geometries to a .kspace file"
              className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium bg-[#111827] hover:bg-[#1a2538] border border-[#263449] rounded-md text-emerald-300 transition-colors whitespace-nowrap disabled:opacity-40"
            >
              <Save className="w-3.5 h-3.5 shrink-0" />
              <span>Save Exam</span>
            </button>
            <button
              onClick={() => fileInputRef.current?.click()}
              title="Reopen a saved .kspace exam file"
              className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium bg-[#111827] hover:bg-[#1a2538] border border-[#263449] rounded-md text-sky-300 transition-colors whitespace-nowrap"
            >
              <FolderOpen className="w-3.5 h-3.5 shrink-0" />
              <span>Open Exam</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".kspace,.json,.gz"
              onChange={handleFileChange}
              className="hidden"
            />
          </div>
        </div>

        {/* Right: Status toast, Cross-Ref, Box View, Reset Exam, Admin & Sign Out */}
        <div className="flex items-center gap-2 shrink-0">
          {statusToast && (
            <span className="hidden lg:inline-block px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-[10px] font-mono text-emerald-300 max-w-[210px] truncate">
              {statusToast}
            </span>
          )}

          <button
            onClick={() => setShowCrossRef(!showCrossRef)}
            title="Toggle Cross-Reference Lines"
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium border transition-colors whitespace-nowrap ${
              showCrossRef
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-[#111827] border-[#1f2937] text-slate-400 hover:text-slate-200'
            }`}
          >
            <Crosshair className="w-3.5 h-3.5 shrink-0" />
            <span>Cross-Ref</span>
          </button>

          <button
            onClick={() => setShowBoxView(!showBoxView)}
            title="Toggle Box View (outline + center lines only)"
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium border transition-colors whitespace-nowrap ${
              showBoxView
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                : 'bg-[#111827] border-[#1f2937] text-slate-400 hover:text-slate-200'
            }`}
          >
            <Box className="w-3.5 h-3.5 shrink-0" />
            <span>Box View</span>
          </button>

          <div className="h-5 w-px bg-[#1f2937] mx-0.5" />

          <button
            onClick={() => setShowResetConfirm(true)}
            title="Reset the exam and choose a new anatomical region"
            className="flex items-center gap-1.5 px-3 py-1 rounded-md text-[11px] font-semibold bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/45 text-rose-200 transition-colors whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>Reset Exam</span>
          </button>

          {(authUser?.role === 'teacher' || authUser?.role === 'admin') && (
            <button
              onClick={() => setShowTeacherProtocolsModal(true)}
              title="Create, modify, and delete saved protocols"
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/45 text-violet-200 transition-colors whitespace-nowrap"
            >
              <BookOpen className="w-3.5 h-3.5 shrink-0" />
              <span>Protocols</span>
            </button>
          )}

          {(authUser?.role === 'student' || authUser?.role === 'user') && (
            <button
              onClick={() => setShowStudentImportModal(true)}
              title="Import a saved protocol from a teacher"
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/45 text-sky-200 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>Import Protocol</span>
            </button>
          )}

          {authUser?.role === 'admin' && (
            <button
              onClick={() => setShowAdminUsersModal(true)}
              title="Manage user accounts and temporary passwords"
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-cyan-500/12 hover:bg-cyan-500/22 border border-cyan-500/40 text-cyan-200 transition-colors whitespace-nowrap"
            >
              <Users className="w-3.5 h-3.5 shrink-0" />
              <span>Manage Users</span>
            </button>
          )}

          {authUser && (
            <div className="flex items-center gap-2 pl-2 border-l border-[#1f2937]">
              <span
                data-testid="user-signature-name"
                title={`Signed in as ${formatUserSignatureName(authUser)}`}
                className="font-signature hidden md:inline-block text-[22px] leading-none text-cyan-200/95 tracking-wide pr-1 max-w-[190px] truncate select-none drop-shadow-[0_1px_2px_rgba(0,0,0,0.6)]"
              >
                {formatUserSignatureName(authUser)}
              </span>
              <span className="hidden lg:inline-block px-2 py-0.5 rounded bg-[#111827] border border-[#243247] text-[10.5px] font-mono text-slate-300 max-w-[110px] truncate">
                {authUser.username}
              </span>
              <button
                onClick={signOut}
                title="Sign out"
                className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-[#111827] hover:bg-[#1e293b] border border-[#263449] text-slate-300 hover:text-white transition-colors whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden xl:inline">Sign Out</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Reset Exam Confirmation Popup */}
      {showResetConfirm && (
        <div className="fixed inset-0 z-[70] bg-[#06090f]/80 backdrop-blur-sm flex items-center justify-center p-6">
          <div className="w-full max-w-[430px] bg-[#0e1420] border border-rose-500/45 rounded-2xl shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-rose-500/15 border border-rose-500/40 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-rose-400" />
              </div>
              <div>
                <h2 className="text-base font-bold text-white">Exit Current Exam?</h2>
                <p className="text-xs text-slate-300 leading-relaxed mt-1.5">
                  Are you sure you want to exit the current exam? Any unsaved sequences in this session will be lost.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[#1f2937]">
              <button
                onClick={() => setShowResetConfirm(false)}
                className="px-4 py-2 rounded-lg bg-[#111827] hover:bg-[#1e293b] border border-[#2b3b52] text-slate-200 text-xs font-semibold transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  setShowResetConfirm(false);
                  resetExam();
                }}
                className="px-4 py-2 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 text-xs font-bold transition-colors"
              >
                Exit Current Exam
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
