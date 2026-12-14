// Deep sleep mode: a per-conversation switch the user flips in the side panel, and the unattended run
// it allows. Pure: no host service.
//
//   off      the switch is off.
//   idle     the switch is on; work runs on the task card as usual. Once the card is confirmed, the
//            model posts the deep sleep confirmation card (task action=sleep).
//   running  the user chose "start" on that card: the task continues by itself, and the model decides
//            new questions within the card instead of asking.
//   done     the task closed during the run.
//
// A run ends by itself when the user writes in the chat (their message demotes the task card, so the
// run is void and a new confirmation is needed), when the task closes, or when the switch goes off.
// All of it is folded from the log: the switch and start are records, the rest follows from events.

import { TASK_EVENT } from '../tasks/task-state.mjs';

export const SLEEP_EVENT = 'plugin:dsh-deep-ptc-mode/deep-sleep';
export const SLEEP_KEY = 'deepPtcSleep';
export const SLEEP_COMMAND = 'deep-ptc-sleep';
export const STATE_VERSION = 2;
export const SLEEP_PHASES = ['off', 'idle', 'running', 'done'];

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function blankSleep() {
  return { v: STATE_VERSION, on: false, phase: 'off', runs: 0, at: 0 };
}

export const records = {
  toggle: (on, at) => ({ v: STATE_VERSION, op: 'toggle', on: on === true, at }),
  /** The user started a run on the confirmation card: the task version, the round budget, the card. */
  start: ({ task, rounds, from, card, at }) => ({ v: STATE_VERSION, op: 'start', task, rounds, from, card, at }),
};

function ended(state, reason, at) {
  if (state.phase !== 'running') return state;
  return { ...state, phase: reason === 'done' ? 'done' : 'idle', ended: reason, at };
}

export function foldSleep(state, event) {
  // The user's own message voids a run: the task card needs confirming again, and so does the run.
  if (event?.type === 'user/message' && event.data?.source?.kind === 'user' && (event.surfaceOp === undefined || event.surfaceOp === 'append')) {
    return ended(state, 'void', state.at);
  }
  if (event?.type === TASK_EVENT && event.data?.op === 'close') return ended(state, 'done', state.at);
  if (event?.type === TASK_EVENT && event.data?.op === 'draft' && event.data.draft?.requiresHostShutdown === true) {
    return ended(state, 'changed', state.at);
  }
  // A new task version must never inherit another version's unattended budget.
  if (event?.type === TASK_EVENT && event.data?.op === 'confirm') return ended(state, 'changed', state.at);
  if (event?.type !== SLEEP_EVENT || !isRecord(event.data)) return state;
  const record = event.data;
  const at = Number.isSafeInteger(record.at) && record.at > 0 ? record.at : state.at;
  // Releases before 2.8.2 wrote v1 records; only their switch carries over.
  if (record.op === 'toggle' && (record.v === 1 || record.v === STATE_VERSION)) {
    if (record.on === true) return state.on ? state : { ...state, on: true, phase: 'idle', at };
    const { ended: _e, task: _t, rounds: _r, from: _f, card: _c, ...rest } = state;
    return { ...rest, on: false, phase: 'off', at };
  }
  if (record.v !== STATE_VERSION) return state;
  if (record.op === 'start') {
    if (!state.on || !Number.isSafeInteger(record.task) || !Number.isSafeInteger(record.rounds)) return state;
    const { ended: _e, ...rest } = state;
    return { ...rest, phase: 'running', task: record.task, rounds: record.rounds, from: Number.isSafeInteger(record.from) ? record.from : 0,
      ...typeof record.card === 'string' ? { card: record.card } : {}, runs: state.runs + 1, at };
  }
  return state;
}

export function parseSleepState(value) {
  if (!isRecord(value) || value.v !== STATE_VERSION || typeof value.on !== 'boolean' || !SLEEP_PHASES.includes(value.phase)) throw new Error('Invalid deep sleep state');
  return value;
}

/** The continuation cap while running: the task's round count when the run started, plus its budget. */
export const runCap = state => state.phase === 'running' ? (state.from ?? 0) + state.rounds : undefined;
