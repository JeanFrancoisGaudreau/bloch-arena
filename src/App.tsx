import { useEffect, useRef } from 'react';
import { AlertCircle, AlertTriangle, Loader2 } from 'lucide-react';
import { TopHeaderBar } from './components/TopHeaderBar';
import { ProtocolSidebar } from './components/ProtocolSidebar';
import { PlanningViewport } from './components/PlanningViewport';
import { SequencePreviewStrip } from './components/SequencePreviewStrip';
import { ParameterConsole } from './components/ParameterConsole';
import { RegionPickerModal } from './components/RegionPickerModal';
import { WelcomeAuthScreen } from './components/WelcomeAuthScreen';
import { AdminUsersModal } from './components/AdminUsersModal';
import {
  StudentImportProtocolModal,
  TeacherProtocolsModal,
} from './components/ProtocolMenusModal';
import { useAuthStore } from './store/useAuthStore';
import { useExamStore } from './store/useExamStore';
import { assetUrl } from './utils/assetUrl';

const INACTIVITY_TIMEOUT_MS = 60 * 60 * 1000; // 60 minutes

export function App() {
  const isRestoring = useAuthStore((s) => s.isRestoring);
  const authUser = useAuthStore((s) => s.user);
  const showAdminUsersModal = useAuthStore((s) => s.showAdminUsersModal);
  const showTeacherProtocolsModal = useAuthStore((s) => s.showTeacherProtocolsModal);
  const showStudentImportModal = useAuthStore((s) => s.showStudentImportModal);
  const restoreSession = useAuthStore((s) => s.restoreSession);
  const signOut = useAuthStore((s) => s.signOut);

  const lastActivityRef = useRef<number>(Date.now());

  const showRegionPicker = useExamStore((s) => s.showRegionPicker);
  const activeVolumeId = useExamStore((s) => s.activeVolumeId);
  const activeAnatomy = useExamStore((s) => s.activeAnatomy);
  const isLoadingAnatomy = useExamStore((s) => s.isLoadingAnatomy);
  const loadError = useExamStore((s) => s.loadError);
  const loadAnatomy = useExamStore((s) => s.loadAnatomy);
  const pendingUnmodifiedSeqId = useExamStore((s) => s.pendingUnmodifiedSeqId);
  const sequences = useExamStore((s) => s.sequences);
  const confirmUnmodifiedAcquire = useExamStore((s) => s.confirmUnmodifiedAcquire);
  const cancelUnmodifiedAcquire = useExamStore((s) => s.cancelUnmodifiedAcquire);

  const pendingSeq = pendingUnmodifiedSeqId
    ? sequences.find((s) => s.id === pendingUnmodifiedSeqId) ?? null
    : null;

  useEffect(() => {
    void restoreSession();
  }, [restoreSession]);

  // 60-minute inactivity auto-logout timer
  useEffect(() => {
    if (!authUser) return;

    lastActivityRef.current = Date.now();
    let timerId: number | null = null;

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleCheck = () => {
      clearTimer();
      const remaining = INACTIVITY_TIMEOUT_MS - (Date.now() - lastActivityRef.current);
      if (remaining <= 0) {
        signOut();
        return;
      }
      timerId = window.setTimeout(() => {
        if (Date.now() - lastActivityRef.current >= INACTIVITY_TIMEOUT_MS) {
          signOut();
        } else {
          scheduleCheck();
        }
      }, remaining);
    };

    const handleActivity = () => {
      const now = Date.now();
      if (now - lastActivityRef.current >= 1000) {
        lastActivityRef.current = now;
        scheduleCheck();
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastActivityRef.current >= INACTIVITY_TIMEOUT_MS) {
          signOut();
        } else {
          scheduleCheck();
        }
      }
    };

    const events: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'click',
      'keydown',
      'wheel',
      'touchstart',
    ];
    for (const evt of events) {
      window.addEventListener(evt, handleActivity, { passive: true });
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);
    scheduleCheck();

    return () => {
      clearTimer();
      for (const evt of events) {
        window.removeEventListener(evt, handleActivity);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [authUser, signOut]);

  if (isRestoring) {
    return (
      <div
        className="h-screen w-screen overflow-hidden flex flex-col items-center justify-center gap-5"
        style={{
          backgroundColor: '#0b0f17',
          backgroundImage: 'radial-gradient(circle at 50% 38%, #13203a 0%, #0b0f17 68%)',
        }}
      >
        <div className="flex flex-col items-center gap-3">
          <div className="flex items-center gap-3.5">
            <img
              src={assetUrl('kspace-studio-icon.png')}
              alt="K-Space Studio icon"
              className="w-16 h-16 rounded-2xl object-contain drop-shadow-xl"
            />
            <img
              src={assetUrl('kspace-studio-wordmark.png')}
              alt="K-Space Studio"
              className="h-14 w-auto object-contain drop-shadow-lg"
            />
          </div>
          <span className="px-4 py-1 rounded-full bg-cyan-500/15 border border-cyan-400/45 text-cyan-300 text-[11px] font-mono font-bold uppercase tracking-[0.34em]">
            BETA
          </span>
        </div>
        <Loader2 className="w-5 h-5 text-cyan-400 animate-spin" />
      </div>
    );
  }

  if (!authUser) {
    return <WelcomeAuthScreen />;
  }

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-[#0b0f17] text-slate-100">
      <TopHeaderBar />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <ProtocolSidebar />

        <main className="relative flex-1 min-w-0 min-h-0 p-1.5 bg-[#070a10] flex flex-col gap-1.5">
          {/* Exactly 3 main sequence boxes */}
          <div className="flex-1 min-h-0 grid grid-cols-3 gap-1.5">
            <PlanningViewport viewportId={0} />
            <PlanningViewport viewportId={1} />
            <PlanningViewport viewportId={2} />
          </div>

          {/* Series of little black preview boxes directly underneath (excludes localizers) */}
          <SequencePreviewStrip />

          {isLoadingAnatomy && (
            <div className="absolute inset-0 bg-[#070a10]/85 backdrop-blur-sm flex flex-col items-center justify-center gap-3 z-30">
              <Loader2 className="w-8 h-8 text-amber-400 animate-spin" />
              <div className="text-sm font-semibold text-white tracking-wide">
                Loading {activeVolumeId.toUpperCase()} 3D Volume Data...
              </div>
              <div className="text-[11px] font-mono text-slate-400">
                Preparing tissue relaxation model (T1 / T2 / PD / IR) in Web Worker
              </div>
            </div>
          )}

          {loadError && !isLoadingAnatomy && (
            <div className="absolute inset-0 bg-[#070a10]/90 flex flex-col items-center justify-center gap-2 z-30 p-6">
              <AlertCircle className="w-8 h-8 text-rose-400" />
              <div className="text-sm font-semibold text-rose-300">Error</div>
              <div className="text-xs font-mono text-slate-300 max-w-lg text-center">{loadError}</div>
              <button
                onClick={() => void loadAnatomy(activeAnatomy)}
                className="mt-2 px-4 py-1.5 rounded bg-amber-500 text-slate-950 text-xs font-bold"
              >
                Retry
              </button>
            </div>
          )}
        </main>
      </div>

      <ParameterConsole />

      {showRegionPicker && <RegionPickerModal />}
      {showAdminUsersModal && authUser.role === 'admin' && <AdminUsersModal />}
      {showTeacherProtocolsModal &&
        (authUser.role === 'teacher' || authUser.role === 'admin') && <TeacherProtocolsModal />}
      {showStudentImportModal && <StudentImportProtocolModal />}

      {/* Unmodified Sequence Acquisition Warning Popup */}
      {pendingSeq && (
        <div className="fixed inset-0 z-[70] bg-[#06090f]/80 backdrop-blur-sm flex items-center justify-center p-6">
          <div className="w-full max-w-[440px] bg-[#0e1420] border border-amber-500/45 rounded-2xl shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-amber-500/15 border border-amber-500/40 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-amber-400" />
              </div>
              <div>
                <h2 className="text-base font-bold text-white">No Modification Made</h2>
                <p className="text-xs text-slate-300 leading-relaxed mt-1.5">
                  No modification has been made to <span className="font-semibold text-amber-300">{pendingSeq.name}</span>. Are you sure you want to proceed and acquire this sequence with its default parameters and planning box?
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[#1f2937]">
              <button
                onClick={cancelUnmodifiedAcquire}
                className="px-4 py-2 rounded-lg bg-[#111827] hover:bg-[#1e293b] border border-[#2b3b52] text-slate-200 text-xs font-semibold transition-colors"
              >
                Return to Edit
              </button>
              <button
                onClick={() => void confirmUnmodifiedAcquire()}
                className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold transition-colors"
              >
                Go Ahead with Sequence
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
