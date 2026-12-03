// Main-thread client for the analysis worker. Falls back to running in-thread if workers are unavailable.
import { runPipeline, type PipelineResult, type PipelineSettings } from '../analysis/pipeline';
import type { NoteModel } from '../types';

export class AnalysisClient {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (r: PipelineResult) => void; reject: (e: Error) => void }>();

  constructor() {
    try {
      this.worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<{ id: number; result?: PipelineResult; error?: string }>) => {
        const p = this.pending.get(e.data.id);
        if (!p) return;
        this.pending.delete(e.data.id);
        if (e.data.error) p.reject(new Error(e.data.error));
        else p.resolve(e.data.result!);
      };
      this.worker.onerror = () => {
        this.worker = null;
      };
    } catch {
      this.worker = null;
    }
  }

  /** Runs the pipeline. Only the latest request's result is delivered; older ones resolve to null. */
  async run(model: NoteModel, settings: PipelineSettings): Promise<PipelineResult | null> {
    const id = ++this.seq;
    if (!this.worker) {
      await new Promise((r) => setTimeout(r, 0));
      const result = runPipeline(model, settings);
      return id === this.seq ? result : null;
    }
    const result = await new Promise<PipelineResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ id, model, settings });
    });
    return id === this.seq ? result : null;
  }
}
