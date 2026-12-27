import { useEffect } from 'react';
import { Loader2, AlertCircle } from 'lucide-react';
import { TopHeaderBar } from './components/TopHeaderBar';
import { ProtocolSidebar } from './components/ProtocolSidebar';
import { PlanningViewport } from './components/PlanningViewport';
import { SequencePreviewStrip } from './components/SequencePreviewStrip';
import { ParameterConsole } from './components/ParameterConsole';
import { RegionPickerModal } from './components/RegionPickerModal';
import { WelcomeAuthScreen } from './components/WelcomeAuthScreen';
import { AdminUsersModal } from './components/AdminUsersModal';
import { useAuthStore } from './store/useAuthStore';
import { useExamStore } from './store/useExamStore';
import { assetUrl } from './utils/assetUrl';

export function App() {
  const isRestoring = useAuthStore((s) => s.isRestoring);
  const authUser = useAuthStore((s) => s.user);
  const showAdminUsersModal = useAuthStore((s) => s.showAdminUsersModal);
  const restoreSession = useAuthStore((s) => s.restoreSession);

  const showRegionPicker = useExamStore((s) => s.showRegionPicker);
  const activeVolumeId = useExamStore((s) => s.activeVolumeId);
  const activeAnatomy = useExamStore((s) => s.activeAnatomy);
  const isLoadingAnatomy = useExamStore((s) => s.isLoadingAnatomy);
  const loadError = useExamStore((s) => s.loadError);
  const loadAnatomy = useExamStore((s) => s.loadAnatomy);

  useEffect(() => {
    void restoreSession();
  }, [restoreSession]);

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
    </div>
  );
}

export default App;
