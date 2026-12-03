// Runs the analysis pipeline off the main thread so the UI stays responsive.
import { runPipeline, type PipelineSettings } from '../analysis/pipeline';
import type { NoteModel } from '../types';

export interface WorkerRequest {
  id: number;
  model: NoteModel;
  settings: PipelineSettings;
}

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const { id, model, settings } = e.data;
  try {
    const result = runPipeline(model, settings);
    (self as unknown as Worker).postMessage({ id, result });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
