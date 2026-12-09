// The folded tool catalog, shared with the prompt baseline (#80).
//
// The tool compatibility row folds the generated SDK section (tools:sdk) down to the tools in use. It
// can only do so once the official SDK renderer has loaded, and a prompt assembled before that, or
// passing its listener in another order, carries the full catalog. The prompt baseline freezes a
// conversation's system prompt, so it must never freeze that unfolded text: it applies the same fold
// itself and waits to freeze while a row that will fold is still loading.

/**
 * `fold(assembly, context)`: the assembly with tools:sdk folded (idempotent; unchanged when there is
 * nothing to fold). `loading`: tokens of rows that will fold but cannot yet.
 */
export const sdkFoldRuntime = { fold: undefined, loading: new Set() };

/** Whether a prompt assembled now may be frozen: no row that folds is still loading. */
export const foldSettled = () => sdkFoldRuntime.fold !== undefined || sdkFoldRuntime.loading.size === 0;

/** The assembly as the model receives it once folded. */
export function foldAssembly(assembly, context) {
  try { return sdkFoldRuntime.fold?.(assembly, context) ?? assembly; } catch { return assembly; }
}
