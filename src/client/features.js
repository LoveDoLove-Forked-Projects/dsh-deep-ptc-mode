// The feature tree as the settings page and the cards read it: the same tree as lib/core/features.mjs.
// A feature takes effect only while every feature above it is on; its own switch keeps its value.
export function createFeatures({ React }) {
  const FEATURE_TREE = {
    conversationCards: [],
    questionCards: ['conversationCards'],
    taskSystem: ['questionCards'],
    smartTasks: ['taskSystem'],
    deepSleep: ['taskSystem'],
    projectProposals: ['conversationCards'],
    mobileCards: ['conversationCards'],
    noticeAnswers: ['conversationCards'],
    projectCards: [],
    creativeMode: [],
    virtualDsh: ['creativeMode'],
    deepGroup: [],
    sounds: [],
    notifySound: ['sounds', 'conversationCards'],
    notifyDone: ['sounds'],
  };
  // `taskBrief` (2.8.1 and earlier) keeps the task system off until `taskSystem` itself is written.
  const LEGACY = { taskSystem: 'taskBrief' };
  // Which feature a card kind belongs to (lib/interaction/interaction.mjs FEATURE_OF_KIND).
  const FEATURE_OF_KIND = { card: 'conversationCards', question: 'questionCards', 'task-ask': 'taskSystem',
    'task-confirm': 'taskSystem', 'task-adjust': 'taskSystem', 'sleep-confirm': 'deepSleep' };

  function featureTree(read) {
    const own = name => {
      const value = read(name);
      if (value === false) return false;
      const legacy = LEGACY[name];
      return !(legacy !== undefined && value === undefined && read(legacy) === false);
    };
    const effective = name => own(name) && (FEATURE_TREE[name] ?? []).every(effective);
    // The first feature above this one that is off, for the hint under a greyed switch.
    const blockedBy = name => {
      for (const parent of FEATURE_TREE[name] ?? []) {
        if (!own(parent)) return parent;
        const above = blockedBy(parent);
        if (above !== undefined) return above;
      }
      return undefined;
    };
    return { own, effective, blockedBy };
  }

  const noSubscribe = () => () => {};
  /** The tree over the settings form, re-read whenever the form changes. */
  function useFeatures(form) {
    const subscribe = React.useCallback(listener => form?.subscribe?.(listener) ?? noSubscribe(), [form]);
    const read = React.useCallback(() => { try { return form?.getSnapshot?.()?.value; } catch { return undefined; } }, [form]);
    const value = React.useSyncExternalStore(subscribe, read, read);
    return React.useMemo(() => featureTree(key => value?.[key]), [value]);
  }

  return { FEATURE_TREE, FEATURE_OF_KIND, featureTree, useFeatures };
}
