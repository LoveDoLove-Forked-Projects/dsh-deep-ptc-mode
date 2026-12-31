// The stylesheets: the cards and panel (always), and the visual effects, scoped by body[data-dpt-ui].
// The selectors come from index.js so the effects and the stylesheet agree on them.
export function createStyles({ ON, DARK, ON_DARK, COMPOSER, BUBBLE }) {
  const CARD_CSS = `
.dpt-card,.dpt-panel,.dpt-sidecar,.dpt-capsule,.dpt-settings{--dpt-accent:var(--dpt-brand,#3370ff);--dpt-ease:cubic-bezier(.22,1,.36,1);--dpt-line:var(--dsw-alias-border-l1,#e3e7ee)}
.dpt-card{--dpt-card-fill:var(--dsw-static-neutral-50,#f7f8fa);box-sizing:border-box;width:100%;margin:2px 0 4px;border:.5px solid var(--dsw-alias-border-l2,#d6dce6);border-radius:var(--dsw-radius-lg,16px);background:var(--dpt-card-fill);color:var(--dsw-alias-label-primary,#101828);font-size:13px;line-height:20px;overflow:hidden;animation:dpt-rise 220ms var(--dpt-ease) both}
${DARK} .dpt-card{--dpt-card-fill:var(--dsw-static-neutral-850,#1a1f29)}
.dpt-card-head{display:flex;align-items:center;gap:10px;padding:10px 12px 6px}
.dpt-card-icon{flex:none;display:grid;place-items:center;width:32px;height:32px;box-sizing:border-box;border-radius:10px;border:.5px solid color-mix(in srgb,var(--dpt-accent) 22%,transparent);background:color-mix(in srgb,var(--dpt-accent) 10%,transparent);color:var(--dpt-accent)}
.dpt-card-titles{flex:1;min-width:0;display:flex;flex-direction:column}
.dpt-card-title{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-card-sub{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-card-sub [data-tone="warn"]{color:var(--dsw-alias-state-warn-primary,#b45309)}
.dpt-card-actions{flex:none;display:flex;gap:6px}
.dpt-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:26px;padding:0 10px;border:1px solid color-mix(in srgb,var(--dpt-accent) 35%,transparent);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#101828);font:inherit;font-size:12px;font-weight:500;line-height:18px;white-space:nowrap;cursor:pointer;transition:background-color 120ms,border-color 120ms,opacity 120ms}
.dpt-btn:hover:not(:disabled){background:color-mix(in srgb,var(--dpt-accent) 8%,var(--dsw-alias-bg-base,#fff))}
.dpt-card .dpt-btn{border:.5px solid var(--dsw-alias-border-l3,#c9d0db);background:var(--dsw-alias-button-floating-fill,#fff);font-weight:400}
.dpt-card .dpt-btn:hover:not(:disabled){background:var(--dsw-alias-button-floating-hover,var(--dsw-alias-interactive-bg-hover,rgba(16,24,40,.05)))}
.dpt-btn:disabled{opacity:.45;cursor:default}
.dpt-btn[aria-busy="true"]{cursor:wait}
.dpt-btn:focus-visible,.dpt-switch:focus-visible,.dpt-agent:focus-visible,.dpt-file-open:focus-visible,.dpt-icon-btn:focus-visible,.dpt-link:focus-visible,.dpt-capsule:focus-visible{outline:2px solid var(--dpt-accent,#3370ff);outline-offset:2px}
.dpt-skill-list{list-style:none;margin:0;padding:0 4px 4px;display:flex;flex-direction:column;gap:2px}
.dpt-skill{display:flex;align-items:center;gap:12px;padding:7px 8px 7px 10px;border-radius:10px;transition:background-color 120ms}
.dpt-skill:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(16,24,40,.05))}
.dpt-skill-text{flex:1;min-width:0;display:flex;flex-direction:column;transition:opacity 160ms}
.dpt-skill[data-off] .dpt-skill-text{opacity:.5}
.dpt-skill .dpt-skill-name{display:flex;align-items:center;gap:6px;min-width:0;font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace);font-size:12.5px;font-weight:500;line-height:20px}
.dpt-skill .dpt-skill-name>span:first-child{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-skill[data-off] .dpt-skill-name>span:first-child{text-decoration:line-through;text-decoration-color:var(--dsw-alias-label-tertiary,#667085)}
.dpt-tag{flex:none;font-family:var(--ds-font-family,inherit);font-size:10px;line-height:16px;padding:0 6px;border-radius:999px;font-weight:500;background:color-mix(in srgb,var(--dpt-accent) 12%,transparent);color:var(--dpt-accent)}
.dpt-skill .dpt-skill-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-switch{position:relative;flex:none;width:32px;height:18px;padding:0;border:0;border-radius:999px;background:var(--dsw-alias-border-l2,#cfd5df);cursor:pointer;transition:background-color 160ms var(--dpt-ease,ease)}
.dpt-switch[aria-checked="true"]{background:var(--dpt-accent,#3370ff)}
.dpt-switch:disabled{opacity:.5;cursor:default}
.dpt-switch-thumb{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.28);transition:transform 160ms var(--dpt-ease,ease)}
.dpt-switch[aria-checked="true"] .dpt-switch-thumb{transform:translateX(14px)}
.dpt-card-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0;padding:8px 14px 10px;border-top:.5px solid var(--dsw-alias-border-l1,#e3e7ee);font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#667085)}
.dpt-link{flex:none;border:0;background:none;padding:0;font:inherit;color:var(--dpt-accent,#3370ff);cursor:pointer}
.dpt-panel{box-sizing:border-box;display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary,#101828);font-size:13px;line-height:20px}
.dpt-panel[data-inline]{height:auto;max-height:min(60vh,520px);margin:6px 0 2px;border:1px solid var(--dpt-line);border-radius:14px;background:var(--dsw-alias-bg-base,#fff);overflow:hidden;animation:dpt-rise 200ms var(--dpt-ease) both}
.dpt-side-body{flex:1;overflow:auto;min-height:0;padding-top:10px}
.dpt-native-panel{min-width:0;outline-offset:2px}
.dpt-native-panel .dpt-panel{height:auto}
.dpt-native-panel .dpt-side-body{overflow:visible;padding:0}
.dpt-native-panel .dpt-side-section{padding:6px 4px 10px 14px}
.dpt-native-panel .dpt-side-label{flex-wrap:wrap;row-gap:4px}
.dpt-cast{display:grid;gap:6px;min-width:0}
.dpt-cast>.dpt-btn{justify-self:end}
.dpt-cast-target>div{position:static!important;display:grid;gap:8px;width:100%!important;height:auto!important}
.dpt-cast-target>div>section{position:relative!important;inset:auto!important;width:100%!important;height:auto!important;aspect-ratio:16/10;min-height:128px;z-index:auto!important;touch-action:pan-y}
.dpt-cast-target [data-corner]{display:none}
.dpt-cast-target>div>section>div:first-child{cursor:default}
.dpt-side-section{padding:2px 14px 12px}
.dpt-side-section+.dpt-side-section{border-top:1px solid var(--dpt-line);padding-top:10px}
.dpt-side-agents{padding-left:8px;padding-right:8px}
.dpt-side-agents .dpt-agents-list{display:flex;flex-direction:column;gap:4px;padding:2px 0;max-height:min(42vh,360px);overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;border-radius:8px}
.dpt-side-agents>.dpt-side-label{padding:0 6px}
.dpt-side-label{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:6px;font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-secondary,#4a5565)}
.dpt-side-hint{min-width:0;font-size:11px;font-weight:400;color:var(--dsw-alias-label-tertiary,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-seg{display:flex;gap:2px;padding:2px;border-radius:10px;background:color-mix(in srgb,var(--dpt-accent) 9%,transparent)}
.dpt-settings-tabs{position:sticky;top:0;z-index:2;grid-column:1/-1;backdrop-filter:blur(8px);background:color-mix(in srgb,var(--dpt-accent) 9%,var(--dsw-alias-bg-base,#fff))}
.dpt-seg-btn{flex:1 1 auto;min-width:0;height:26px;padding:0 8px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,#4a5565);font:inherit;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;transition:background-color 120ms,color 120ms,box-shadow 120ms}
.dpt-seg-btn:hover:not(:disabled):not([aria-checked="true"]){color:var(--dsw-alias-label-primary,#101828)}
.dpt-seg-btn[aria-checked="true"],.dpt-seg-btn[aria-selected="true"]{background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#101828);font-weight:600;box-shadow:0 1px 3px color-mix(in srgb,var(--dpt-accent) 25%,transparent),0 0 0 1px color-mix(in srgb,var(--dpt-accent) 35%,transparent)}
.dpt-seg-btn:disabled{cursor:default}
.dpt-seg-btn:focus-visible,.dpt-input:focus-visible,.dpt-select:focus-visible{outline:2px solid var(--dpt-accent,#3370ff);outline-offset:1px}
.dpt-field{display:flex;gap:6px;margin-top:8px}
.dpt-input,.dpt-select{flex:1;min-width:0;box-sizing:border-box;height:28px;padding:0 8px;border:1px solid var(--dpt-line);border-radius:8px;background:var(--dsw-alias-bg-base,#fff);color:inherit;font:inherit;font-size:12px}
.dpt-btn-block{display:flex;width:100%}
.dpt-side-hint[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary,#b45309)}
.dpt-tool-failures{margin:0 0 8px;padding:8px 10px;border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 10%,transparent);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary,#4a5565)}
.dpt-tool-failures p{margin:0 0 4px}
.dpt-tool-failures ul{margin:0;padding-left:16px}
.dpt-tool-failures code{font-family:var(--ds-font-family-code,ui-monospace,monospace)}
.dpt-side-note{margin:6px 0 0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#667085)}
.dpt-settings .dpt-skill-list{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-direction:column;gap:6px;min-width:0}
.dpt-settings .dpt-skill-row{display:flex;align-items:flex-start;gap:10px;min-width:0;max-width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--dpt-line);border-radius:8px}
.dpt-settings .dpt-skill-main{flex:1;min-width:0;max-width:100%}
.dpt-settings .dpt-skill-name{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;font-size:12.5px}
.dpt-settings .dpt-skill-name code{font-size:12px;padding:0 2px;overflow-wrap:anywhere}
.dpt-settings .dpt-skill-source{font-size:10.5px;line-height:16px;color:var(--dsw-alias-label-tertiary,#667085);border:1px solid currentColor;border-radius:999px;padding:0 6px;white-space:nowrap}
.dpt-settings .dpt-skill-desc{margin:3px 0 0;font-size:11.5px;line-height:17px;color:var(--dsw-alias-label-secondary,#475467);white-space:normal;overflow-wrap:anywhere;word-break:break-word}
.dpt-settings .dpt-skill-filter{width:100%;max-width:100%;box-sizing:border-box;margin-top:8px;padding:6px 8px;font-size:12px;border:1px solid var(--dpt-line);border-radius:8px;background:transparent;color:inherit}
.dpt-side-note[data-tone="ok"]{color:var(--dsw-alias-state-success-primary,#0f7a4f)}
.dpt-side-note[data-tone="error"]{color:var(--dsw-alias-state-error-primary,#c4321f)}
.dpt-agents-list{list-style:none;margin:0;padding:0;overflow:visible;min-height:0}
.dpt-agent{display:flex;align-items:flex-start;gap:10px;width:100%;box-sizing:border-box;padding:7px 8px 7px calc(8px + var(--dpt-depth,0) * 14px);border:0;border-radius:10px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background-color 120ms}
.dpt-agent:hover:not(:disabled){background:color-mix(in srgb,var(--dpt-accent) 7%,transparent)}
.dpt-agent:disabled{cursor:default}
.dpt-agent-dot{flex:none;width:8px;height:8px;margin-top:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary,#98a2b3)}
.dpt-agent[data-state="running"] .dpt-agent-dot,.dpt-capsule[data-state="running"] .dpt-agent-dot,.dpt-job[data-state="running"] .dpt-agent-dot{background:var(--dpt-accent,#3370ff);box-shadow:0 0 6px 2px color-mix(in srgb,var(--dpt-accent,#3370ff) 60%,transparent)}
${ON} .dpt-capsule[data-state="running"] .dpt-agent-dot,${ON} .dpt-agent[data-state="running"] .dpt-agent-dot{animation:dpt-dot-flash 1.2s ease-in-out infinite}
@keyframes dpt-dot-flash{0%,100%{opacity:1}50%{opacity:.35}}
.dpt-agent[data-state="completed"] .dpt-agent-dot,.dpt-job[data-state="completed"] .dpt-agent-dot{background:var(--dsw-alias-state-success-primary,#0f7a4f)}
.dpt-job[data-state="stopping"] .dpt-agent-dot,.dpt-job[data-state="killed"] .dpt-agent-dot{background:var(--dsw-alias-state-warn-primary,#b45309)}
.dpt-job[data-state="failed"] .dpt-agent-dot{background:var(--dsw-alias-state-error-primary,#c4321f)}
.dpt-side-effects .dpt-side-label{align-items:center}
.dpt-jobs-list{display:grid;gap:4px;list-style:none;padding:0;margin:0}
.dpt-job{display:flex;align-items:center;gap:8px;min-height:26px;padding:0 6px;border-radius:6px;font-size:12px;animation:dpt-row-in 180ms var(--dpt-ease,ease) both}
.dpt-job .dpt-agent-dot{margin-top:0}
.dpt-job .dpt-agent-name{flex:1;min-width:0;font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace);font-size:11.5px;font-weight:400}
.dpt-job:hover{background:color-mix(in srgb,var(--dpt-accent) 6%,transparent)}
.dpt-jobs-more{padding:2px 6px 0;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#667085)}
.dpt-jobs-recent{margin-top:4px;padding-top:4px;border-top:1px dashed var(--dpt-line)}
.dpt-jobs-recent .dpt-job{animation:none}
.dpt-side-count{font-size:11px;font-weight:400;line-height:18px;color:var(--dsw-alias-label-tertiary,#667085)}
.dpt-side-count:hover,.dpt-side-count[aria-expanded="true"]{color:var(--dpt-accent,#3370ff)}
.dpt-agent{animation:dpt-row-in 180ms var(--dpt-ease,ease) both}
@keyframes dpt-row-in{from{opacity:0}to{opacity:1}}
.dpt-agent-main{flex:1;min-width:0;display:flex;flex-direction:column}
.dpt-agent-name{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-side-agents .dpt-agent{align-items:center}
.dpt-side-agents .dpt-agent-dot{margin-top:0}
.dpt-side-agents .dpt-agent-name{flex:1;min-width:0}
.dpt-agent-duration{flex:none;min-width:4.2em;margin-left:auto;font-size:11px;text-align:right;color:var(--dsw-alias-label-tertiary,#667085);font-variant-numeric:tabular-nums;white-space:nowrap}
.dpt-job[data-state="completed"] .dpt-agent-duration{color:var(--dsw-alias-state-success-primary,#0f7a4f)}
.dpt-job[data-state="failed"] .dpt-agent-duration{color:var(--dsw-alias-state-error-primary,#c4321f)}
.dpt-agent-meta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#667085);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-capsule-row{display:flex;flex-direction:column;align-items:flex-end;padding:4px 2px 0}
.dpt-capsule{display:inline-flex;align-items:center;gap:8px;max-width:100%;height:26px;padding:0 11px;box-sizing:border-box;border-radius:999px;border:1px solid var(--dpt-line);background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-secondary,#4a5565);font:inherit;font-size:12px;cursor:pointer;transition:border-color 120ms,color 120ms}
.dpt-capsule>span:last-child{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-capsule:hover,.dpt-capsule[aria-expanded="true"]{color:var(--dsw-alias-label-primary,#101828);border-color:color-mix(in srgb,var(--dpt-accent) 40%,transparent)}
.dpt-capsule .dpt-agent-dot{margin-top:0}
.dpt-capsule-row>.dpt-panel{align-self:stretch}
.dpt-capsule-row:not([data-placement="dock"]){display:none}
.dpt-capsule[data-compact]{height:28px;max-width:200px;padding:0 10px;gap:6px;flex:none}
.dpt-sidecar{position:fixed;z-index:20;display:flex;flex-direction:column;box-sizing:border-box;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#101828);border-left:1px solid var(--dpt-line);overflow:hidden}
.dpt-sidecar[data-floating]{border:1px solid var(--dpt-line);border-radius:12px;box-shadow:0 4px 20px #0002}
.dpt-sidecar-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--dpt-line);font-size:13px}
.dpt-sidecar-head h3{margin:0;font:inherit;font-weight:600}
.dpt-sidebar-panel{box-sizing:border-box;display:flex;flex-direction:column;height:100%;min-height:0;padding:0 4px}
.dpt-sidebar-panel .dpt-panel{flex:1;height:auto;overflow:hidden}
.dpt-sidecar .dpt-panel{flex:1;height:auto;overflow:hidden}
.dpt-sidecar .dpt-side-body{padding-bottom:var(--dpt-inset-bottom,0px)}
.dpt-resize{position:absolute;left:0;top:0;bottom:0;z-index:1;width:6px;cursor:col-resize;touch-action:none;-webkit-app-region:no-drag;outline:none}
.dpt-resize::after{content:"";position:absolute;left:0;top:0;bottom:0;width:2px;background:transparent;transition:background-color 120ms}
.dpt-resize:hover::after,.dpt-resize:focus-visible::after,.dpt-resize[data-active]::after{background:color-mix(in srgb,var(--dpt-accent,#3370ff) 55%,transparent)}
body[data-dpt-resizing],body[data-dpt-resizing] *{cursor:col-resize!important;user-select:none!important}
[data-conversation-region="chat"][data-dpt-panel-open]{margin-right:var(--dpt-panel-width,280px)!important}
.dpt-tab-title{display:inline-flex;align-items:center;gap:6px}
.dpt-tab-title::before,.dpt-panel-mark::before{content:"";width:8px;height:8px;border-radius:50%;background:linear-gradient(135deg,var(--dpt-brand-light,#7fb0ff),var(--dpt-accent,#3370ff))}
.dpt-settings{display:grid;gap:22px;width:100%;max-width:640px;min-width:0;grid-template-columns:minmax(0,1fr);overflow-wrap:anywhere;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#101828)}
.dpt-settings h3{margin:0 0 10px;font-size:14px;line-height:20px;font-weight:600}
.dpt-settings>section,.dpt-settings-panel>section{min-width:0}
.dpt-settings-panel{display:grid;gap:22px;min-width:0}
.dpt-settings-panel[hidden]{display:none}
.dpt-settings .dpt-side-section{padding:0}
.dpt-settings .dpt-side-section+.dpt-side-section{border:0;padding:0}
.dpt-settings-row{display:flex;align-items:center;justify-content:space-between;gap:16px;min-width:0;flex-wrap:wrap}
.dpt-settings-row>*{min-width:0}
.dpt-settings-row p{overflow-wrap:anywhere}
.dpt-diag{margin:8px 0 0;padding:10px 12px;max-height:220px;overflow:auto;border-radius:10px;border:1px solid var(--dpt-line);font:11px/16px var(--ds-font-family-code,ui-monospace,monospace);white-space:pre-wrap;word-break:break-word}
.dpt-files{display:grid;gap:1px;list-style:none;margin:0;padding:0}
.dpt-file{display:flex;align-items:center;gap:6px;min-width:0;height:22px;padding:0 6px;border-radius:6px;font-size:12px;line-height:18px}
.dpt-file-open{box-sizing:border-box;width:100%;border:0;background:transparent;color:inherit;font-family:inherit;text-align:left;cursor:pointer}
.dpt-file:hover{background:color-mix(in srgb,var(--dpt-accent) 6%,transparent)}
.dpt-file-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:var(--ds-font-family-code,ui-monospace,monospace);font-size:11.5px}
.dpt-file-meta{flex:none;max-width:45%;font-size:11px;color:var(--dsw-alias-label-tertiary,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-file[data-kind="presented"] .dpt-file-name{color:var(--dpt-accent,#3370ff)}
.dpt-files-more{padding:0 6px}
.dpt-files-more summary{cursor:pointer;height:22px;font-size:11px;line-height:22px;color:var(--dsw-alias-label-tertiary,#667085)}
.dpt-host .dpt-agent-dot{width:6px;height:6px;margin-top:0}
.dpt-host[data-state="ok"] .dpt-agent-dot{background:var(--dsw-alias-state-success-primary,#0f7a4f)}
.dpt-host[data-state="failed"] .dpt-agent-dot{background:var(--dsw-alias-state-error-primary,#c4321f)}
.dpt-ssh-actions{display:flex;gap:6px;padding:2px 6px 6px}
.dpt-ssh-actions .dpt-link{font-size:11px}
[data-chat-flow-kind="command"]:has([data-dpt-hidden-command]){display:none!important}
.dpt-command-error{padding:4px 2px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary,#c4321f)}
@keyframes dpt-rise{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.dpt-card,.dpt-panel,.dpt-capsule,.dpt-agent-dot,.dpt-switch,.dpt-switch-thumb,.dpt-job,.dpt-agent{animation:none!important;transition:none!important}}
`;
  // The effects restyle a few host elements only. Toggling them never touches a design token, font or
  // inherited value, so switching conversations restyles those elements and not the whole page (#17).
  const THEME_CSS = `
:root{--dpt-dur-fast:120ms;--dpt-dur-base:200ms;--dpt-ease-out:cubic-bezier(0.22,1,0.36,1);--dpt-brand:#3370ff;--dpt-brand-light:color-mix(in srgb,var(--dpt-brand) 70%,#7fd0ff)}
${DARK}{--dpt-brand:#5b8cff}
${ON} ${COMPOSER}{position:relative;box-shadow:0 10px 30px rgba(16,24,40,0.07),0 2px 6px rgba(16,24,40,0.05);transition:border-color var(--dpt-dur-base) var(--dpt-ease-out),box-shadow var(--dpt-dur-base) var(--dpt-ease-out)}
${ON_DARK} ${COMPOSER}{box-shadow:0 10px 30px rgba(0,0,0,0.45),0 2px 6px rgba(0,0,0,0.35)}
${ON} ${COMPOSER}::before{content:"";position:absolute;inset:-1px;border-radius:inherit;padding:1.5px;pointer-events:none;background:linear-gradient(115deg,var(--dpt-brand),var(--dpt-brand-light),var(--dpt-brand),var(--dpt-brand-light));background-size:300% 100%;-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;opacity:0;transition:opacity var(--dpt-dur-base) var(--dpt-ease-out)}
${ON} ${COMPOSER}:focus-within::before{opacity:1}
${ON} ${COMPOSER}::after{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;opacity:0;box-shadow:0 0 0 4px color-mix(in srgb,var(--dpt-brand) 22%,transparent),0 0 44px 10px color-mix(in srgb,var(--dpt-brand) 46%,transparent),0 14px 44px color-mix(in srgb,var(--dpt-brand) 22%,transparent);transition:opacity var(--dpt-dur-base) var(--dpt-ease-out)}
${ON}:not([data-dpt-busy]) ${COMPOSER}:focus-within{box-shadow:0 0 0 4px color-mix(in srgb,var(--dpt-brand) 10%,transparent),0 14px 38px color-mix(in srgb,var(--dpt-brand) 16%,transparent) !important}
${ON} ${COMPOSER}:hover:not(:focus-within){background-image:radial-gradient(360px circle at var(--dpt-mx,50%) var(--dpt-my,50%),color-mix(in srgb,var(--dpt-brand) 7%,transparent),transparent 70%)}
@keyframes dpt-sheen{from{background-position:0% 0}to{background-position:300% 0}}
${ON} [data-dpt-send]:not(:disabled):not([aria-disabled="true"]){background-image:linear-gradient(135deg,var(--dpt-brand-light),var(--dpt-brand)) !important;color:#fff !important;box-shadow:0 4px 14px color-mix(in srgb,var(--dpt-brand) 38%,transparent);transition:transform 160ms var(--dpt-ease-out),box-shadow 160ms var(--dpt-ease-out),filter var(--dpt-dur-fast) var(--dpt-ease-out) !important}
${ON} [data-dpt-send]:not(:disabled):not([aria-disabled="true"]):hover{transform:translateY(-1px);box-shadow:0 8px 20px color-mix(in srgb,var(--dpt-brand) 46%,transparent);filter:saturate(1.08)}
${ON} [data-dpt-send]:not(:disabled):not([aria-disabled="true"]):active{transform:translateY(0) scale(0.94);transition-duration:60ms}
${ON} ${BUBBLE}{background-image:linear-gradient(90deg,color-mix(in srgb,var(--dpt-brand) 20%,transparent),color-mix(in srgb,var(--dpt-brand) 7%,transparent)) !important;background-color:transparent !important;color:var(--dsw-alias-label-primary) !important;border-radius:18px 18px 6px 18px !important;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dpt-brand) 16%,transparent)}
// Only a bubble that arrives while the transcript is already on screen animates; a re-mount (page switch, conversation swap) tags nothing and so replays no animation.
${ON} ${BUBBLE}[data-dpt-anim]{animation:dpt-bubble-rise var(--dpt-dur-base) var(--dpt-ease-out) both}
${ON} ${BUBBLE} *{color:inherit}
@keyframes dpt-bubble-rise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
${ON} [data-chat-flow-kind="assistant-step"]{font-size:15px}
${ON} [data-chat-flow-kind="assistant-step"] :is(p,li){line-height:28px}
${ON} [data-chat-flow-kind="assistant-step"] p{margin-block:12px}
${ON} [data-chat-flow-kind="assistant-step"] pre{border-radius:14px;border:1px solid var(--dsw-alias-border-l1);box-shadow:0 1px 2px rgba(16,24,40,0.04)}
${ON} [data-chat-flow-kind="assistant-step"] blockquote{border-radius:0 10px 10px 0}
${ON} [data-row-key^="session:"][role="treeitem"]{transition:background-color var(--dpt-dur-fast) var(--dpt-ease-out),color var(--dpt-dur-fast) var(--dpt-ease-out)}
${ON} [data-row-key^="session:"][role="treeitem"]:hover{background-color:color-mix(in srgb,var(--dpt-brand) 7%,transparent)}
${ON} [data-row-key^="session:"][role="treeitem"]:hover:not(:is([aria-selected="true"],[aria-current="true"],[data-selected="true"],.ld-row-selected)){background-image:radial-gradient(160px circle at var(--dpt-mx,50%) var(--dpt-my,50%),color-mix(in srgb,var(--dpt-brand) 18%,transparent),transparent 72%)}
${ON} [data-row-key^="session:"][role="treeitem"]:is([aria-selected="true"],[aria-current="true"],[data-selected="true"],.ld-row-selected){background-image:linear-gradient(90deg,color-mix(in srgb,var(--dpt-brand) 15%,transparent),color-mix(in srgb,var(--dpt-brand) 3%,transparent));font-weight:500}
${ON}[data-dpt-busy] ${COMPOSER}::before{opacity:1;padding:2.5px;animation:dpt-sheen 1.6s linear infinite}
${ON}[data-dpt-busy] ${COMPOSER}{border-color:color-mix(in srgb,var(--dpt-brand) 55%,transparent) !important}
${ON}[data-dpt-busy] ${COMPOSER}::after{animation:dpt-glow 1.9s ease-in-out infinite}
@keyframes dpt-glow{0%,100%{opacity:.3}50%{opacity:1}}
${ON} ${COMPOSER}[data-dpt-done]{animation:dpt-done 900ms var(--dpt-ease-out) 1}
@keyframes dpt-done{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--dpt-brand) 60%,transparent)}100%{box-shadow:0 0 0 26px color-mix(in srgb,var(--dpt-brand) 0%,transparent)}}
${ON}[data-dpt-busy] [data-dpt-send]{position:relative}
${ON}[data-dpt-busy] [data-dpt-send]::after{content:"";position:absolute;inset:-4px;border-radius:50%;padding:2.5px;pointer-events:none;background:conic-gradient(from 0deg,transparent 0 40%,var(--dpt-brand-light) 70%,#fff 100%);-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask-composite:exclude;animation:dpt-spin 1.1s linear infinite}
@keyframes dpt-spin{to{transform:rotate(360deg)}}
.dpt-ripple{position:fixed;z-index:2147483000;pointer-events:none;width:20px;height:20px;margin:-10px 0 0 -10px;border-radius:50%;border:2px solid color-mix(in srgb,var(--dpt-brand,#3370ff) 75%,transparent);background:radial-gradient(circle,color-mix(in srgb,var(--dpt-brand,#3370ff) 45%,transparent),color-mix(in srgb,var(--dpt-brand,#3370ff) 12%,transparent) 60%,transparent 72%);animation:dpt-ripple 650ms cubic-bezier(.22,1,.36,1) forwards}
@keyframes dpt-ripple{0%{transform:scale(.3);opacity:1}100%{transform:scale(7);opacity:0}}
.dpt-fx{position:fixed;left:0;top:0;z-index:2147482000;pointer-events:none;-webkit-app-region:initial!important}
@keyframes dpt-card-fade{from{opacity:0}to{opacity:1}}
.dpt-cc[data-family]{animation-name:dpt-card-fade}
.dpt-cc{--cc-surface:var(--dsw-static-neutral-50,#f8f9fb);--cc-raised:var(--dsw-alias-bg-base,#fff);--cc-line:var(--dsw-alias-border-l1,#e6e9ef);--cc-ink:var(--dsw-alias-label-primary,#101828);--cc-ink-2:var(--dsw-alias-label-secondary,#4a5565);--cc-ink-3:var(--dsw-alias-label-tertiary,#667085);--cc-track:color-mix(in srgb,var(--cc-ink) 8%,transparent);--cc-s1:#2a78d6;--cc-s2:#eb6834;--cc-s3:#1baf7a;--cc-s4:#eda100;--cc-s5:#e87ba4;--cc-good:#0ca30c;--cc-warn:#fab219;--cc-bad:#d03b3b;--cc-accent:var(--cc-s1);position:relative;box-sizing:border-box;width:100%;border:.5px solid var(--dsw-alias-border-l2,#d9dee7);border-radius:14px;background:var(--cc-surface);color:var(--cc-ink);font-size:13px;line-height:20px;overflow:hidden;animation:dpt-rise 220ms var(--dpt-ease,cubic-bezier(.22,1,.36,1)) both}
${DARK} .dpt-cc{--cc-surface:var(--dsw-static-neutral-850,#1b1f27);--cc-raised:color-mix(in srgb,#fff 4%,var(--cc-surface));--cc-track:color-mix(in srgb,#fff 10%,transparent);--cc-s1:#3987e5;--cc-s2:#d95926;--cc-s3:#199e70;--cc-s4:#c98500;--cc-s5:#d55181}
.dpt-cc[data-tone="success"]{--cc-accent:var(--cc-good)}.dpt-cc[data-tone="warn"]{--cc-accent:var(--cc-warn)}.dpt-cc[data-tone="danger"]{--cc-accent:var(--cc-bad)}
.dpt-cc::before{content:"";position:absolute;inset:0 0 auto;height:2px;background:linear-gradient(90deg,var(--cc-accent),transparent);opacity:.85}
.dpt-cc-head{display:flex;align-items:flex-start;gap:10px;padding:12px 14px 4px}
.dpt-cc-icon{flex:none;display:grid;place-items:center;width:30px;height:30px;border-radius:9px;background:color-mix(in srgb,var(--cc-accent) 13%,transparent);color:var(--cc-accent)}
.dpt-cc-titles{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;padding-top:1px}
.dpt-cc-title{font-size:14px;font-weight:600;line-height:20px;letter-spacing:-.005em;overflow-wrap:anywhere}
.dpt-cc-sub{font-size:12px;line-height:17px;color:var(--cc-ink-3);overflow-wrap:anywhere}
.dpt-cc-pill{flex:none;display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:999px;background:var(--cc-track);color:var(--cc-ink-2);font-size:11px;font-weight:500}
.dpt-cc-pill::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.dpt-cc-pill[data-phase="stopping"]::before{animation:dpt-pulse 1.1s ease-in-out infinite}
.dpt-cc-pill[data-phase="stopped"]{color:var(--cc-good)}.dpt-cc-pill[data-phase="failed"]{color:var(--cc-bad)}
.dpt-side-buttons{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
.dpt-transfer{margin:8px 0 12px;font-size:13px;overflow-wrap:anywhere}.dpt-transfer summary{cursor:pointer;padding:5px 0}.dpt-transfer label{display:flex;gap:6px;align-items:center;padding:5px 0}.dpt-transfer input[type=file]{max-width:100%}.dpt-transfer ul{padding-inline-start:22px;max-height:240px;overflow:auto}.dpt-transfer .dpt-cc-actions{margin:8px 0;flex-wrap:wrap}.dpt-transfer p{margin:4px 0}
.dpt-mc{font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary,inherit);overflow-wrap:anywhere;min-width:0;display:flex;flex-direction:column;gap:7px;outline:none}
.dpt-mc-dialog{position:fixed;z-index:1000;max-width:calc(100vw - 16px);width:350px;max-height:70vh;overflow:auto;padding:14px}
.dpt-mc-line,.dpt-mc-switch,.dpt-mc label{display:flex;align-items:center;gap:7px;justify-content:space-between;min-width:0}
.dpt-mc .dpt-mc-switch{border:none;background:transparent;color:inherit;text-align:left;cursor:pointer;padding:4px 0;width:100%;font:inherit}
.dpt-mc .dpt-mc-switch span+span,.dpt-mc-muted,.dpt-mc small{font-size:12px;color:var(--dsw-alias-label-secondary,#808894)}
.dpt-mc p,.dpt-mc ul{margin:0}.dpt-mc ul{padding-inline-start:18px}.dpt-mc [role=alert]{color:var(--dsw-alias-label-error,#c04738)}
.dpt-mc-buttons,.dpt-mc-options{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.dpt-mc-options button{flex:1;cursor:pointer;min-width:76px;background:var(--dsw-alias-fill-tertiary,rgba(100,116,139,.08));border-radius:7px;border:1px solid transparent;color:inherit;min-height:28px;font:inherit;font-size:12px}
.dpt-mc-options [aria-pressed=true]{border-color:var(--dpt-accent,#5281da);background:rgba(82,129,218,.1)}
.dpt-mc input[type=search],.dpt-mc textarea,.dpt-mc select{box-sizing:border-box;padding:6px 8px;border-radius:7px;background:transparent;color:inherit;font:inherit;min-width:0;border:1px solid var(--dsw-alias-border-secondary,rgba(110,120,140,.3))}
.dpt-mc textarea{width:100%;resize:vertical;margin:6px 0}.dpt-mc-models{max-height:290px;overflow:auto}
.dpt-mc-models label{justify-content:flex-start;cursor:pointer;padding:4px 2px}.dpt-mc-models label>span{flex:1;min-width:0;overflow-wrap:anywhere}.dpt-mc input{accent-color:var(--dpt-accent,#5281da)}
.dpt-mc .dpt-mc-label{font-weight:600;margin:6px 0 3px;color:var(--dsw-alias-label-secondary,inherit)}
.dpt-mc-work{border-top:1px solid var(--dsw-alias-border-secondary,rgba(110,120,140,.25));padding:8px 0;display:grid;gap:5px}
.dpt-mc-state{font-size:12px;flex-shrink:0;color:var(--dpt-accent,#5281da)}.dpt-mc summary{cursor:pointer}.dpt-mc :disabled{opacity:.6;cursor:default}
.dpt-virtual{display:flex;flex-direction:column;gap:6px;margin-top:8px;padding:10px 12px;border:.5px solid var(--dpt-line,#e3e7ee);border-radius:10px;background:var(--dsw-static-neutral-50,#f8f9fb)}
${DARK} .dpt-virtual{background:var(--dsw-static-neutral-850,#1b1f27)}
.dpt-virtual-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dpt-virtual-title{font-size:13px;font-weight:600}
@keyframes dpt-spin-pulse{from{opacity:.35}to{opacity:1}}
.dpt-virtual-error{margin:0;font-size:12px;color:#d03b3b;overflow-wrap:anywhere}
.dpt-side-buttons .dpt-btn{flex:1 1 auto}
.dpt-side-section[data-compact]{padding-bottom:9px}
.dpt-side-section[data-compact]>.dpt-side-label{margin-bottom:0}
.dpt-side-tail{display:inline-flex;align-items:baseline;gap:10px;min-width:0}
.dpt-side-label .dpt-link{font-size:11px;font-weight:500;line-height:18px}
.dpt-side-label .dpt-link:disabled{opacity:.5;cursor:default}
.dpt-side-hint[data-tone="ok"]{color:var(--dsw-alias-state-success-primary,#0f7a4f)}
.dpt-side-creative>.dpt-side-label{align-items:center}
.dpt-side-creative>.dpt-side-label>span[title]{cursor:help}
.dpt-virtual{gap:8px;margin-top:6px;padding:9px 10px}
.dpt-virtual-head{justify-content:flex-start}
.dpt-virtual-title{flex:1;min-width:0;font-size:12.5px;cursor:help;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-virtual-dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-label-tertiary,#98a2b3);opacity:.6}
.dpt-virtual-dot[data-state="running"]{background:#0ca30c;opacity:1;box-shadow:0 0 0 3px color-mix(in srgb,#0ca30c 18%,transparent)}
.dpt-virtual-dot[data-state="failed"]{background:#d03b3b;opacity:1}
.dpt-virtual-dot:is([data-state="preparing"],[data-state="installing"],[data-state="adding package"],[data-state="starting"],[data-state="restarting"],[data-state="stopping"]){background:var(--dpt-accent,#3370ff);opacity:1;animation:dpt-spin-pulse 1s ease-in-out infinite alternate}
.dpt-virtual .dpt-side-note{margin:0}
.dpt-virtual .dpt-side-buttons{margin-top:0}
.dpt-pv-polish{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dpt-pv-polish .dpt-seg{height:28px}
.dpt-pv-polishing{display:flex;align-items:center;gap:8px;margin:0;font-size:12px;color:var(--cc-ink-2)}
.dpt-pv-spinner{width:12px;height:12px;border-radius:50%;border:1.5px solid color-mix(in srgb,var(--cc-s1) 30%,transparent);border-top-color:var(--cc-s1);animation:dpt-spin .8s linear infinite}
.dpt-pv-editor[data-polishing] .dpt-pv-textarea{opacity:.65}
.dpt-pv-review{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:10px;border:.5px solid color-mix(in srgb,var(--cc-s1) 35%,var(--cc-line));background:color-mix(in srgb,var(--cc-s1) 4%,var(--cc-raised))}
.dpt-pv-review-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.dpt-pv-review-title{font-size:12.5px;font-weight:600}
.dpt-pv-review .dpt-pv-item{grid-template-columns:34px minmax(0,1fr) auto}
.dpt-pv-note{font-size:11.5px;line-height:16px;color:var(--cc-ink-3)}
.dpt-pv-take{flex:none;align-self:center}
.dpt-pv-take .dpt-seg-btn{padding:0 8px;font-size:11.5px}
.dpt-cc-pill[data-phase="archived"]{background:transparent;color:var(--cc-ink-3);padding:0}
.dpt-cc-pill[data-phase="archived"]::before{display:none}
.dpt-cc-pill[data-phase="question"]{color:var(--cc-s1);background:color-mix(in srgb,var(--cc-s1) 10%,transparent)}
.dpt-cc-pill[data-phase="question"]::before{animation:dpt-pulse 1.6s ease-in-out infinite}
.dpt-cc[data-archived]{background:transparent;border-style:dashed;border-color:var(--cc-line);animation:none}
.dpt-cc[data-archived]::before{opacity:.35}
.dpt-cc[data-archived] .dpt-cc-icon{background:var(--cc-track);color:var(--cc-ink-3)}
.dpt-cc[data-archived] .dpt-cc-option:not([aria-checked="true"]){opacity:.45}
.dpt-cc[data-archived] :is(.dpt-cc-option,.dpt-cc-input){cursor:default}
.dpt-cc-stub{align-self:flex-start;grid-column:1/-1;display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border:.5px dashed var(--cc-line,#e3e7ee);border-radius:999px;background:transparent;color:var(--dsw-alias-label-tertiary,#667085);font:inherit;font-size:11.5px;cursor:pointer}
.dpt-cc-stub:hover{color:var(--dsw-alias-label-primary,#101828)}
.dpt-cc-stub::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.5}
.dpt-cc-stub-open{grid-column:1/-1;display:flex;flex-direction:column;gap:6px}
.dpt-cq{--cc-accent:var(--cc-s1)}
.dpt-cq .dpt-cq-icon{background:color-mix(in srgb,var(--cc-accent) 12%,transparent);color:var(--cc-accent)}
.dpt-cq-kicker,.dpt-cc-kicker{font-size:11px;line-height:15px;font-weight:600;letter-spacing:.04em;color:var(--cc-accent)}
.dpt-cc[data-archived] .dpt-cc-kicker{color:var(--cc-ink-3)}
.dpt-cq[data-answered] .dpt-cq-kicker,.dpt-cq[data-archived] .dpt-cq-kicker{color:var(--cc-ink-3)}
.dpt-cq-list{margin:0;padding:6px 14px 12px;list-style:none;display:flex;flex-direction:column;gap:14px}
.dpt-cq-item{display:flex;flex-direction:column;gap:8px}
.dpt-cq-prompt{margin:0;display:flex;align-items:baseline;gap:8px;font-size:13px;line-height:20px;font-weight:500}
.dpt-cq-num{flex:none;display:inline-grid;place-items:center;width:18px;height:18px;border-radius:50%;background:var(--cc-track);color:var(--cc-ink-2);font-size:11px;font-weight:600;font-variant-numeric:tabular-nums}
.dpt-cq-optional{font-size:11px;font-weight:400;color:var(--cc-ink-3)}
.dpt-cq-text{box-sizing:border-box;width:100%;min-height:52px;padding:8px 10px;border-radius:8px;border:.5px solid var(--dsw-alias-border-l3,#c9d0db);background:var(--cc-raised);color:var(--cc-ink);font:inherit;font-size:13px;line-height:19px;resize:vertical}
.dpt-cq-text:focus{outline:2px solid color-mix(in srgb,var(--cc-s1) 55%,transparent);outline-offset:0;border-color:var(--cc-s1)}
.dpt-cq-answer{margin:0;padding-left:26px;font-size:13px;line-height:20px;color:var(--cc-ink-2);white-space:pre-wrap;overflow-wrap:anywhere}
.dpt-cq .dpt-cc-tags{padding-left:26px}
.dpt-tb-manage>summary,.dpt-skills>summary{cursor:pointer}
.dpt-tb-manage>summary{font-size:12px;padding:4px 8px}
.dpt-cc[data-readonly] .dpt-cc-body{padding-bottom:10px}
.dpt-tb{--cc-accent:var(--cc-s3)}
.dpt-cc.dpt-tb>details>summary{padding:8px 14px;cursor:pointer;color:var(--cc-ink-2);border-top:1px solid var(--cc-line)}
.dpt-tb-body{display:flex;flex-direction:column;gap:10px;padding:6px 14px 10px}
.dpt-tb-group{display:flex;flex-direction:column;gap:4px}
.dpt-tb-group-label{font-size:11px;line-height:15px;font-weight:600;letter-spacing:.04em;color:var(--cc-ink-3)}
.dpt-tb-items{display:flex;flex-direction:column;gap:2px;margin:0;padding:0;list-style:none}
.dpt-tb-item{display:grid;grid-template-columns:28px minmax(0,1fr) auto;align-items:baseline;column-gap:8px;padding:5px 8px;border-radius:8px;background:var(--cc-raised)}
.dpt-tb-item[data-check]{grid-template-columns:16px 28px minmax(0,1fr) auto}
.dpt-tb-id{font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--cc-ink-3)}
.dpt-tb-main{display:flex;flex-direction:column;gap:1px;min-width:0}
.dpt-tb-text{overflow-wrap:anywhere}
.dpt-tb-item[data-status="done"] .dpt-tb-text{color:var(--cc-ink-3);text-decoration:line-through;text-decoration-color:color-mix(in srgb,var(--cc-ink-3) 60%,transparent)}
.dpt-tb-quote{font-size:11.5px;line-height:16px;color:var(--cc-ink-3);overflow-wrap:anywhere}
.dpt-tb-basis{font-size:11px;line-height:18px;padding:0 6px;border-radius:999px;background:var(--cc-track);color:var(--cc-ink-2);white-space:nowrap}
.dpt-tb-tools{display:flex;flex-wrap:wrap;gap:12px;padding-top:2px}
.dpt-tb .dpt-pv-link[data-danger]:hover{color:var(--cc-bad)}
.dpt-tb-edit{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.dpt-tb-edit .dpt-cc-input{flex:1;min-width:140px}
.dpt-tb-select{flex:0 0 auto!important;min-width:0!important}
.dpt-tb-msgs{display:flex;flex-direction:column;gap:6px;margin:2px 0 0;padding:8px 0 0;border-top:.5px solid var(--cc-line);list-style:none}
.dpt-tb-msg{display:flex;flex-direction:column;gap:4px}
.dpt-tb-msg-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:12px;color:var(--cc-ink-2)}
.dpt-tb-msg-cover{color:var(--cc-ink-3);font-variant-numeric:tabular-nums}
.dpt-tb-unfiled{display:flex;flex-wrap:wrap;gap:4px 6px;align-items:baseline}
.dpt-tb-unfiled-label{font-size:11px;font-weight:600;color:color-mix(in srgb,var(--cc-warn) 60%,var(--cc-ink))}
.dpt-tb-frag{font-size:12px;line-height:18px;padding:0 6px;border-radius:6px;background:color-mix(in srgb,var(--cc-warn) 12%,transparent);overflow-wrap:anywhere}
.dpt-tb-status{padding:0 14px}
.dpt-tb[data-compact]{margin-top:6px;animation:none}
@keyframes dpt-pulse{50%{opacity:.25}}
.dpt-cc-body{display:flex;flex-direction:column;gap:12px;padding:8px 14px 12px}
.dpt-cc-cap{display:flex;justify-content:space-between;gap:8px;margin:0 0 6px;font-size:11.5px;line-height:16px;color:var(--cc-ink-3)}
.dpt-cc-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(104px,1fr));gap:8px}
.dpt-cc-stat{display:flex;flex-direction:column;gap:2px;min-width:0;padding:10px 12px;border-radius:10px;background:var(--cc-raised);border:.5px solid var(--cc-line);box-shadow:inset 2px 0 0 var(--cc-tone,transparent)}
.dpt-cc-stat[data-tone="success"]{--cc-tone:var(--cc-good)}.dpt-cc-stat[data-tone="warn"]{--cc-tone:var(--cc-warn)}.dpt-cc-stat[data-tone="danger"]{--cc-tone:var(--cc-bad)}
.dpt-cc-stat-label{font-size:11.5px;line-height:16px;color:var(--cc-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-cc-stat-value{font-size:20px;line-height:26px;font-weight:600;letter-spacing:-.01em;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.dpt-cc-stat-foot{display:flex;flex-wrap:wrap;gap:6px;align-items:baseline;font-size:11.5px;line-height:16px;color:var(--cc-ink-3)}
.dpt-cc-delta{font-weight:500;color:var(--cc-ink-2)}
.dpt-cc-delta[data-tone="success"]{color:var(--cc-good)}.dpt-cc-delta[data-tone="danger"]{color:var(--cc-bad)}
.dpt-cc-rows{display:grid;grid-template-columns:minmax(64px,max-content) 1fr;gap:4px 14px;margin:0}
.dpt-cc-rows>dt{color:var(--cc-ink-3);font-size:12.5px}.dpt-cc-rows>dd{margin:0;min-width:0;overflow-wrap:anywhere;font-size:12.5px}
.dpt-cc-meter+.dpt-cc-meter{margin-top:8px}
.dpt-cc-meter-head{display:flex;justify-content:space-between;gap:8px;font-size:12px;line-height:18px;margin-bottom:4px}
.dpt-cc-meter-head>span:last-child{color:var(--cc-ink-2);font-variant-numeric:tabular-nums}
.dpt-cc-track{position:relative;height:6px;border-radius:999px;background:var(--cc-track);overflow:hidden}
.dpt-cc-fill{position:absolute;inset:0 auto 0 0;border-radius:inherit;background:var(--cc-fill,var(--cc-s1));transform-origin:left;animation:dpt-grow 520ms var(--dpt-ease,ease) both}
.dpt-cc [data-tone="success"]{--cc-fill:var(--cc-good)}.dpt-cc [data-tone="warn"]{--cc-fill:var(--cc-warn)}.dpt-cc [data-tone="danger"]{--cc-fill:var(--cc-bad)}.dpt-cc [data-tone="neutral"]{--cc-fill:color-mix(in srgb,var(--cc-ink) 38%,transparent)}
@keyframes dpt-grow{from{transform:scaleX(0)}}
.dpt-cc-bars{display:grid;grid-template-columns:minmax(56px,max-content) 1fr max-content;gap:6px 10px;align-items:center;margin:0;padding:0;list-style:none}
.dpt-cc-bars>li{display:contents}
.dpt-cc-bar-label{font-size:12px;color:var(--cc-ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:160px}
.dpt-cc-bar-track{position:relative;height:14px}
.dpt-cc-bar{position:absolute;inset:0 auto 0 0;min-width:3px;border-radius:2px 4px 4px 2px;background:var(--cc-fill,var(--cc-s1));transform-origin:left;animation:dpt-grow 520ms var(--dpt-ease,ease) both;transition:filter 120ms}
.dpt-cc-bars>li:hover .dpt-cc-bar{filter:brightness(1.12)}
.dpt-cc-bars>li:hover .dpt-cc-bar-label{color:var(--cc-ink)}
.dpt-cc-bar-value{font-size:12px;color:var(--cc-ink);font-variant-numeric:tabular-nums;text-align:right}
.dpt-cc-chart{position:relative}
.dpt-cc-chart svg{display:block;width:100%;height:96px;overflow:visible}
.dpt-cc-grid{stroke:var(--cc-line);stroke-width:1;vector-effect:non-scaling-stroke}
.dpt-cc-line{fill:none;stroke:var(--cc-s1);stroke-width:2;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}
.dpt-cc-area{fill:var(--cc-s1);opacity:.1}
.dpt-cc-cross{stroke:var(--cc-ink-3);stroke-width:1;stroke-dasharray:2 3;vector-effect:non-scaling-stroke}
.dpt-cc-dot{position:absolute;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;background:var(--cc-s1);box-shadow:0 0 0 2px var(--cc-surface);pointer-events:none}
.dpt-cc-axis{display:flex;justify-content:space-between;margin-top:4px;font-size:11px;line-height:14px;color:var(--cc-ink-3)}
.dpt-cc-tip{position:absolute;z-index:2;transform:translate(-50%,calc(-100% - 10px));padding:4px 8px;border-radius:6px;background:var(--cc-ink);color:var(--cc-surface);font-size:11.5px;line-height:16px;white-space:nowrap;pointer-events:none;box-shadow:0 4px 14px rgba(0,0,0,.18)}
.dpt-cc-donut{display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.dpt-cc-donut svg{flex:none;width:104px;height:104px}
.dpt-cc-seg{fill:none;stroke-width:14;transition:stroke-width 140ms var(--dpt-ease,ease),opacity 140ms}
.dpt-cc-donut[data-hover] .dpt-cc-seg{opacity:.35}.dpt-cc-donut .dpt-cc-seg[data-on]{opacity:1;stroke-width:17}
.dpt-cc-total{font-size:16px;font-weight:600;fill:var(--cc-ink)}.dpt-cc-total-sub{font-size:9px;fill:var(--cc-ink-3)}
.dpt-cc-legend{flex:1;min-width:150px;display:flex;flex-direction:column;gap:3px;margin:0;padding:0;list-style:none}
.dpt-cc-legend>li{display:grid;grid-template-columns:10px 1fr max-content max-content;gap:8px;align-items:center;padding:2px 6px;margin:0 -6px;border-radius:6px;font-size:12px;cursor:default}
.dpt-cc-legend>li[data-on]{background:var(--cc-track)}
.dpt-cc-swatch{width:10px;height:10px;border-radius:3px}
.dpt-cc-legend .dpt-cc-pct{min-width:38px;text-align:right;color:var(--cc-ink-3);font-variant-numeric:tabular-nums}
.dpt-cc-steps{margin:0;padding:0;list-style:none;display:flex;flex-direction:column}
.dpt-cc-step{position:relative;display:grid;grid-template-columns:18px 1fr;gap:10px;padding-bottom:10px}
.dpt-cc-step:last-child{padding-bottom:0}
.dpt-cc-step:not(:last-child)::after{content:"";position:absolute;left:8.5px;top:20px;bottom:2px;width:1px;background:var(--cc-line)}
.dpt-cc-step[data-state="done"]:not(:last-child)::after{background:color-mix(in srgb,var(--cc-good) 45%,var(--cc-line))}
.dpt-cc-mark{display:grid;place-items:center;width:18px;height:18px;margin-top:1px;border-radius:50%;box-sizing:border-box;border:1.5px dashed color-mix(in srgb,var(--cc-ink-3) 70%,transparent);color:#fff}
:is([data-state="done"],[data-state="failed"],[data-state="active"])>.dpt-cc-mark{border-style:solid}
[data-state="done"]>.dpt-cc-mark{border-color:var(--cc-good);background:var(--cc-good)}
[data-state="failed"]>.dpt-cc-mark{border-color:var(--cc-bad);background:var(--cc-bad)}
[data-state="active"]>.dpt-cc-mark{border-color:var(--cc-s1);box-shadow:0 0 0 3px color-mix(in srgb,var(--cc-s1) 18%,transparent)}
[data-state="active"]>.dpt-cc-mark::after{content:"";width:6px;height:6px;border-radius:50%;background:var(--cc-s1);animation:dpt-pulse 1.4s ease-in-out infinite}
.dpt-cc-step-text{display:flex;flex-wrap:wrap;gap:2px 8px;align-items:baseline;min-width:0}
.dpt-cc-step-label{font-size:12.5px}[data-state="todo"] .dpt-cc-step-label{color:var(--cc-ink-2)}[data-state="active"] .dpt-cc-step-label{font-weight:600}
.dpt-cc-step-value{font-size:11.5px;color:var(--cc-ink-3)}
.dpt-cc-table-wrap{overflow-x:auto;border:.5px solid var(--cc-line);border-radius:10px;background:var(--cc-raised)}
.dpt-cc-table{width:100%;border-collapse:collapse;font-size:12.5px;line-height:18px}
.dpt-cc-table th{text-align:left;font-weight:500;font-size:11.5px;color:var(--cc-ink-3);padding:7px 10px;border-bottom:.5px solid var(--cc-line);white-space:nowrap}
.dpt-cc-table td{padding:7px 10px;border-bottom:.5px solid var(--cc-line);font-variant-numeric:tabular-nums}
.dpt-cc-table tr:last-child td{border-bottom:0}.dpt-cc-table tbody tr:hover td{background:var(--cc-track)}
.dpt-cc-table td:first-child{font-weight:500}
.dpt-cc-tags{display:flex;flex-wrap:wrap;gap:6px}
.dpt-cc-tag{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 9px;border-radius:999px;border:.5px solid var(--cc-line);background:var(--cc-raised);font-size:11.5px;color:var(--cc-ink-2)}
.dpt-cc-tag[data-tone]::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--cc-fill)}
.dpt-cc-text{margin:0;font-size:13px;line-height:20px;color:var(--cc-ink-2)}
.dpt-cc-callout{--cc-fill:var(--cc-s1);display:grid;grid-template-columns:16px 1fr;gap:9px;align-items:start;padding:9px 12px;border-radius:10px;background:color-mix(in srgb,var(--cc-fill) 10%,transparent);border:.5px solid color-mix(in srgb,var(--cc-fill) 28%,transparent);font-size:12.5px;line-height:19px}
.dpt-cc-callout>svg{margin-top:2px;color:var(--cc-fill)}
.dpt-cc-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:8px 14px 10px;border-top:.5px solid var(--cc-line);font-size:11.5px;line-height:16px;color:var(--cc-ink-3)}
.dpt-direct{box-sizing:border-box;margin:0;padding:6px 14px 10px;font-size:12px;line-height:16px;color:var(--dsw-alias-label-tertiary,#667085);overflow-wrap:anywhere}
.dpt-cc-note{flex:1;min-width:140px;margin:0;overflow-wrap:anywhere}
.dpt-cc-actions{display:flex;gap:6px;margin-left:auto}
.dpt-cc-btn{height:28px;padding:0 12px;border-radius:8px;border:.5px solid var(--dsw-alias-border-l3,#c9d0db);background:var(--cc-raised);color:var(--cc-ink);font:inherit;font-size:12px;font-weight:500;cursor:pointer;transition:background-color 120ms var(--dpt-ease,ease),opacity 120ms}
.dpt-cc-btn:hover:not(:disabled){background:var(--cc-track)}
.dpt-cc-btn[data-primary]{border-color:transparent;background:var(--cc-ink);color:var(--cc-surface)}
.dpt-cc-btn[data-primary]:hover:not(:disabled){background:color-mix(in srgb,var(--cc-ink) 86%,var(--cc-surface))}
.dpt-cc-btn[data-ghost]{border-color:transparent;background:transparent;color:var(--cc-ink-3)}
.dpt-cc-btn:disabled{opacity:.5;cursor:default}
.dpt-cc-btn:focus-visible{outline:2px solid var(--cc-s1);outline-offset:1px}
.dpt-cc-close{flex:none;display:grid;place-items:center;width:26px;height:26px;margin:-2px -6px 0 0;padding:0;border:0;border-radius:7px;background:transparent;color:var(--cc-ink-3);cursor:pointer;opacity:.7;transition:opacity 120ms,background-color 120ms}
.dpt-cc:hover .dpt-cc-close,.dpt-cc-close:focus-visible{opacity:1}.dpt-cc-close:hover:not(:disabled){background:var(--cc-track);color:var(--cc-ink)}.dpt-cc-close:focus-visible{outline:2px solid var(--cc-s1);outline-offset:1px}.dpt-cc-close:disabled{cursor:default}
.dpt-cc-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px}
.dpt-cc-option{display:flex;align-items:flex-start;gap:9px;min-width:0;padding:9px 11px;border-radius:10px;border:.5px solid var(--cc-line);background:var(--cc-raised);color:var(--cc-ink);font:inherit;text-align:left;cursor:pointer;transition:border-color 120ms,background-color 120ms,box-shadow 120ms}
.dpt-cc-option:hover:not(:disabled){border-color:color-mix(in srgb,var(--cc-s1) 45%,var(--cc-line))}
.dpt-cc-option[aria-checked="true"]{border-color:var(--cc-s1);background:color-mix(in srgb,var(--cc-s1) 8%,var(--cc-raised));box-shadow:0 0 0 1px var(--cc-s1) inset}
.dpt-cc-option:disabled{cursor:default;opacity:.7}
.dpt-cc-option:focus-visible{outline:2px solid var(--cc-s1);outline-offset:1px}
.dpt-cc-option-mark{flex:none;width:14px;height:14px;margin-top:3px;box-sizing:border-box;border-radius:50%;border:1.5px solid var(--cc-ink-3);display:grid;place-items:center}
.dpt-cc-option[data-multiple] .dpt-cc-option-mark{border-radius:4px}
.dpt-cc-option[aria-checked="true"] .dpt-cc-option-mark{border-color:var(--cc-s1);background:var(--cc-s1);box-shadow:inset 0 0 0 2px var(--cc-raised)}
.dpt-cc-option[data-multiple][aria-checked="true"] .dpt-cc-option-mark{box-shadow:none;background:var(--cc-s1) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='m3.5 8.3 3 3 6-6.3' fill='none' stroke='white' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/10px no-repeat}
.dpt-cc-option-text{display:flex;flex-direction:column;min-width:0}
.dpt-cc-option-label{font-size:12.5px;line-height:18px;font-weight:500;overflow-wrap:anywhere}
.dpt-cc-option-hint{font-size:11.5px;line-height:16px;color:var(--cc-ink-3)}
.dpt-cc-field{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dpt-cc-field>label{font-size:12.5px;color:var(--cc-ink-2)}
.dpt-cc-input-wrap{display:inline-flex;align-items:center;gap:6px}
.dpt-cc-input{height:30px;box-sizing:border-box;padding:0 10px;border-radius:8px;border:.5px solid var(--dsw-alias-border-l3,#c9d0db);background:var(--cc-raised);color:var(--cc-ink);font:inherit;font-size:13px;font-variant-numeric:tabular-nums;color-scheme:light dark}
.dpt-cc-input:focus{outline:2px solid color-mix(in srgb,var(--cc-s1) 60%,transparent);outline-offset:0;border-color:var(--cc-s1)}
.dpt-cc-input:disabled{opacity:.6}
.dpt-cc-input-unit{font-size:12px;color:var(--cc-ink-3)}
.dpt-cc-btn[data-danger]{color:var(--cc-bad);border-color:color-mix(in srgb,var(--cc-bad) 40%,transparent)}
.dpt-cc-btn[data-danger]:hover:not(:disabled){background:color-mix(in srgb,var(--cc-bad) 10%,transparent)}
.dpt-tb .dpt-cc-btn[data-danger],.dpt-tb .dpt-cc-btn[data-danger]:hover:not(:disabled){background:#fff;color:#bc302b;border-color:#efaaa6}
.dpt-tb .dpt-cc-btn[data-danger]:hover:not(:disabled){border-color:currentColor}
.dpt-cc-actions{flex-wrap:wrap;justify-content:flex-end}
.dpt-cards{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px;box-sizing:border-box;width:100%;margin:4px 0 6px;container-type:inline-size}
.dpt-cards>.dpt-cc{grid-column:span 6;display:flex;flex-direction:column}
.dpt-cards>.dpt-cc[data-size="half"]{grid-column:span 3}
.dpt-cards>.dpt-cc[data-size="third"]{grid-column:span 2}
.dpt-cc>.dpt-cc-body{flex:1}
.dpt-cc[data-size="third"] .dpt-cc-stats{grid-template-columns:repeat(auto-fit,minmax(76px,1fr));gap:6px}
.dpt-cc[data-size="third"] .dpt-cc-stat{padding:8px 10px}
.dpt-cc[data-size="third"] .dpt-cc-stat-value{font-size:18px;line-height:24px}
@container (max-width:620px){.dpt-cards>.dpt-cc[data-size="third"]{grid-column:span 3}}
@container (max-width:579px){.dpt-cards>.dpt-cc[data-size]{grid-column:span 6}}
.dpt-pv{--cc-surface:var(--dsw-static-neutral-50,#f8f9fb);--cc-raised:var(--dsw-alias-bg-base,#fff);--cc-line:var(--dsw-alias-border-l1,#e6e9ef);--cc-ink:var(--dsw-alias-label-primary,#101828);--cc-ink-2:var(--dsw-alias-label-secondary,#4a5565);--cc-ink-3:var(--dsw-alias-label-tertiary,#667085);--cc-track:color-mix(in srgb,var(--cc-ink) 7%,transparent);--cc-s1:#2a78d6;--cc-good:#0ca30c;--cc-warn:#c98500;--cc-bad:#d03b3b;box-sizing:border-box;width:100%;align-self:stretch;flex:1 1 auto;min-height:0;overflow:auto;max-width:920px;margin:0 auto;padding:20px 20px 40px;color:var(--cc-ink);font-size:13px;line-height:20px;container-type:inline-size;isolation:isolate}
${DARK} .dpt-pv{--cc-surface:var(--dsw-static-neutral-850,#1b1f27);--cc-raised:color-mix(in srgb,#fff 4%,var(--cc-surface));--cc-track:color-mix(in srgb,#fff 9%,transparent);--cc-s1:#3987e5}
.dpt-pv-head{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap}
.dpt-pv-title{margin:0;font-size:18px;line-height:26px;font-weight:600;letter-spacing:-.01em}
.dpt-pv-sub{margin:2px 0 0;font-size:12px;color:var(--cc-ink-3);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.dpt-pv-intro{margin:10px 0 0;max-width:640px;font-size:12.5px;line-height:19px;color:var(--cc-ink-2)}
.dpt-pv-warn{margin:10px 0 0;font-size:12px;color:var(--cc-warn)}
.dpt-pv-group{margin-top:22px;display:flex;flex-direction:column;gap:10px}
.dpt-pv-tally{font-weight:400;color:var(--cc-ink-3);font-variant-numeric:tabular-nums}
.dpt-pv-cats{display:flex;flex-wrap:wrap;gap:6px}
.dpt-pv-cat{height:24px;padding:0 10px;border-radius:999px;border:.5px solid var(--cc-line);background:var(--cc-raised);color:var(--cc-ink-2);font:inherit;font-size:11.5px;cursor:pointer}
.dpt-pv-cat[aria-checked="true"]{border-color:var(--cc-s1);color:var(--cc-ink);box-shadow:0 0 0 .5px var(--cc-s1) inset}
.dpt-pv-cat:focus-visible{outline:2px solid var(--cc-s1);outline-offset:1px}
.dpt-pv-group-title{display:flex;align-items:center;gap:8px;margin:0;font-size:12px;font-weight:600;letter-spacing:.02em;color:var(--cc-ink-2)}
.dpt-pv-count{display:inline-grid;place-items:center;min-width:18px;height:18px;padding:0 5px;box-sizing:border-box;border-radius:999px;background:var(--cc-s1);color:#fff;font-size:11px}
.dpt-pv-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}
@container (max-width:640px){.dpt-pv-grid{grid-template-columns:minmax(0,1fr)}}
.dpt-pv-card:not(.dpt-cc),.dpt-pv-proposal{box-sizing:border-box;display:flex;flex-direction:column;gap:10px;padding:14px 16px;border:.5px solid var(--dsw-alias-border-l2,#d9dee7);border-radius:12px;background:var(--cc-surface)}
.dpt-pv-proposal{background:var(--cc-raised);border-color:color-mix(in srgb,var(--cc-s1) 40%,var(--cc-line))}
.dpt-pv-card[data-kind="features"],.dpt-pv-card[data-kind="requirements"]{background:var(--cc-raised)}
.dpt-pv-grid>.dpt-pv-card:only-child{grid-column:1/-1}
.dpt-pv-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.dpt-pv-card-titles{display:flex;flex-direction:column;gap:1px;min-width:0}
.dpt-pv-card-title{font-size:14px;font-weight:600;line-height:20px;overflow-wrap:anywhere}
.dpt-pv-meta{font-size:11.5px;line-height:16px;color:var(--cc-ink-3)}
.dpt-pv-card-actions{display:flex;gap:12px;flex:none}
.dpt-pv-link{padding:0;border:0;background:none;color:var(--cc-ink-3);font:inherit;font-size:12px;cursor:pointer}
.dpt-pv-link:hover{color:var(--cc-ink)}
.dpt-pv-link:focus-visible,.dpt-pv-add:focus-visible,.dpt-pv-version:focus-visible{outline:2px solid var(--cc-s1);outline-offset:2px;border-radius:4px}
.dpt-pv-items{margin:0;padding:0;list-style:none;display:flex;flex-direction:column}
.dpt-pv-item{display:grid;grid-template-columns:34px minmax(0,1fr) auto;gap:8px;align-items:start;padding:6px 0;border-top:.5px solid var(--cc-line)}
.dpt-pv-item:first-child{border-top:0;padding-top:0}
.dpt-pv-item .dpt-pv-link{opacity:0;transition:opacity 120ms}
.dpt-pv-item:hover .dpt-pv-link,.dpt-pv-item .dpt-pv-link:focus-visible{opacity:1}
.dpt-pv-id{padding-top:1px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:19px;color:var(--cc-ink-3)}
.dpt-pv-id[data-new]{color:var(--cc-s1)}
.dpt-pv-item-main{display:flex;flex-direction:column;gap:4px;min-width:0}
.dpt-pv-item-text{font-size:13px;line-height:20px;overflow-wrap:anywhere}
.dpt-pv-item[data-status="superseded"] .dpt-pv-item-text,.dpt-pv-item[data-status="done"] .dpt-pv-item-text{color:var(--cc-ink-3)}
.dpt-pv-status{align-self:flex-start;padding:0 7px;border-radius:999px;background:var(--cc-track);font-size:11px;line-height:18px;color:var(--cc-ink-2)}
.dpt-pv-item[data-diff="added"]{box-shadow:inset 2px 0 0 var(--cc-good)}
.dpt-pv-item[data-diff="changed"]{box-shadow:inset 2px 0 0 var(--cc-s1)}
.dpt-pv-item[data-diff="removed"]{box-shadow:inset 2px 0 0 var(--cc-bad)}
.dpt-pv-item[data-diff] .dpt-pv-id{padding-left:8px}
.dpt-pv-item[data-diff="removed"] .dpt-pv-item-text,.dpt-pv-old{color:var(--cc-ink-3);text-decoration:line-through;text-decoration-color:color-mix(in srgb,var(--cc-bad) 60%,transparent)}
.dpt-pv-old{font-size:12px;line-height:18px}
.dpt-pv-ask{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.dpt-pv-ask .dpt-cc-input{flex:1;min-width:160px}
.dpt-pv-editor{display:flex;flex-direction:column;gap:10px}
.dpt-pv-title-input{width:100%;font-weight:600}
.dpt-pv-textarea{box-sizing:border-box;width:100%;min-height:30px;padding:5px 9px;border-radius:8px;border:.5px solid var(--dsw-alias-border-l3,#c9d0db);background:var(--cc-raised);color:var(--cc-ink);font:inherit;font-size:13px;line-height:19px;resize:vertical}
.dpt-pv-textarea:focus{outline:2px solid color-mix(in srgb,var(--cc-s1) 55%,transparent);outline-offset:0;border-color:var(--cc-s1)}
.dpt-pv-editor .dpt-pv-item .dpt-pv-link{opacity:1;font-size:15px;line-height:28px}
.dpt-pv-add{align-self:flex-start;padding:4px 0;border:0;background:none;color:var(--cc-s1);font:inherit;font-size:12.5px;cursor:pointer}
.dpt-pv-editor-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-top:8px;border-top:.5px solid var(--cc-line)}
.dpt-pv-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--cc-ink-2);cursor:pointer}
.dpt-pv-check input{accent-color:var(--cc-s1)}
.dpt-pv-history{display:flex;flex-direction:column;gap:10px}
.dpt-pv-versions{display:flex;gap:6px;flex-wrap:wrap}
.dpt-pv-version{display:inline-flex;gap:6px;align-items:baseline;height:24px;padding:0 9px;border-radius:999px;border:.5px solid var(--cc-line);background:var(--cc-raised);color:var(--cc-ink-2);font:inherit;font-size:11.5px;cursor:pointer}
.dpt-pv-version span{color:var(--cc-ink-3)}
.dpt-pv-version[aria-selected="true"]{border-color:var(--cc-s1);color:var(--cc-ink)}
.dpt-pv-empty{margin-top:20px;padding:28px 24px;border:.5px dashed var(--dsw-alias-border-l3,#c9d0db);border-radius:12px;display:flex;flex-direction:column;align-items:flex-start;gap:4px}
.dpt-pv-empty .dpt-cc-actions{margin:12px 0 0}
.dpt-pv-empty-title{margin:0;font-size:14px;font-weight:600}
.dpt-pv-empty-line{margin:0;font-size:12.5px;color:var(--cc-ink-3)}
.dpt-pv .dpt-cc-actions{margin-left:0}
.dpt-sortable{position:relative;transition:opacity 120ms}
.dpt-sortable+.dpt-sortable>.dpt-side-section{border-top:1px solid var(--dpt-line);padding-top:10px}
.dpt-sortable[data-dragging]{opacity:.45}
.dpt-sortable[data-dragging] .dpt-grip{cursor:grabbing;opacity:1}
.dpt-sortable[data-drop]::before{content:"";position:absolute;left:14px;right:14px;height:2px;border-radius:2px;background:var(--dpt-accent,#3370ff);z-index:1}
.dpt-sortable[data-drop="before"]::before{top:-1px}
.dpt-sortable[data-drop="after"]::before{bottom:-1px}
.dpt-grip{position:absolute;left:1px;top:1px;z-index:1;display:grid;place-items:center;width:12px;height:18px;padding:0;border:0;border-radius:4px;background:none;color:var(--dsw-alias-label-tertiary,#667085);cursor:grab;opacity:0;touch-action:none;transition:opacity 120ms}
.dpt-sortable+.dpt-sortable>.dpt-grip{top:11px}
.dpt-sortable:hover>.dpt-grip,.dpt-grip:focus-visible{opacity:.8}
.dpt-grip:hover{opacity:1;background:var(--dsw-alias-interactive-bg-hover,rgba(16,24,40,.05))}
.dpt-grip:active{cursor:grabbing}
.dpt-grip:focus-visible{outline:2px solid var(--dpt-accent,#3370ff);outline-offset:1px}
.dpt-cc-errors{margin:0;padding:8px 14px 10px;border-top:.5px solid var(--cc-line);font-size:12px;line-height:18px;color:var(--cc-bad);list-style:none}
.dpt-cc-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.dpt-cc[data-family="task"]{--cc-accent:var(--cc-s3)}
.dpt-cc[data-family="project"]{--cc-accent:var(--cc-s2)}
.dpt-cc[data-tone="neutral"]{--cc-accent:var(--cc-ink-3)}
.dpt-cc[data-family][data-tone="success"]{--cc-accent:var(--cc-good)}
.dpt-cc[data-family="sleep"]{--cc-accent:#8062d5}
.dpt-cc:not([data-archived]):not([data-bare]){border-color:color-mix(in srgb,var(--cc-accent) 24%,var(--cc-line));background:linear-gradient(155deg,color-mix(in srgb,var(--cc-accent) 8%,var(--cc-surface)),var(--cc-surface) 58%)}
.dpt-cc:not([data-archived])>.dpt-cc-head{padding:13px 15px 10px;background:color-mix(in srgb,var(--cc-accent) 6%,transparent);border-bottom:1px solid color-mix(in srgb,var(--cc-accent) 14%,transparent)}
.dpt-cc:not([data-archived]) .dpt-cc-option[aria-checked="true"]{box-shadow:inset 3px 0 var(--cc-accent);background:color-mix(in srgb,var(--cc-accent) 10%,var(--cc-raised))}
.dpt-cc-stat[data-tone="success"]{--tile:var(--cc-s3)}.dpt-cc-stat[data-tone="warn"]{--tile:var(--cc-warn)}.dpt-cc-stat[data-tone="danger"]{--tile:var(--cc-bad)}
.dpt-cc .dpt-cc-stat{background:color-mix(in srgb,var(--tile,var(--cc-accent)) 8%,var(--cc-raised))}
.dpt-cc .dpt-cc-stat-value{color:color-mix(in srgb,var(--tile,var(--cc-accent)) 53%,var(--cc-ink))}
.dpt-explorer,.dpt-explore-view{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;min-width:0}
.dpt-explore-tabs{display:flex;flex-wrap:wrap;gap:4px;padding:4px;border-radius:12px;background:var(--cc-track)}
.dpt-explore-tabs button,.dpt-explorer th button{appearance:none;cursor:pointer;border:none;background:none;color:var(--cc-ink-2);font:inherit}
.dpt-explore-tabs button{flex:1 1 auto;min-width:0;padding:7px 10px;border-radius:9px;overflow-wrap:anywhere}
.dpt-explore-tabs button[aria-pressed="true"]{color:var(--cc-ink);background:var(--cc-raised);box-shadow:0 1px 4px #1020501a;font-weight:600}
.dpt-explore-tabs button:hover,.dpt-explorer th button:hover{color:var(--cc-ink);text-decoration:underline}
.dpt-explore-range{display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding:10px 12px;background:var(--cc-raised);border-radius:10px;font-variant-numeric:tabular-nums}
.dpt-explore-range input{flex:1 1 95px;min-width:0;accent-color:var(--cc-accent)}
.dpt-explorer .dpt-cc-input{margin-bottom:8px;width:100%;box-sizing:border-box}
.dpt-explorer th button{padding:2px 0;text-align:left}
.dpt-skill-required{font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary,#445268);background:color-mix(in srgb,var(--dpt-accent,#3370ff) 12%,transparent);padding:2px 7px;border-radius:7px}
@media (prefers-reduced-motion:no-preference){.dpt-explore-view{animation:dpt-rise 160ms ease-out both}}
@media (pointer:coarse){.dpt-explore-tabs button,.dpt-explorer th button,.dpt-explore-range input{min-height:42px}}
button.dpt-cc-pill{border:0;font:inherit;font-size:11px;font-weight:500;cursor:pointer}
button.dpt-cc-pill:hover{color:var(--cc-ink)}
button.dpt-cc-pill:focus-visible{outline:2px solid var(--cc-s1);outline-offset:1px}
.dpt-cc-pill[data-phase="task"]{color:var(--cc-s3);background:color-mix(in srgb,var(--cc-s3) 12%,transparent)}
.dpt-tb-check{display:grid;place-items:center;align-self:center;width:15px;height:15px;padding:0;border-radius:4px;border:1.5px solid var(--cc-ink-3);background:transparent;color:#fff;cursor:pointer}
.dpt-tb-check[aria-checked="true"]{border-color:var(--cc-s3);background:var(--cc-s3)}
.dpt-tb-check:disabled{cursor:default;opacity:.6}
.dpt-tb-check:focus-visible,.dpt-tb-more:focus-visible{outline:2px solid var(--cc-s1);outline-offset:1px}
.dpt-tb-item[data-check] .dpt-tb-id{align-self:center}
.dpt-tb-tail{display:inline-flex;align-items:center;gap:4px}
.dpt-tb-more{width:22px;height:20px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--cc-ink-3);font:inherit;font-size:13px;line-height:20px;letter-spacing:1px;cursor:pointer;opacity:0;transition:opacity 120ms}
.dpt-tb-item:hover .dpt-tb-more,.dpt-tb-item:focus-within .dpt-tb-more,.dpt-tb-more[aria-expanded="true"]{opacity:1}
.dpt-tb-more:hover{background:var(--cc-track);color:var(--cc-ink)}
@media (hover:none){.dpt-tb-more{opacity:1}}
.dpt-tb-basis[data-chip="done"]{background:color-mix(in srgb,var(--cc-s3) 14%,transparent);color:var(--cc-s3)}
.dpt-tb-basis[data-chip="pending"]{background:color-mix(in srgb,var(--cc-s1) 12%,transparent);color:var(--cc-s1)}
.dpt-tb-basis[data-chip="inferred"]{background:color-mix(in srgb,var(--cc-warn) 16%,transparent);color:color-mix(in srgb,var(--cc-warn) 55%,var(--cc-ink))}
.dpt-tb-basis[data-chip="declined"]{background:var(--cc-track);color:var(--cc-ink-3)}
.dpt-tb-item[data-outcome="declined"] .dpt-tb-text{color:var(--cc-ink-3);text-decoration:line-through}
.dpt-tb-meter{display:block;height:4px;margin:6px 14px 0;border-radius:999px;background:var(--cc-track);overflow:hidden}
.dpt-tb-meter>span{display:block;height:100%;border-radius:inherit;background:var(--cc-s3);transition:width 220ms var(--dpt-ease,ease)}
.dpt-tb-prog{display:flex;gap:3px}
.dpt-tb-prog>i{flex:1;height:4px;border-radius:2px;background:var(--cc-track)}
.dpt-tb-prog>i[data-s="ok"]{background:var(--cc-s3)}.dpt-tb-prog>i[data-s="no"]{background:color-mix(in srgb,var(--cc-ink-3) 45%,transparent)}
.dpt-tb-prog>i[data-s="now"]{background:var(--cc-s1)}.dpt-tb-prog>i[data-s="back"]{background:var(--cc-warn)}
.dpt-tb-focus{display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:12px;background:var(--cc-raised);border:.5px solid color-mix(in srgb,var(--cc-s1) 40%,var(--cc-line))}
.dpt-tb-focus-meta{font-size:11.5px;line-height:16px;color:var(--cc-ink-3)}
.dpt-tb-quote-block{margin:0;padding-left:10px;border-left:2px solid var(--cc-line);font-size:12px;line-height:18px;color:var(--cc-ink-3);overflow-wrap:anywhere}
.dpt-tb-focus-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-top:2px;font-size:11.5px;line-height:16px;color:var(--cc-ink-3)}
.dpt-tb-chips{flex-direction:row;flex-wrap:wrap;gap:6px;padding-top:2px}
.dpt-tb-chips .dpt-cc-tag{display:inline-block;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:21px}
.dpt-tb-sources>summary{cursor:pointer;font-size:11.5px;line-height:18px;color:var(--cc-ink-3)}
.dpt-tb-sources[open]>summary{margin-bottom:6px}
.dpt-tb-sources .dpt-tb-msgs{border-top:0;padding-top:0}
.dpt-cards>.dpt-cc-stub,.dpt-cc-stub{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dpt-cc.dpt-pv-card .dpt-cc-body{gap:8px}
.dpt-cc.dpt-pv-card .dpt-pv-card-actions{margin-left:auto;padding-top:3px}
.dpt-cc.dpt-pv-editing{padding:14px 16px;gap:10px}
.dpt-cc.dpt-pv-editing::before{display:none}
.dpt-pv-single{grid-template-columns:minmax(0,1fr)}
.dpt-pv-status[data-state="done"]{background:color-mix(in srgb,var(--cc-good) 13%,transparent);color:var(--cc-good)}
.dpt-pv-item[data-status="dropped"] .dpt-pv-item-text{color:var(--cc-ink-3)}
.dpt-pv-group>.dpt-tb{margin-top:0}
.dpt-taskdock{box-sizing:border-box;width:calc(100% - var(--dsh-composer-side-clearance,0px) * 2 - var(--dsh-composer-dock-inset,0px) * 4);max-width:calc(var(--dsh-composer-card-max-width,100%) - var(--dsh-composer-dock-inset,0px) * 4);flex:0 1 auto;min-height:0;display:flex;flex-direction:column;margin:0 auto;border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-specific-menu,var(--dsw-alias-bg-base,#fff));backdrop-filter:var(--dsw-menu-backdrop-filter);box-shadow:var(--dsw-elevation-panel,0 4px 20px rgba(16,24,40,.12));color:var(--dsw-alias-label-primary,#101828);overflow:hidden;container-type:inline-size}
.dpt-taskdock-bar{display:flex;align-items:center;gap:6px;min-width:0}
.dpt-task-meter{height:3px;flex:none;background:var(--dsw-alias-border-l1,#e3e7ee)}
.dpt-task-meter>span{display:block;height:100%;background:var(--dsw-alias-state-success-primary,#0f7a4f)}
.dpt-taskdock-body .dpt-tb-item{background:var(--dsw-alias-bg-layer-2,#f5f7fa)}
.dpt-taskdock-body .dpt-tb-body{--cc-ink-3:var(--dsw-alias-label-tertiary,#667085);--cc-ink-2:var(--dsw-alias-label-secondary,#4a5565);--cc-track:var(--dsw-alias-border-l1,#e3e7ee);padding-top:12px}
.dpt-taskdock-head{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box;padding:6px 12px;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dpt-taskdock-ctl{box-sizing:border-box;max-width:100%;flex-wrap:wrap;flex:none;display:inline-flex;align-items:center;gap:6px;padding-right:10px}
.dpt-taskdock-state{flex:none;display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 7px;border-radius:999px;font-size:11px;font-weight:600;line-height:20px;white-space:nowrap}
.dpt-taskdock-state[data-exec="active"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#0f7a4f) 13%,transparent);color:var(--dsw-alias-state-success-primary,#0f7a4f)}
.dpt-taskdock-state[data-exec="paused"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b45309) 16%,transparent);color:var(--dsw-alias-state-warn-primary,#b45309)}
.dpt-taskdock-state[data-exec="waiting"]{background:color-mix(in srgb,var(--dpt-accent,#3370ff) 14%,transparent);color:var(--dpt-accent,#3370ff)}
.dpt-taskdock-state[data-exec="stopped"]{background:color-mix(in srgb,var(--dsw-alias-label-tertiary,#667085) 16%,transparent);color:var(--dsw-alias-label-secondary,#4a5565)}
.dpt-taskdock-reason{display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:4px 12px 6px;border-top:.5px solid var(--dsw-alias-border-l1,#e3e7ee);font-size:12px;line-height:17px;color:var(--dsw-alias-label-secondary,#4a5565)}
.dpt-taskdock-reason-text{flex:1 1 160px;min-width:0;overflow-wrap:anywhere}
.dpt-taskdock-reason-meta{flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary,#667085)}
.dpt-taskdock-error{margin:0;padding:4px 12px 6px;border-top:.5px solid var(--dsw-alias-border-l1,#e3e7ee);font-size:11.5px;line-height:16px;color:var(--dsw-alias-state-error-primary,#c4321f)}
.dpt-task-ctrl-card{margin:0 10px 8px;padding:9px 11px;border-radius:10px;border:1px solid var(--dpt-line);background:color-mix(in srgb,var(--dpt-accent,#3370ff) 4%,var(--dsw-alias-bg-base,#fff));display:flex;flex-direction:column;gap:6px}
${DARK} .dpt-task-ctrl-card{background:color-mix(in srgb,var(--dpt-accent,#3370ff) 8%,var(--dsw-static-neutral-850,#1a1f29))}
.dpt-task-ctrl-top{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dpt-task-ctrl-title{font-size:12px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dpt-task-ctrl-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
@container (max-width:440px){.dpt-taskdock-head{flex-wrap:wrap;gap:4px 8px}.dpt-taskdock-text{min-width:36px}.dpt-taskdock-bar{flex-wrap:wrap;padding-bottom:4px}.dpt-taskdock-ctl{width:100%;justify-content:flex-end;padding:0 12px 4px}}
.dpt-taskdock-head:focus-visible{outline:2px solid var(--dpt-accent,#3370ff);outline-offset:-2px;border-radius:var(--dsw-radius-lg,16px)}
.dpt-taskdock-lead{flex:none;display:grid;place-items:center;color:var(--dsw-alias-label-tertiary,#667085)}
.dpt-taskdock-label{flex:none;font-size:13px;font-weight:500;line-height:24px}
.dpt-taskdock-text{flex:1;min-width:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary,#4a5565);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-taskdock-progress{flex:none;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary,#667085);font-variant-numeric:tabular-nums}
.dpt-taskdock-progress[data-done]{color:var(--dsw-alias-state-success-primary,#0f7a4f)}
.dpt-taskdock-chevron{flex:none;display:grid;place-items:center;color:var(--dsw-alias-label-tertiary,#667085)}
.dpt-taskdock[data-open]{padding-bottom:calc(var(--dsh-composer-stack-gap,8px) + 3px)}
.dpt-editor,.dpt-discuss{box-sizing:border-box;padding:10px 14px;overflow-wrap:anywhere;font-size:13px;line-height:1.55}
.dpt-editor{overflow:auto;max-height:52vh;min-height:32px;border-top:1px solid var(--dsw-alias-border-l1,#ddd)}
.dpt-editor summary{cursor:pointer;font-weight:600}
.dpt-editor fieldset{border:0;padding:0;min-width:0}
.dpt-editor fieldset>div,.dpt-discuss{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-block:8px}
.dpt-discuss{border-radius:12px;background:var(--dsw-alias-bg-layer-2,#f5f7fa)}
.dpt-editor del,.dpt-discuss p{white-space:pre-wrap;width:100%;margin:0}
.dpt-editor textarea,.dpt-discuss textarea{box-sizing:border-box;width:100%;color:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l1,#ddd);border-radius:8px;padding:8px}
.dpt-taskdock-body{flex:1 1 auto;min-height:0;max-height:min(42vh,380px);overflow:auto;border-top:.5px solid var(--dsw-alias-border-l1,#e3e7ee)}
.dpt-wait{box-sizing:border-box;width:calc(100% - var(--dsh-composer-side-clearance,0px) * 2 - var(--dsh-composer-dock-inset,0px) * 4);max-width:calc(var(--dsh-composer-card-max-width,100%) - var(--dsh-composer-dock-inset,0px) * 4);display:flex;flex-direction:column;margin:0 auto;border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-specific-menu,var(--dsw-alias-bg-base,#fff));border:.5px solid color-mix(in srgb,var(--dsw-alias-brand-primary,#3370ff) 35%,var(--dsw-alias-border-l1,#e3e7ee))}
.dpt-wait-head{display:flex;align-items:center;gap:8px;padding:6px 12px;font-size:13px;line-height:20px}
.dpt-wait-dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-brand-primary,#3370ff)}
.dpt-wait-title{flex:none;font-weight:500}
.dpt-wait-hint{flex:1;min-width:0;color:var(--dsw-alias-label-tertiary,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-wait-list{margin:0;padding:0 6px 6px;list-style:none;display:flex;flex-direction:column;gap:2px}
.dpt-wait-row{display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box;padding:5px 8px;border:0;border-radius:10px;background:none;color:inherit;font:inherit;font-size:13px;text-align:left;cursor:pointer}
.dpt-wait-row:hover,.dpt-wait-row[aria-expanded="true"]{background:var(--dsw-alias-bg-hover,rgba(0,0,0,.04))}
.dpt-wait-kind{flex:none;font-size:11px;font-weight:600;color:var(--dsw-alias-brand-primary,#3370ff)}
.dpt-wait-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-wait-action{flex:none;font-size:12px;color:var(--dsw-alias-label-tertiary,#667085)}
.dpt-wait-card{max-height:min(48vh,440px);overflow:auto;padding:0 8px 8px}
.dpt-cq-group{flex:none;font-size:11px;line-height:18px;padding:0 6px;border-radius:999px;background:var(--cc-track);color:var(--cc-ink-2);font-weight:500}
.dpt-tk-lead{padding:4px 14px 0}
.dpt-cc .dpt-tk-host-warning{margin:8px 14px;padding:10px 12px;color:#b42318;background:#fff1f0;border-inline-start:3px solid currentColor;border-radius:6px;font-size:13px;line-height:1.6;font-weight:600;overflow-wrap:anywhere}
${DARK} .dpt-cc .dpt-tk-host-warning{color:#ffaaa4;background:#391d20}
.dpt-tk-revise{padding:0 14px 10px}
.dpt-tk-revise .dpt-cc-input{width:100%;box-sizing:border-box}
.dpt-tk-rows{margin:0;padding:6px 14px 10px;list-style:none;display:flex;flex-direction:column;gap:6px}
.dpt-tk-row{display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-radius:8px;background:var(--cc-raised)}
.dpt-tk-row[data-skipped]{opacity:.55}
.dpt-tk-row[data-op="drop"]{background:color-mix(in srgb,var(--cc-bad) 8%,var(--cc-raised))}
.dpt-tk-pick{display:flex;align-items:center;gap:8px;font-size:12px}
.dpt-tk-op{font-size:11px;font-weight:600;color:var(--cc-accent)}
.dpt-tk-pair{display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:13px;line-height:19px}
.dpt-tk-before{color:var(--cc-ink-3);text-decoration:line-through;text-decoration-color:color-mix(in srgb,var(--cc-ink-3) 60%,transparent);overflow-wrap:anywhere}
.dpt-tk-after{overflow-wrap:anywhere}
.dpt-tk-row[data-op="add"] .dpt-tk-pair,.dpt-tk-row[data-op="remove"] .dpt-tk-pair{grid-template-columns:1fr}
.dpt-tk-quota{display:flex;align-items:center;gap:10px;font-size:12.5px}
.dpt-tk-quota .dpt-cc-input{width:90px}
.dpt-taskdock-progress[data-warn]{color:var(--dsw-alias-state-warning-primary,#b54708)}
.dpt-feature[data-depth="1"]{margin-left:16px}.dpt-feature[data-depth="2"]{margin-left:32px}.dpt-feature[data-depth="3"]{margin-left:48px}
.dpt-feature[data-blocked] .dpt-side-label,.dpt-feature[data-blocked] .dpt-side-note:not(.dpt-feature-blocked){opacity:.5}
.dpt-feature-blocked{margin:-4px 0 6px;font-size:11.5px}
.dpt-cc[data-bare]{border:0;border-radius:0;background:transparent;animation:none;overflow:visible}
.dpt-cc[data-bare]::before,.dpt-cc[data-bare]>.dpt-cc-head,.dpt-cc[data-bare]>.dpt-tb-meter{display:none}
.dpt-cc[data-bare]>.dpt-cc-body{padding-top:10px}
.dpt-cc[data-bare]>.dpt-cc-foot{position:sticky;bottom:0;z-index:1;background:var(--dsw-alias-bg-base,#fff)}
@media (max-width:520px){.dpt-cc-donut svg{width:88px;height:88px}.dpt-cc-bar-label{max-width:96px}}
@media (prefers-reduced-motion:reduce){.dpt-cc,.dpt-cc *,.dpt-cc *::after,.dpt-cc *::before{animation:none!important;transition:none!important}}
@media (prefers-reduced-motion:reduce){
  ${ON} :is(${COMPOSER},[data-dpt-send],${BUBBLE},[data-row-key^="session:"]),${ON} ${COMPOSER}::before,${ON} ${COMPOSER}::after,${ON} [data-dpt-send]::after{animation:none !important;transition:none !important}
}
.dpt-range{width:100%;accent-color:var(--dpt-accent,#3370ff)}
.dpt-sound-source{padding:2px 14px 12px;display:flex;flex-direction:column;gap:6px}
.dpt-sound-source-row{display:flex;gap:8px;align-items:center}
.dpt-sound-select{flex:1;min-width:0;height:26px;border-radius:8px;border:1px solid var(--dpt-line,#e3e7ee);background:var(--dsw-alias-bg-base,#fff);color:inherit;font:inherit;font-size:12px;padding:0 6px}
.dpt-sound-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.dpt-sound-item{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dpt-sound-name{font-size:12px;font-weight:500;min-width:80px}
.dpt-sound-upload{display:flex;align-items:center;gap:10px;margin-top:8px}
.dpt-sound-progress{margin-top:8px;display:flex;flex-direction:column;gap:4px}
.dpt-sound-progress-track{height:6px;border-radius:999px;background:var(--dpt-line,#e3e7ee);overflow:hidden}
.dpt-sound-progress-fill{height:100%;background:var(--dpt-accent,#3370ff);transition:width 120ms linear}
.dpt-sound-draft{margin-top:12px;padding-top:10px;border-top:1px solid var(--dpt-line,#e3e7ee);display:flex;flex-direction:column;gap:8px}
.dpt-sound-draft-head{display:flex;flex-direction:column;gap:2px}
.dpt-wave{position:relative;display:flex;align-items:center;gap:1px;height:64px;padding:4px;border-radius:8px;background:color-mix(in srgb,var(--dpt-accent,#3370ff) 5%,transparent);overflow:hidden}
.dpt-wave-bar{flex:1;min-width:1px;background:color-mix(in srgb,var(--dpt-accent,#3370ff) 45%,transparent);border-radius:1px}
.dpt-wave-sel{position:absolute;top:0;bottom:0;background:color-mix(in srgb,var(--dpt-accent,#3370ff) 18%,transparent);border-left:2px solid var(--dpt-accent,#3370ff);border-right:2px solid var(--dpt-accent,#3370ff);pointer-events:none}
.dpt-sound-field{display:flex;flex-direction:column;gap:4px;font-size:12px}
.dpt-sound-input{height:26px;border-radius:8px;border:1px solid var(--dpt-line,#e3e7ee);background:var(--dsw-alias-bg-base,#fff);color:inherit;font:inherit;font-size:12px;padding:0 8px}
.dpt-sound-actions{display:flex;gap:8px;flex-wrap:wrap}
.dpt-btn-primary{background:var(--dpt-accent,#3370ff)!important;color:#fff!important;border-color:transparent!important}
.dpt-btn-danger{border-color:color-mix(in srgb,#e5484d 45%,transparent)!important;color:#e5484d!important}
.dpt-dg-header{position:relative;display:inline-flex;align-items:center}
.dpt-dg-trigger{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,#d8dee9);background:var(--dsw-alias-bg-base,#fff);color:inherit;font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;transition:background .15s,border-color .15s}
.dpt-dg-trigger:hover{border-color:var(--dpt-accent,#3370ff)}
.dpt-dg-trigger[data-active]{border-color:color-mix(in srgb,var(--dpt-accent,#3370ff) 55%,transparent);background:color-mix(in srgb,var(--dpt-accent,#3370ff) 8%,var(--dsw-alias-bg-base,#fff))}
.dpt-dg-count{min-width:16px;height:16px;padding:0 5px;border-radius:999px;background:var(--dpt-accent,#3370ff);color:#fff;font-size:11px;line-height:16px;text-align:center}
.dpt-dg-alert-dot{min-width:16px;height:16px;padding:0 5px;border-radius:999px;background:#e5484d;color:#fff;font-size:11px;line-height:16px;text-align:center}
.dpt-dg-popover{z-index:9999;max-height:min(76vh,560px);overflow-y:auto;padding:12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1,#d8dee9);background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-text-primary,#1f2329);box-shadow:0 12px 32px rgba(15,23,42,.16);display:flex;flex-direction:column;gap:12px}
${DARK} .dpt-dg-popover{background:var(--dsw-alias-bg-l2,#1e222b);color:var(--dsw-alias-text-primary,#eceef2);box-shadow:0 14px 36px rgba(0,0,0,.45)}
.dpt-dg-pop-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb);padding-bottom:8px}
.dpt-dg-pop-head strong{display:block;font-size:13.5px}
.dpt-dg-pop-sub{display:block;font-size:11.5px;opacity:.7;margin-top:2px}
.dpt-dg-section{display:flex;flex-direction:column;gap:6px}
.dpt-dg-sec-title{font-size:11.5px;font-weight:600;opacity:.75;letter-spacing:.02em}
.dpt-dg-sec-title[data-tone="warn"]{color:var(--dsw-alias-state-warning-primary,#b54708);opacity:1}
.dpt-dg-cli-list,.dpt-dg-auth-list,.dpt-dg-items,.dpt-dg-replies{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.dpt-dg-cli-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:color-mix(in srgb,var(--dsw-alias-bg-base,#fff) 96%,var(--dpt-accent,#3370ff))}
.dpt-dg-cli-row[data-awake]{border-color:color-mix(in srgb,var(--dpt-accent,#3370ff) 45%,transparent)}
.dpt-dg-cli-info{display:flex;align-items:center;gap:8px;min-width:0}
.dpt-dg-cli-text{display:flex;flex-direction:column;min-width:0}
.dpt-dg-cli-name{font-size:13px;font-weight:600}
.dpt-dg-cli-meta{font-size:11.5px;opacity:.7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dpt-dg-cli-btns{display:flex;align-items:center;gap:6px;flex-shrink:0}
.dpt-dg-auth-row{display:flex;align-items:center;justify-content:space-between;font-size:12px;padding:5px 8px;border-radius:7px;background:color-mix(in srgb,var(--dpt-accent,#3370ff) 7%,transparent)}
.dpt-dg-card-stack{display:flex;flex-direction:column;gap:8px}
.dpt-dg-card{border:1px solid var(--dsw-alias-border-l1,#dce1ea);border-radius:10px;padding:10px 12px;background:var(--dsw-alias-bg-base,#fff);display:flex;flex-direction:column;gap:6px}
${DARK} .dpt-dg-card{background:var(--dsw-alias-bg-l1,#181b22)}
.dpt-dg-card[data-tone="danger"]{border-left:3px solid #e5484d}
.dpt-dg-card[data-tone="warn"]{border-left:3px solid #d97706}
.dpt-dg-card[data-tone="success"]{border-left:3px solid #16a34a}
.dpt-dg-card[data-tone="info"]{border-left:3px solid var(--dpt-accent,#3370ff)}
.dpt-dg-card-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px}
.dpt-dg-badge{padding:1px 7px;border-radius:999px;font-weight:600;background:color-mix(in srgb,var(--dpt-accent,#3370ff) 14%,transparent);color:var(--dpt-accent,#3370ff)}
.dpt-dg-badge[data-tone="danger"]{background:rgba(229,72,77,.14);color:#e5484d}
.dpt-dg-badge[data-tone="warn"]{background:rgba(217,119,6,.15);color:#b54708}
.dpt-dg-badge[data-tone="success"]{background:rgba(22,163,74,.14);color:#15803d}
.dpt-dg-route{opacity:.8;font-weight:500}
.dpt-dg-status{margin-left:auto;font-size:11px;opacity:.75}
.dpt-dg-card-title{font-size:13.5px;font-weight:600;line-height:1.35}
.dpt-dg-meta{font-size:11.5px;opacity:.75}
.dpt-dg-summary{margin:0;font-size:12.5px;line-height:1.5;white-space:pre-wrap}
.dpt-dg-card>.dpt-cc-callout{display:block;white-space:pre-wrap;overflow-wrap:anywhere}
.dpt-dg-card[data-kind="cli_approval"]>.dpt-cc-callout{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}
.dpt-dg-item{display:flex;align-items:flex-start;gap:6px;font-size:12.5px;line-height:1.45}
.dpt-dg-item-sec{font-size:10.5px;font-weight:700;padding:1px 5px;border-radius:4px;background:color-mix(in srgb,currentColor 10%,transparent);flex-shrink:0}
.dpt-dg-replies{font-size:12px;opacity:.85;border-top:1px dashed var(--dsw-alias-border-l1,#dce1ea);padding-top:6px}
.dpt-dg-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px}
.dpt-dg-reply-form{display:flex;gap:6px;align-items:center;margin-top:4px}
.dpt-dg-blocks{display:flex;flex-direction:column;gap:6px}
.dpt-dg-tags{display:flex;flex-wrap:wrap;gap:5px}
.dpt-dg-tag{font-size:11px;padding:2px 7px;border-radius:999px;background:color-mix(in srgb,currentColor 9%,transparent)}
[data-conversation-scroll]:has([data-dpt-group-chat]){overflow:hidden!important;display:flex!important;flex-direction:column!important}
[data-conversation-scroll]:has([data-dpt-group-chat])>[data-composer-seat]{display:none!important}
[data-conversation-scroll]>[data-slot="conversation.session"]:has([data-dpt-group-chat]),
[data-conversation-scroll]>[data-slot="conversation.session"]>div:has([data-dpt-group-chat]),
[data-slot="conversation.view"]:has([data-dpt-group-chat]){flex:1 1 0%!important;min-height:0!important;height:100%!important;width:100%!important;max-width:none!important;padding:0!important;display:flex!important;flex-direction:column!important;overflow:hidden!important}
[data-phase]:has([data-dpt-group-chat]) [data-conversation-scroll]~[data-side]{display:none!important}
.dpt-dg-chat{flex:1 1 0%;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;max-height:100%;overflow:hidden;isolation:isolate}
.dpt-dg-banner{margin:8px 16px 0;padding:7px 11px;border-radius:10px;font-size:12px;line-height:17px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b45309) 35%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b45309) 10%,transparent);color:var(--dsw-alias-label-primary,#101828);flex-shrink:0}
.dpt-dg-deliveries{display:flex;flex-wrap:wrap;gap:5px;padding-top:2px}
.dpt-dg-delivery{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;font-size:11px;line-height:17px;background:color-mix(in srgb,currentColor 8%,transparent)}
.dpt-dg-delivery[data-delivery="recorded"]{color:var(--dsw-alias-label-secondary,#4a5565)}
.dpt-dg-delivery[data-delivery="queued"]{color:var(--dsw-alias-state-warn-primary,#b45309)}
.dpt-dg-delivery[data-delivery="delivered"],.dpt-dg-delivery[data-delivery="accepted"]{color:var(--dpt-accent,#3370ff)}
.dpt-dg-delivery[data-delivery="completed"]{color:var(--dsw-alias-state-success-primary,#0f7a4f)}
.dpt-dg-delivery[data-delivery="failed"]{color:var(--dsw-alias-state-error-primary,#c4321f)}
.dpt-dg-chat-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 20px;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb);flex-shrink:0;flex-wrap:wrap}
.dpt-dg-chat-ident{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.dpt-dg-pill{font-size:11px;padding:2px 8px;border-radius:999px;background:color-mix(in srgb,var(--dpt-accent,#3370ff) 12%,transparent);color:var(--dpt-accent,#3370ff);font-weight:500}
.dpt-dg-ws-pill{display:inline-flex;align-items:center;gap:5px;max-width:240px;font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,#dce1ea);background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-secondary,#4a5565);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${DARK} .dpt-dg-ws-pill{background:var(--dsw-alias-bg-l1,#181b22);color:var(--dsw-alias-label-secondary,#a0a8b8)}
.dpt-dg-session-tag{font-size:11px;font-family:monospace;opacity:.65}
.dpt-dg-chat-tools{display:flex;align-items:center;gap:6px}
.dpt-dg-card-composer{max-width:920px;width:calc(100% - 32px);margin:8px auto 0;box-sizing:border-box;padding:10px 14px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);border-radius:12px;display:flex;flex-direction:column;gap:8px;background:color-mix(in srgb,var(--dpt-accent,#3370ff) 4%,var(--dsw-alias-bg-base,#fff));flex-shrink:0}
.dpt-dg-card-composer-row{display:flex;gap:8px}
.dpt-dg-input,.dpt-dg-textarea{width:100%;box-sizing:border-box;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,#d8dee9);background:var(--dsw-alias-bg-base,#fff);color:inherit;font:inherit;font-size:12.5px;padding:6px 10px}
.dpt-dg-messages{flex:1 1 0%;min-height:0;overflow-y:auto;padding:18px 20px;display:flex;flex-direction:column;gap:12px}
.dpt-dg-messages>*{box-sizing:border-box}
.dpt-dg-thread{width:100%;max-width:920px;margin:0 auto;display:flex;flex-direction:column;gap:12px;flex:1 0 auto}
.dpt-dg-empty{margin:auto;max-width:440px;text-align:center;opacity:.78;display:flex;flex-direction:column;gap:6px}
.dpt-dg-empty p{margin:0;font-size:12.5px;line-height:1.5}
.dpt-dg-msg{max-width:86%;padding:10px 13px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1,#e5e7eb);background:var(--dsw-alias-bg-base,#fff);align-self:flex-start;display:flex;flex-direction:column;gap:5px}
${DARK} .dpt-dg-msg{background:var(--dsw-alias-bg-l1,#181b22)}
.dpt-dg-msg[data-role="user"]{align-self:flex-end;background:color-mix(in srgb,var(--dpt-accent,#3370ff) 11%,var(--dsw-alias-bg-base,#fff));border-color:color-mix(in srgb,var(--dpt-accent,#3370ff) 30%,transparent)}
.dpt-dg-msg[data-streaming]{border-style:dashed}
.dpt-dg-msg-meta{display:flex;align-items:center;gap:8px;font-size:11px;opacity:.7;font-weight:600}
.dpt-dg-tools-used{font-family:monospace;font-weight:400;opacity:.85}
.dpt-dg-streaming-tag{color:var(--dpt-accent,#3370ff)}
.dpt-dg-msg-body{font-size:13px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}
.dpt-dg-msg-card{max-width:92%;width:520px;align-self:stretch}
.dpt-dg-error{max-width:920px;width:calc(100% - 32px);box-sizing:border-box;margin:0 auto 8px;padding:7px 12px;border-radius:10px;background:rgba(229,72,77,.1);color:#e5484d;font-size:12px;flex-shrink:0}
.dpt-dg-composer-wrap{flex-shrink:0;width:100%;box-sizing:border-box;padding:6px 16px 16px}
.dpt-dg-composer{max-width:var(--dsh-composer-card-max-width,920px);width:100%;margin:0 auto;box-sizing:border-box;display:flex;flex-direction:column;gap:6px;padding:10px 12px 8px;border-radius:20px;border:1px solid var(--dsw-alias-border-l2,#d6dce6);background:var(--dsw-alias-bg-base,#fff);box-shadow:0 6px 20px rgba(16,24,40,.06);transition:border-color .16s,box-shadow .16s}
${DARK} .dpt-dg-composer{background:var(--dsw-static-neutral-850,#1a1f29);border-color:var(--dsw-alias-border-l2,#2c3342);box-shadow:0 8px 24px rgba(0,0,0,.35)}
.dpt-dg-composer:focus-within{border-color:color-mix(in srgb,var(--dpt-accent,#3370ff) 55%,var(--dsw-alias-border-l2,#d6dce6));box-shadow:0 0 0 3px color-mix(in srgb,var(--dpt-accent,#3370ff) 12%,transparent),0 8px 24px rgba(16,24,40,.08)}
.dpt-dg-composer-input{width:100%;box-sizing:border-box;resize:none;min-height:46px;max-height:180px;border:0;outline:none;background:transparent;color:inherit;font:inherit;font-size:14px;padding:2px 4px;line-height:1.5}
.dpt-dg-composer-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-height:32px}
.dpt-dg-bar-left,.dpt-dg-bar-right{display:inline-flex;align-items:center;gap:8px;min-width:0}
.dpt-dg-bar-right{margin-left:auto}
.dpt-dg-picker-wrap{position:relative;display:inline-flex;align-items:center;min-width:0}
.dpt-dg-picker-btn{display:inline-flex;align-items:center;gap:6px;height:30px;max-width:300px;padding:0 10px;border-radius:999px;border:1px solid transparent;background:color-mix(in srgb,var(--dsw-alias-label-primary,#101828) 5%,transparent);color:var(--dsw-alias-label-primary,#101828);font:inherit;font-size:12.5px;font-weight:500;cursor:pointer;transition:background-color .14s,border-color .14s,color .14s}
${DARK} .dpt-dg-picker-btn{background:rgba(255,255,255,.07);color:var(--dsw-alias-text-primary,#eceef2)}
.dpt-dg-picker-btn:hover:not(:disabled),.dpt-dg-picker-btn[aria-expanded="true"]{background:color-mix(in srgb,var(--dpt-accent,#3370ff) 11%,transparent);border-color:color-mix(in srgb,var(--dpt-accent,#3370ff) 32%,transparent)}
.dpt-dg-picker-btn[data-danger]{color:#e5484d;background:rgba(229,72,77,.1);border-color:rgba(229,72,77,.28)}
.dpt-dg-picker-btn:disabled{opacity:.55;cursor:default}
.dpt-dg-picker-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.dpt-dg-effort-chip{flex:none;font-size:11px;line-height:18px;padding:0 6px;border-radius:999px;background:color-mix(in srgb,var(--dpt-accent,#3370ff) 14%,transparent);color:var(--dpt-accent,#3370ff);font-weight:600}
.dpt-dg-picker-chev{flex:none;opacity:.65;transition:transform .15s}
.dpt-dg-picker-btn[aria-expanded="true"] .dpt-dg-picker-chev{transform:rotate(180deg)}
.dpt-dg-send-btn{height:30px!important;padding:0 14px!important;border-radius:999px!important;font-weight:600!important}
.dpt-dg-menu{z-index:10000;box-sizing:border-box;max-height:min(70vh,460px);padding:10px;border-radius:14px;border:1px solid var(--dsw-alias-border-l1,#d8dee9);background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-text-primary,#1f2329);box-shadow:0 14px 36px rgba(15,23,42,.18);display:flex;flex-direction:column;gap:8px;overflow:hidden}
${DARK} .dpt-dg-menu{background:var(--dsw-alias-bg-l2,#1e222b);color:var(--dsw-alias-text-primary,#eceef2);border-color:var(--dsw-alias-border-l2,#2f3646);box-shadow:0 16px 40px rgba(0,0,0,.5)}
.dpt-dg-menu-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 4px 6px;border-bottom:1px solid var(--dsw-alias-border-l1,#e5e7eb);font-size:12px;font-weight:600}
.dpt-dg-menu-sec{font-size:11px;font-weight:600;opacity:.68;padding:2px 4px 0}
.dpt-dg-menu-list{display:flex;flex-direction:column;gap:3px;overflow-y:auto;min-height:0;max-height:250px;padding-right:2px}
.dpt-dg-menu-opt{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid transparent;border-radius:9px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background-color .12s,border-color .12s}
.dpt-dg-menu-opt:hover:not(:disabled){background:color-mix(in srgb,var(--dpt-accent,#3370ff) 8%,transparent)}
.dpt-dg-menu-opt[aria-checked="true"]{background:color-mix(in srgb,var(--dpt-accent,#3370ff) 11%,transparent);border-color:color-mix(in srgb,var(--dpt-accent,#3370ff) 32%,transparent)}
.dpt-dg-menu-opt[data-danger][aria-checked="true"]{background:rgba(229,72,77,.1);border-color:rgba(229,72,77,.35)}
.dpt-dg-menu-opt-body{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.dpt-dg-menu-opt-title{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;line-height:1.35}
.dpt-dg-menu-opt[data-danger] .dpt-dg-menu-opt-title{color:#e5484d}
.dpt-dg-menu-opt-desc{font-size:11.5px;line-height:1.4;opacity:.72;white-space:normal;overflow-wrap:anywhere}
.dpt-dg-menu-check{flex:none;font-size:13px;font-weight:700;color:var(--dpt-accent,#3370ff);line-height:18px}
.dpt-dg-effort-box{border-top:1px solid var(--dsw-alias-border-l1,#e5e7eb);padding-top:8px;display:flex;flex-direction:column;gap:6px;flex-shrink:0}
.dpt-dg-effort-grid{display:flex;flex-wrap:wrap;gap:5px}
.dpt-dg-effort-pill{height:26px;padding:0 11px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,#d8dee9);background:transparent;color:inherit;font:inherit;font-size:12px;font-weight:500;cursor:pointer;transition:background-color .12s,border-color .12s,color .12s}
.dpt-dg-effort-pill:hover:not(:disabled){border-color:var(--dpt-accent,#3370ff)}
.dpt-dg-effort-pill[aria-checked="true"]{background:var(--dpt-accent,#3370ff);border-color:var(--dpt-accent,#3370ff);color:#fff;font-weight:600}
.dpt-dg-menu-note{font-size:11.5px;opacity:.7;padding:4px 6px}
.dpt-team{--dpt-accent:var(--dpt-brand,#3370ff);box-sizing:border-box;max-width:960px;width:100%;margin:0 auto;padding:12px 16px max(240px,32vh);display:flex;flex-direction:column;gap:12px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary,#101828);overflow-y:auto;height:100%}
.dpt-team [data-tone="warn"]{color:var(--dsw-alias-state-warn-primary,#b45309)}
.dpt-team [data-tone="ok"]{color:var(--dsw-alias-state-success-primary,#15803d)}
.dpt-team [data-tone="accent"]{color:var(--dpt-accent)}
.dpt-team-muted{color:var(--dsw-alias-label-tertiary,#667085);font-size:12px}
.dpt-gs{container-type:inline-size;display:flex;flex-direction:column;gap:12px;padding:16px;border:1px solid var(--dpt-line,#d6dce6);border-radius:14px;overflow-wrap:anywhere}
.dpt-gs p{margin:0}
.dpt-gs summary{cursor:pointer;font-weight:500;padding:4px 0}
.dpt-gs-head,.dpt-gs-meta{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px}
.dpt-gs-head strong{font-size:15px}
.dpt-gs-head .dpt-team-muted{margin-inline-start:auto}
.dpt-gs-grid{display:grid;gap:10px;grid-template-columns:minmax(0,1fr)}
.dpt-gs-meta{font-size:12px}
.dpt-gs-badge{inline-size:fit-content;border-radius:7px;padding:2px 8px;background:color-mix(in srgb,currentColor 7%,transparent);font-size:12px}
.dpt-gs-path{list-style:none;display:grid;gap:2px;margin:0;padding:0}
.dpt-gs-path li{display:grid;grid-template-columns:minmax(0,1fr) 18px minmax(0,1fr) minmax(86px,auto);gap:12px;align-items:center;padding:10px 12px;background:color-mix(in srgb,var(--dpt-accent) 5%,transparent)}
.dpt-gs-path li:first-child{border-radius:10px 10px 0 0}
.dpt-gs-path li:last-child{border-end-start-radius:10px;border-end-end-radius:10px}
.dpt-gs-step{display:grid;align-content:start;min-width:0}
.dpt-gs-limits{display:flex;flex-wrap:wrap;column-gap:9px}
.dpt-gs-limits>span{max-width:100%}
.dpt-gs-arrow{color:var(--dpt-accent);font-size:16px}
.dpt-gs .dpt-team-actions{margin:6px 0}
.dpt-gs button,.dpt-gs select{background:transparent;color:inherit;font:inherit;border:1px solid var(--dpt-line,#d6dce6);border-radius:8px;padding:5px 10px;cursor:pointer;max-width:100%}
.dpt-gs button:disabled{opacity:.5;cursor:default}
.dpt-gs button:not(:disabled):hover{border-color:var(--dpt-accent)}
.dpt-gs button.dpt-btn-primary{background:var(--dpt-accent);color:#fff;border-color:transparent}
.dpt-gs-card{--dpt-accent:var(--dpt-brand,#3370ff);--dpt-line:var(--dsw-alias-border-l1,#d6dce6);box-sizing:border-box;width:calc(100% - var(--dsh-composer-side-clearance,0px) * 2 - var(--dsh-composer-dock-inset,0px) * 4);max-width:min(780px,calc(var(--dsh-composer-card-max-width,100%) - var(--dsh-composer-dock-inset,0px) * 4));max-height:min(48dvh,460px);min-width:0;gap:9px;padding:12px 14px;margin:0 auto 6px;font-size:13px;line-height:1.5;background:var(--dsw-specific-menu,var(--dsw-alias-bg-base,#fff));color:var(--dsw-alias-label-primary,#101828);border-color:color-mix(in srgb,var(--dpt-accent) 35%,var(--dpt-line));box-shadow:0 6px 24px rgba(18,37,66,.07);pointer-events:auto}
.dpt-dg-composer-wrap>.dpt-gs-card{width:100%;max-width:var(--dsh-composer-card-max-width,920px);max-height:min(41dvh,410px)}
.dpt-gs-card .dpt-wait-dot{background:var(--dpt-accent)}
${DARK} .dpt-gs-card{background:var(--dsw-static-neutral-850,#1a1f29);color:var(--dsw-alias-label-primary,#f3f4f6)}
.dpt-gs-card[data-collapsed]{padding-block:6px}
.dpt-gs-card .dpt-gs-head{gap:4px 8px}
.dpt-gs-card .dpt-gs-head strong{font-size:14px}
.dpt-gs-card .dpt-gs-head select{min-width:0;max-width:50%}
.dpt-gs-card .dpt-gs-later{margin-inline-start:auto;padding:4px 6px;color:var(--dpt-accent);border-color:transparent}
.dpt-gs-card .dpt-gs-scroll{min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
.dpt-gs-card .dpt-gs-scroll>p{margin-top:8px}
.dpt-gs-card .dpt-gs-path li{padding:7px 10px}
.dpt-gs-card .dpt-gs-decision{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
.dpt-gs-card .dpt-team-actions{margin:0 0 0 auto;gap:8px}
.dpt-gs-card .dpt-team-actions button{min-height:34px;padding-inline:16px}
.dpt-gs-card .dpt-dg-error{max-height:4em;overflow:auto}
[data-conversation-scroll]:has([data-dpt-team]) [data-composer-seat] .dpt-gs-card{display:none}
@media (max-width:640px){.dpt-gs-card{padding:9px 10px;gap:6px}.dpt-gs-card .dpt-team-actions{width:100%}.dpt-gs-card .dpt-team-actions button{flex:auto;min-height:38px}.dpt-gs-card .dpt-gs-head strong{font-size:13px}.dpt-gs-card .dpt-gs-head{gap:3px}.dpt-gs-card .dpt-gs-head .dpt-gs-badge{font-size:11px;padding:2px 4px}.dpt-gs-card .dpt-gs-path li{gap:2px 6px;padding:6px 8px}}
@media (max-width:640px) and (min-height:700px){.dpt-gs-card{max-height:min(54dvh,480px)}.dpt-dg-composer-wrap>.dpt-gs-card{max-height:min(46dvh,430px)}}
@media (max-height:580px){.dpt-gs-card{max-height:40dvh;gap:4px;padding-block:5px}}
@media (prefers-reduced-motion:no-preference){.dpt-gs-card:not([data-collapsed]){animation:dpt-gs-open .16s ease-out}}
@keyframes dpt-gs-open{from{opacity:.25;transform:translateY(6px)}to{opacity:1;transform:none}}
@container (max-width:520px){.dpt-gs-path li{grid-template-columns:minmax(0,1fr) 12px minmax(0,1fr);gap:6px;padding:10px}.dpt-gs-badge{grid-column:1/-1}.dpt-gs-head .dpt-team-muted{margin-inline-start:0}}
.dpt-team-stats{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px}
.dpt-team-stat{display:flex;flex-direction:column;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l2,#d6dce6);border-radius:12px;min-width:0}
.dpt-team-stat-value{font-size:18px;font-weight:600;line-height:24px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-team-stat-label{font-size:11px;color:var(--dsw-alias-label-tertiary,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dpt-team-note{padding:8px 12px;border-radius:10px;background:color-mix(in srgb,#b45309 10%,transparent);color:var(--dsw-alias-state-warn-primary,#b45309);font-size:12px}
.dpt-team h3{margin:0 0 6px;font-size:13px;font-weight:600}
.dpt-team-filters{display:flex;gap:6px;flex-wrap:wrap}
.dpt-team-filter{height:28px;padding:0 12px;border-radius:14px;border:.5px solid var(--dsw-alias-border-l3,#c9d0db);background:transparent;color:inherit;font:inherit;font-size:12px;cursor:pointer}
.dpt-team-filter[aria-selected="true"]{background:var(--dpt-accent);border-color:var(--dpt-accent);color:#fff}
.dpt-team-items,.dpt-team-requests,.dpt-team-members ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.dpt-team-item{border:.5px solid var(--dsw-alias-border-l2,#d6dce6);border-radius:12px;padding:8px 12px;display:flex;flex-direction:column;gap:4px;min-width:0}
.dpt-team-item[data-phase="blocked"]{border-color:color-mix(in srgb,#b45309 45%,transparent)}
.dpt-team-item-head{display:flex;align-items:center;gap:8px;width:100%;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer;min-width:0}
.dpt-team-id{flex:none;font-family:ui-monospace,monospace;font-size:12px;color:var(--dsw-alias-label-tertiary,#667085)}
.dpt-team-title{flex:1;min-width:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dpt-team-phase{flex:none;font-size:12px;padding:0 8px;border-radius:10px;background:color-mix(in srgb,currentColor 8%,transparent);white-space:nowrap}
.dpt-team-item-meta{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px}
.dpt-team-latest{font-size:12.5px;overflow-wrap:anywhere}
.dpt-team-delivery{display:flex;flex-wrap:wrap;gap:2px 12px;font-size:12px;overflow-wrap:anywhere}
.dpt-team-detail{display:flex;flex-direction:column;gap:8px;margin-top:4px;padding-top:8px;border-top:.5px solid var(--dpt-line,#e3e7ee)}
.dpt-team-timeline{margin:0;padding-left:16px;font-size:12px;display:flex;flex-direction:column;gap:2px;overflow-wrap:anywhere}
.dpt-team-request{padding:6px 10px;border-radius:10px;background:color-mix(in srgb,currentColor 4%,transparent);overflow-wrap:anywhere}
.dpt-team-request[data-mine]{outline:1px solid color-mix(in srgb,var(--dpt-accent) 40%,transparent)}
.dpt-team-reply{font-size:12px}
.dpt-team-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.dpt-team-input{box-sizing:border-box;height:28px;min-width:0;padding:0 8px;border:.5px solid var(--dsw-alias-border-l3,#c9d0db);border-radius:8px;background:var(--dsw-alias-bg-base,#fff);color:inherit;font:inherit;font-size:12px}
.dpt-team-git{display:grid;gap:8px;min-width:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1,#e3e7ee);border-radius:10px;overflow-wrap:anywhere}
.dpt-team-git summary{cursor:pointer;font-weight:500}
.dpt-team-git p,.dpt-team-git ul{margin:4px 0}
.dpt-team-git .dpt-team-actions{margin:6px 0}
.dpt-team-git code,.dpt-team-git .dpt-team-input{min-width:0;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere}
.dpt-team-grow{flex:1 1 200px}
.dpt-team-members li{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px}
.dpt-team-member-name{font-weight:500}
.dpt-team-dot{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-quaternary,#98a2b3)}
.dpt-team-members li[data-online] .dpt-team-dot{background:#16a34a}
.dpt-team-members li[data-revoked]{opacity:.6}
.dpt-team-paired{font-size:12px;display:flex;flex-direction:column;gap:4px}
.dpt-team-paired code{overflow-wrap:anywhere;font-size:11.5px}
.dpt-team-empty{padding:16px;text-align:center;color:var(--dsw-alias-label-tertiary,#667085)}
.dpt-team .dpt-dg-error{width:100%;margin:0}
@media (max-width:640px){.dpt-team{padding:8px 10px max(260px,36vh)}.dpt-team-stats{grid-template-columns:repeat(3,minmax(0,1fr))}.dpt-team-new .dpt-team-input,.dpt-team-new .dpt-btn{flex:1 1 45%}.dpt-team-actions .dpt-btn{min-height:32px}}
`;
  const groupStyles = `
.dpt-settings .dpt-settings-tabs{flex-wrap:wrap}
.dpt-ratings fieldset,.dpt-lead{border:1px solid var(--dsw-alias-border-l1,#8791a34d);border-radius:10px;padding:10px 12px;min-width:0;margin:8px 0}
.dpt-ratings legend,.dpt-lead strong{font-weight:600}
.dpt-ratings fieldset>div,.dpt-ratings>div,.dpt-lead-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0}
.dpt-ratings input,.dpt-lead-row span{flex:1 1 150px}
.dpt-ratings :is(input,select,button),.dpt-lead :is(input,textarea,select,button){box-sizing:border-box;max-width:100%;min-width:0;padding:6px 9px;font:inherit;color:inherit;background:var(--dsw-alias-bg-base,transparent);border:1px solid var(--dsw-alias-border-l1,#8791a361);border-radius:7px}
.dpt-ratings button:enabled,.dpt-lead button:enabled{cursor:pointer;color:var(--dsw-alias-label-link,#3774da)}
.dpt-ratings button:disabled,.dpt-lead button:disabled{opacity:.55}
.dpt-lead{font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.dpt-dg-chat>.dpt-lead,.dpt-group-decisions{margin:0 12px;max-height:28vh;overflow:auto;flex:0 1 auto}
.dpt-group-decisions:empty{display:none}
.dpt-lead p{margin:4px 0;white-space:pre-wrap}
.dpt-lead-briefs article{margin:8px 0;padding:8px;border-inline-start:3px solid var(--dpt-brand,#3370ff)}
.dpt-lead-briefs form{display:grid;gap:6px;margin-top:6px}
.dpt-capacities summary{cursor:pointer;padding:6px 0}
.dpt-capacity,.dpt-capacity form{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dpt-capacity{padding:8px 0;border-top:1px solid var(--dsw-alias-border-l1,#8791a34d)}
.dpt-capacity>div{flex:1 1 118px}
.dpt-capacity input{width:112px}
`;
  return { CARD_CSS: CARD_CSS + groupStyles, THEME_CSS };
}
