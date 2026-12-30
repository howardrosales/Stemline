import { EngineFeedbackEvent, EngineState } from '../types';

/** What every input or clock step hands back. */
export interface EngineResult {
  state: EngineState;
  events: EngineFeedbackEvent[];
}
