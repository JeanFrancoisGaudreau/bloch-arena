import type {
  AcquiredStack,
  AnatomyId,
  RegionManifest,
  SequenceParams,
  VolumeId,
} from '../types/mri';

import { getAppBaseUrl } from '../utils/assetUrl';

type PendingEntry = {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
};

class MprWorkerClient {
  private worker: Worker | null = null;
  private reqId = 1;
  private pending = new Map<number, PendingEntry>();

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('../workers/mprWorker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.onmessage = (ev: MessageEvent) => {
        const msg = ev.data;
        const entry = this.pending.get(msg.reqId);
        if (!entry) return;
        this.pending.delete(msg.reqId);
        if (msg.type === 'ERROR') {
          entry.reject(new Error(msg.message));
        } else {
          entry.resolve(msg);
        }
      };
      this.worker.onerror = (ev) => {
        console.error('MPR Worker error:', ev);
      };
    }
    return this.worker;
  }

  async loadAnatomy(
    anatomy: AnatomyId,
    volumeId: VolumeId
  ): Promise<{
    manifest: RegionManifest;
    volumeId: VolumeId;
    scouts: { sagittal: AcquiredStack; coronal: AcquiredStack; axial: AcquiredStack };
  }> {
    const w = this.ensureWorker();
    const id = this.reqId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (val) =>
          resolve(
            val as {
              manifest: RegionManifest;
              volumeId: VolumeId;
              scouts: { sagittal: AcquiredStack; coronal: AcquiredStack; axial: AcquiredStack };
            }
          ),
        reject,
      });
      w.postMessage({
        type: 'LOAD_ANATOMY',
        reqId: id,
        anatomy,
        volumeId,
        baseUrl: getAppBaseUrl(),
      });
    });
  }

  async acquireSequence(
    anatomy: AnatomyId,
    volumeId: VolumeId,
    sequenceId: string,
    sequenceName: string,
    params: SequenceParams
  ): Promise<AcquiredStack> {
    const w = this.ensureWorker();
    const id = this.reqId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (val) => resolve((val as { stack: AcquiredStack }).stack),
        reject,
      });
      w.postMessage({
        type: 'ACQUIRE_SEQUENCE',
        reqId: id,
        anatomy,
        volumeId,
        sequenceId,
        sequenceName,
        params,
        baseUrl: getAppBaseUrl(),
      });
    });
  }
}

export const mprWorkerClient = new MprWorkerClient();
