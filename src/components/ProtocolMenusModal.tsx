import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Download,
  FolderPlus,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type { AnatomyId, SequenceParams, SpineScoutType } from '../types/mri';
import {
  type ProtocolSequencePayload,
  type SavedProtocol,
  type TeacherSummary,
  deleteProtocolRequest,
  listMyProtocolsRequest,
  listTeacherProtocolsRequest,
  listTeachersRequest,
  saveProtocolRequest,
} from '../services/authService';
import { useAuthStore } from '../store/useAuthStore';
import { useExamStore } from '../store/useExamStore';

const cloneParams = (p: SequenceParams): SequenceParams => ({
  ...p,
  geometry: {
    ...p.geometry,
    center: [...p.geometry.center] as [number, number, number],
    e1: [...p.geometry.e1] as [number, number, number],
    e2: [...p.geometry.e2] as [number, number, number],
    normal: [...p.geometry.normal] as [number, number, number],
  },
});

const ANATOMY_LABELS: Record<AnatomyId, string> = {
  brain: 'Brain',
  spine: 'Spine',
  shoulder: 'Shoulder',
  knee: 'Knee',
  abdomen: 'Abdomen',
};

const formatTeacherDisplay = (t: TeacherSummary): string => {
  const full = [t.firstName, t.lastName].filter(Boolean).join(' ').trim();
  return full ? `${full} (${t.username})` : t.username;
};

/**
 * Teacher Protocol Builder Modal:
 * Create, modify, and delete saved protocols. Imports configured sequences from the active session
 * automatically reset to "Not Completed" (planned) mode — never saving any created images.
 */
export function TeacherProtocolsModal() {
  const sessionToken = useAuthStore((s) => s.sessionToken);
  const setShowTeacherProtocolsModal = useAuthStore((s) => s.setShowTeacherProtocolsModal);

  const activeAnatomy = useExamStore((s) => s.activeAnatomy);
  const spineScout = useExamStore((s) => s.spineScout);
  const sessionSequences = useExamStore((s) => s.sequences);
  const importProtocolIntoSession = useExamStore((s) => s.importProtocolIntoSession);

  const [protocols, setProtocols] = useState<SavedProtocol[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Builder draft state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftAnatomy, setDraftAnatomy] = useState<AnatomyId>(activeAnatomy);
  const [draftSpineScout, setDraftSpineScout] = useState<SpineScoutType>(spineScout);
  const [draftSequences, setDraftSequences] = useState<ProtocolSequencePayload[]>([]);

  const loadProtocols = useCallback(async () => {
    if (!sessionToken) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await listMyProtocolsRequest(sessionToken);
      setProtocols(res.protocols);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load protocols.');
    } finally {
      setIsLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => {
    void loadProtocols();
  }, [loadProtocols]);

  const userSessionSequences = sessionSequences.filter((s) => !s.isScout);

  const handleImportFromSession = () => {
    setError(null);
    if (userSessionSequences.length === 0) {
      setError('No configured user sequences in your current session to import (scouts are excluded).');
      return;
    }
    // Reset every imported sequence to pure parameters only (Not Completed / no images!)
    const imported: ProtocolSequencePayload[] = userSessionSequences.map((s) => ({
      name: s.name,
      params: cloneParams(s.params),
    }));
    setDraftAnatomy(activeAnatomy);
    if (activeAnatomy === 'spine') setDraftSpineScout(spineScout);
    setDraftSequences(imported);
    setNotice(
      `Imported ${imported.length} sequence(s) from current session. All sequences are reset to "Not Completed" with no saved images.`
    );
  };

  const handleStartNew = () => {
    setEditingId(null);
    setDraftName('');
    setDraftAnatomy(activeAnatomy);
    setDraftSpineScout(spineScout);
    setDraftSequences([]);
    setError(null);
    setNotice(null);
  };

  const handleEditExisting = (p: SavedProtocol) => {
    setEditingId(p.id);
    setDraftName(p.name);
    setDraftAnatomy(p.anatomy);
    if (p.spine_scout) setDraftSpineScout(p.spine_scout);
    setDraftSequences(
      (p.sequences ?? []).map((s) => ({
        name: s.name,
        params: cloneParams(s.params),
      }))
    );
    setError(null);
    setNotice(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionToken) return;
    setError(null);
    setNotice(null);

    const trimmed = draftName.trim();
    if (!trimmed) {
      setError('Please enter a protocol name.');
      return;
    }
    if (draftSequences.length === 0) {
      setError('Add/import at least one sequence from your current session before saving.');
      return;
    }

    setIsSaving(true);
    try {
      await saveProtocolRequest(sessionToken, {
        protocolId: editingId ?? undefined,
        name: trimmed,
        anatomy: draftAnatomy,
        spineScout: draftAnatomy === 'spine' ? draftSpineScout : null,
        sequences: draftSequences,
      });
      setNotice(
        editingId
          ? `Updated protocol "${trimmed}" (${draftSequences.length} sequences, no images saved).`
          : `Created protocol "${trimmed}" (${draftSequences.length} sequences, no images saved).`
      );
      setEditingId(null);
      setDraftName('');
      setDraftSequences([]);
      await loadProtocols();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save protocol.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (p: SavedProtocol) => {
    if (!sessionToken) return;
    setDeletingId(p.id);
    setError(null);
    setNotice(null);
    try {
      await deleteProtocolRequest(sessionToken, p.id);
      if (editingId === p.id) handleStartNew();
      setNotice(`Deleted protocol "${p.name}".`);
      await loadProtocols();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete protocol.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleLoadIntoSession = async (p: SavedProtocol) => {
    await importProtocolIntoSession(p.anatomy, p.spine_scout, p.sequences ?? [], p.name);
    setShowTeacherProtocolsModal(false);
  };

  return (
    <div className="fixed inset-0 z-[60] bg-[#06090f]/85 backdrop-blur-sm flex items-center justify-center p-6 select-text">
      <div className="w-full max-w-[860px] max-h-[88vh] flex flex-col bg-[#0e1420] border border-[#243247] rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-6 py-4 bg-[#0d121d] border-b border-[#1f2937] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-violet-500/15 border border-violet-500/40 flex items-center justify-center text-violet-300">
              <BookOpen className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white tracking-wide">Protocols Builder</h2>
              <p className="text-[11px] font-mono text-slate-400">
                Create, modify &amp; delete protocols — sequences are saved as &quot;Not Completed&quot; without images
              </p>
            </div>
          </div>
          <button
            onClick={() => setShowTeacherProtocolsModal(false)}
            className="p-1.5 rounded-lg bg-[#111827] hover:bg-[#1e293b] border border-[#263449] text-slate-300 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 lg:grid-cols-[1.15fr_1fr] gap-5">
          {/* Left: Create / Edit Protocol Form */}
          <form
            onSubmit={(e) => void handleSave(e)}
            className="bg-[#090d14] border border-[#1f2937] rounded-xl p-4 flex flex-col gap-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-violet-300 uppercase tracking-wider font-mono">
                <FolderPlus className="w-3.5 h-3.5" />
                <span>{editingId ? 'Modify Protocol' : 'Create New Protocol'}</span>
              </div>
              {editingId && (
                <button
                  type="button"
                  onClick={handleStartNew}
                  className="text-[10.5px] font-mono text-slate-400 hover:text-white"
                >
                  + New instead
                </button>
              )}
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[10.5px] font-mono uppercase text-slate-400">Protocol Name *</label>
              <input
                type="text"
                required
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder="e.g. Brain Routine Lab 1"
                className="px-3 py-2 rounded-lg bg-[#0e1420] border border-[#243247] focus:border-violet-400 focus:outline-none text-xs text-white placeholder:text-slate-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="flex flex-col gap-1">
                <label className="text-[10.5px] font-mono uppercase text-slate-400">Anatomy</label>
                <select
                  value={draftAnatomy}
                  onChange={(e) => setDraftAnatomy(e.target.value as AnatomyId)}
                  className="px-3 py-2 rounded-lg bg-[#0e1420] border border-[#243247] focus:border-violet-400 focus:outline-none text-xs text-white"
                >
                  {(Object.keys(ANATOMY_LABELS) as AnatomyId[]).map((id) => (
                    <option key={id} value={id}>
                      {ANATOMY_LABELS[id]}
                    </option>
                  ))}
                </select>
              </div>
              {draftAnatomy === 'spine' && (
                <div className="flex flex-col gap-1">
                  <label className="text-[10.5px] font-mono uppercase text-slate-400">Spine Region</label>
                  <select
                    value={draftSpineScout}
                    onChange={(e) => setDraftSpineScout(e.target.value as SpineScoutType)}
                    className="px-3 py-2 rounded-lg bg-[#0e1420] border border-[#243247] focus:border-violet-400 focus:outline-none text-xs text-white"
                  >
                    <option value="cervical">Cervical</option>
                    <option value="thoracic">Thoracic</option>
                    <option value="lumbar">Lumbar</option>
                  </select>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleImportFromSession}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/45 text-violet-200 text-xs font-semibold transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                Import Configured Sequences from Session ({userSessionSequences.length})
              </span>
            </button>

            <div className="flex-1 min-h-[120px] max-h-[210px] overflow-y-auto bg-[#0b1019] border border-[#1f2937] rounded-lg p-2 space-y-1.5">
              {draftSequences.length === 0 ? (
                <div className="h-full flex items-center justify-center text-[11px] font-mono text-slate-500 p-4 text-center">
                  No sequences yet. Configure sequences in the simulator and click Import above.
                </div>
              ) : (
                draftSequences.map((seq, idx) => (
                  <div
                    key={`${idx}-${seq.name}`}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#101827] border border-[#223047]"
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span className="text-[10px] font-mono text-slate-500 shrink-0">{idx + 1}.</span>
                      <input
                        type="text"
                        value={seq.name}
                        onChange={(e) => {
                          const next = [...draftSequences];
                          next[idx] = { ...next[idx], name: e.target.value };
                          setDraftSequences(next);
                        }}
                        className="flex-1 min-w-0 bg-transparent text-xs font-semibold text-white outline-none focus:text-violet-200"
                      />
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[9px] font-mono text-amber-300 shrink-0">
                      Not Completed
                    </span>
                    <button
                      type="button"
                      onClick={() => setDraftSequences(draftSequences.filter((_, i) => i !== idx))}
                      className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-500/15"
                      title="Remove sequence"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))
              )}
            </div>

            {notice && (
              <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-emerald-500/12 border border-emerald-500/40 text-emerald-200 text-[11px]">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-400" />
                <span>{notice}</span>
              </div>
            )}
            {error && (
              <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/40 text-rose-200 text-[11px]">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isSaving}
              className="w-full flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-violet-500 hover:bg-violet-400 text-slate-950 font-bold text-xs transition-colors disabled:opacity-60"
            >
              {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>{editingId ? 'Save Protocol Changes' : 'Save New Protocol'}</span>
            </button>
          </form>

          {/* Right: Saved Protocols List */}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-200 uppercase tracking-wider font-mono">
                Saved Protocols ({protocols.length})
              </span>
              <button
                type="button"
                onClick={() => void loadProtocols()}
                className="flex items-center gap-1 px-2 py-1 rounded bg-[#111827] hover:bg-[#1a2538] border border-[#263449] text-[10px] font-mono text-slate-300"
              >
                <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            <div className="flex-1 bg-[#090d14] border border-[#1f2937] rounded-xl overflow-y-auto divide-y divide-[#1f2937] min-h-[260px]">
              {isLoading && protocols.length === 0 ? (
                <div className="p-6 flex items-center justify-center gap-2 text-xs text-slate-400">
                  <Loader2 className="w-4 h-4 animate-spin text-violet-400" />
                  <span>Loading protocols...</span>
                </div>
              ) : protocols.length === 0 ? (
                <div className="p-6 text-center text-xs font-mono text-slate-500">
                  No protocols saved yet. Create your first protocol on the left!
                </div>
              ) : (
                protocols.map((p) => (
                  <div key={p.id} className="p-3.5 flex flex-col gap-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-white truncate">{p.name}</div>
                        <div className="text-[10.5px] font-mono text-slate-400 mt-0.5">
                          {ANATOMY_LABELS[p.anatomy]}
                          {p.spine_scout ? ` (${p.spine_scout})` : ''} · {(p.sequences ?? []).length} seq
                        </div>
                      </div>
                      <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/35 text-[9px] font-mono text-violet-300 shrink-0">
                        No Images
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleLoadIntoSession(p)}
                        className="flex-1 flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-[10.5px] font-semibold"
                      >
                        <Plus className="w-3 h-3" />
                        Load
                      </button>
                      <button
                        type="button"
                        onClick={() => handleEditExisting(p)}
                        className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#111827] hover:bg-[#1e293b] border border-[#263449] text-slate-200 text-[10.5px]"
                      >
                        <Pencil className="w-3 h-3" />
                        Modify
                      </button>
                      <button
                        type="button"
                        disabled={deletingId === p.id}
                        onClick={() => void handleDelete(p)}
                        className="p-1 rounded bg-[#111827] hover:bg-rose-500/20 border border-[#263449] hover:border-rose-500/45 text-rose-300 disabled:opacity-50"
                        title="Delete protocol"
                      >
                        {deletingId === p.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Trash2 className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Student Protocol Import Modal:
 * Select a Teacher from the list and import that teacher's entire saved protocol into the session.
 */
export function StudentImportProtocolModal() {
  const sessionToken = useAuthStore((s) => s.sessionToken);
  const setShowStudentImportModal = useAuthStore((s) => s.setShowStudentImportModal);
  const importProtocolIntoSession = useExamStore((s) => s.importProtocolIntoSession);

  const [teachers, setTeachers] = useState<TeacherSummary[]>([]);
  const [selectedTeacherId, setSelectedTeacherId] = useState<string>('');
  const [protocols, setProtocols] = useState<SavedProtocol[]>([]);
  const [isLoadingTeachers, setIsLoadingTeachers] = useState(true);
  const [isLoadingProtocols, setIsLoadingProtocols] = useState(false);
  const [isImportingId, setIsImportingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!sessionToken) return;
    let active = true;
    (async () => {
      setIsLoadingTeachers(true);
      setError(null);
      try {
        const res = await listTeachersRequest(sessionToken);
        if (!active) return;
        setTeachers(res.teachers);
        if (res.teachers.length > 0) {
          setSelectedTeacherId(res.teachers[0].id);
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load teachers.');
      } finally {
        if (active) setIsLoadingTeachers(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [sessionToken]);

  useEffect(() => {
    if (!sessionToken || !selectedTeacherId) {
      setProtocols([]);
      return;
    }
    let active = true;
    (async () => {
      setIsLoadingProtocols(true);
      setError(null);
      try {
        const res = await listTeacherProtocolsRequest(sessionToken, selectedTeacherId);
        if (active) setProtocols(res.protocols);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load protocols.');
      } finally {
        if (active) setIsLoadingProtocols(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [sessionToken, selectedTeacherId]);

  const handleImport = async (p: SavedProtocol) => {
    setIsImportingId(p.id);
    try {
      await importProtocolIntoSession(p.anatomy, p.spine_scout, p.sequences ?? [], p.name);
      setShowStudentImportModal(false);
    } finally {
      setIsImportingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-[#06090f]/85 backdrop-blur-sm flex items-center justify-center p-6 select-text">
      <div className="w-full max-w-[600px] max-h-[82vh] flex flex-col bg-[#0e1420] border border-[#243247] rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-6 py-4 bg-[#0d121d] border-b border-[#1f2937] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/40 flex items-center justify-center text-sky-300">
              <Download className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white tracking-wide">Import Protocol</h2>
              <p className="text-[11px] font-mono text-slate-400">
                Select a teacher to import their saved protocol into your session
              </p>
            </div>
          </div>
          <button
            onClick={() => setShowStudentImportModal(false)}
            className="p-1.5 rounded-lg bg-[#111827] hover:bg-[#1e293b] border border-[#263449] text-slate-300 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="import-teacher-select"
              className="text-[11px] font-mono uppercase tracking-wider text-slate-300"
            >
              Select Teacher
            </label>
            {isLoadingTeachers ? (
              <div className="flex items-center gap-2 text-xs text-slate-400 py-2">
                <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                <span>Loading teachers...</span>
              </div>
            ) : teachers.length === 0 ? (
              <div className="px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-[#1f2937] text-xs font-mono text-slate-400">
                No teacher accounts are available yet.
              </div>
            ) : (
              <select
                id="import-teacher-select"
                value={selectedTeacherId}
                onChange={(e) => setSelectedTeacherId(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-[#243247] focus:border-sky-400 focus:outline-none text-sm text-white"
              >
                {teachers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {formatTeacherDisplay(t)} — {t.protocolCount} protocol{t.protocolCount === 1 ? '' : 's'}
                  </option>
                ))}
              </select>
            )}
          </div>

          {error && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-rose-500/12 border border-rose-500/40 text-rose-200 text-xs">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          <div className="bg-[#090d14] border border-[#1f2937] rounded-xl overflow-hidden divide-y divide-[#1f2937]">
            {isLoadingProtocols ? (
              <div className="p-6 flex items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                <span>Loading teacher protocols...</span>
              </div>
            ) : protocols.length === 0 ? (
              <div className="p-6 text-center text-xs font-mono text-slate-500">
                This teacher has not saved any protocols yet.
              </div>
            ) : (
              protocols.map((p) => (
                <div key={p.id} className="p-4 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white truncate">{p.name}</div>
                    <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                      {ANATOMY_LABELS[p.anatomy]}
                      {p.spine_scout ? ` (${p.spine_scout})` : ''} · {(p.sequences ?? []).length} sequence
                      {(p.sequences ?? []).length === 1 ? '' : 's'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isImportingId !== null}
                    onClick={() => void handleImport(p)}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs transition-colors shrink-0 disabled:opacity-60"
                  >
                    {isImportingId === p.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>Import</span>
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
