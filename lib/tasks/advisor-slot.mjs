// Optional loader row: a 0.3 host has no auxiliary-model plugin.
import { importHost } from '../core/host.mjs';

const slot = await importHost('@deepseek-ai/dsh-auxiliary-model/slot').catch(() => undefined);
export const name = 'deep-ptc-task-advisor-slot';
export const inject = slot?.inject ?? [];
export const Config = slot?.Config;
export function apply(ctx, config) {
  return slot?.apply(ctx, config);
}
