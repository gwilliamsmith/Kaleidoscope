/**
 * Port of EventScheduler/EventScheduler.java and its Event subclasses.
 *
 * Events are plain data (so they can go into a save file) and are executed by
 * an EventRunner that is given the app at run time, instead of each Java Event
 * holding a reference to Base.
 *
 * Dropped from the Java version: GatherStatisticsEvent (it only wrote to the
 * MySQL database).
 */
import type { LineInfo } from './types';

export type EventAction =
  | { kind: 'savePicture'; /** Java SavePictureEvent file name, without .png. */ fileName?: string }
  | { kind: 'reset' }
  | { kind: 'refreshSeed' }
  | { kind: 'randomLine' }
  | { kind: 'placeLine'; r1: number; c1: number; r2: number; c2: number; line: LineInfo }
  | { kind: 'pause' }
  | { kind: 'run' }
  | { kind: 'outputStats' };

export type EventKind = EventAction['kind'];

export interface ScheduledEvent {
  id: string;
  name: string;
  /** Step to fire on; for repeating events, fire every `stepTarget` steps. Always >= 1. */
  stepTarget: number;
  repeat: boolean;
  action: EventAction;
}

export const EVENT_LABELS: Record<EventKind, string> = {
  savePicture: 'Save picture',
  reset: 'Reset grid',
  refreshSeed: 'Reseed',
  randomLine: 'Place random line',
  placeLine: 'Place line',
  pause: 'Pause',
  run: 'Run',
  outputStats: 'Output statistics',
};

export type EventRunner = (event: ScheduledEvent) => void;

let nextId = 0;
const newId = () => `ev${Date.now().toString(36)}${(nextId++).toString(36)}`;

export class EventScheduler {
  private events: ScheduledEvent[] = [];
  private listeners = new Set<() => void>();

  /**
   * Java checkSchedule(stepCount): repeating events fire when
   * stepCount % stepTarget == 0; one-shot events fire when stepCount equals
   * the target and are then removed.
   */
  checkSchedule(stepCount: number, runEvent: EventRunner): void {
    const due: ScheduledEvent[] = [];
    let removed = false;
    this.events = this.events.filter((e) => {
      if (e.repeat) {
        if (stepCount % e.stepTarget === 0) due.push(e);
        return true;
      }
      if (e.stepTarget === stepCount) {
        due.push(e);
        removed = true;
        return false;
      }
      return true;
    });
    // Run after filtering so an event that edits the schedule (none do today) can't corrupt iteration.
    for (const e of due) runEvent(e);
    if (removed) this.emit();
  }

  add(e: Omit<ScheduledEvent, 'id'> & { id?: string }): ScheduledEvent {
    const event: ScheduledEvent = { ...e, id: e.id ?? newId(), stepTarget: Math.max(1, Math.floor(e.stepTarget)) };
    this.events.push(event);
    this.emit();
    return event;
  }

  /** Replace an event's fields, keeping its id and place in the list. */
  update(id: string, e: Omit<ScheduledEvent, 'id'>): void {
    this.events = this.events.map((x) =>
      x.id === id ? { ...e, id, stepTarget: Math.max(1, Math.floor(e.stepTarget)) } : x,
    );
    this.emit();
  }

  remove(id: string): void {
    this.events = this.events.filter((e) => e.id !== id);
    this.emit();
  }

  clear(): void {
    this.events = [];
    this.emit();
  }

  list(): readonly ScheduledEvent[] {
    return this.events;
  }

  repeated(): ScheduledEvent[] {
    return this.events.filter((e) => e.repeat);
  }

  single(): ScheduledEvent[] {
    return this.events.filter((e) => !e.repeat);
  }

  /** JSON-safe copy for save files. */
  toJSON(): ScheduledEvent[] {
    return this.events.map((e) => structuredClone(e));
  }

  load(events: ScheduledEvent[]): void {
    this.events = events.map((e) => ({ ...structuredClone(e), stepTarget: Math.max(1, Math.floor(e.stepTarget)) }));
    this.emit();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }
}

export function isScheduledEvent(x: unknown): x is ScheduledEvent {
  if (!x || typeof x !== 'object') return false;
  const e = x as Record<string, unknown>;
  const a = e.action as Record<string, unknown> | undefined;
  return (
    typeof e.id === 'string' &&
    typeof e.name === 'string' &&
    typeof e.stepTarget === 'number' &&
    e.stepTarget >= 1 &&
    typeof e.repeat === 'boolean' &&
    !!a &&
    typeof a.kind === 'string' &&
    a.kind in EVENT_LABELS
  );
}
