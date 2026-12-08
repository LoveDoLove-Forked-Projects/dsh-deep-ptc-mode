// The plugin's settings as the preset derivation reads them.
// Split from lib/index.mjs.
import { normalizePreferences } from '../tools/tool-policy.mjs';
import { normalizeToolOverrides } from '../tools/tool-overrides.mjs';
import { normalizeDisabledShellTools, normalizeDistribution } from '../preset/model.mjs';

// Tool preferences are advice for the model, so a malformed list must not cost the preset.
function preferencesOf(ctx, config) {
  try {
    return normalizePreferences(config.toolPreferences.get());
  } catch (error) {
    ctx.logger.warn('Deep PTC: ignoring toolPreferences (%s)', error.message);
    return [];
  }
}

export function settingsOf(ctx, config) {
  return {
    environment: config.environment.get(),
    wslDistribution: normalizeDistribution(config.wslDistribution.get()),
    shellExecutable: config.shellExecutable.get(),
    // The creative row stays in the preset; each conversation opts in at runtime.
    pluginLab: true,
    foregroundSeconds: config.foregroundSeconds.get(),
    toolCompatibility: config.toolCompatibility.get(),
    toolPreferences: preferencesOf(ctx, config),
    compactToolCatalog: config.compactToolCatalog.get(),
    disabledShellTools: normalizeDisabledShellTools(config.disabledShellTools.get()),
    toolOverrides: normalizeToolOverrides(config.toolOverrides?.get()),
    projectCards: config.projectCards.get() !== false,
    conversationCards: config.conversationCards.get() !== false,
    taskBrief: config.taskBrief.get() !== false,
    deepSleep: config.deepSleep.get() !== false,
  };
}
