// A scope decision never manufactures a user answer or changes execution permission.
import { activeMessages, currentVersion } from './task-state.mjs';

const review = /先.{0,12}(?:确认|过目|审阅|批准|给我看)|确认后|批准后|看过再|先别动|ask me first|review first|等我|别(?:急着)?(?:动手|执行|开始)|待我|不要自动|手动确认|等.{0,6}同意|wait for (?:my|me)|before (?:you )?(?:start|proceed)|manual (?:review|approval)/iu;
// Only a small class of follow-ups can preserve a live version without a review.
const inquiry = /^(?:请问|现在|目前|能否|麻烦|请|一下|的|项目|任务|你|工作|执行|汇报|说说|告诉我|进度|进展|到哪了|完成|做|怎么|如何|情况|怎样|什么|了|吗|样|多少|还要多久|为什么这样做|解释一下|[?？。！!\s])+$/u;
const statusQuestion = text => (/进度|进展|到哪了|完成了吗|完成多少|还要多久|为什么这样做|解释一下/u.test(text) && inquiry.test(text))
  || /^(?:status(?: update)?|progress(?: update)?|how(?:'s| is) it going|what(?:'s| is) the (?:status|progress))\s*[?.!]?$/iu.test(text.trim());
const external = /发布|上传|推送|回帖|发邮件|部署|付款|删除|\b(?:publish|upload|push|deploy|delete|email|post)\b/giu;
const negative = /不|别|仅|禁止|不得|勿|do not|don't|never|without|no /iu;
const stop = /暂停|停止|停下|取消|先停|别发了|作罢|\b(?:stop|pause|cancel|hold on|never mind)\b/iu;
const clauseEnd = /[，。！？；,.;!?\n]/u;

// propose already checks the coverage of each cited message. An entirely omitted
// follow-up (or a skip with no quote) must not disappear from the automatic path.
function filedRequest(messages, items) {
  const cited = new Set(items.filter(item => item.quote && !item.inferred).map(item => item.from));
  const first = messages.findIndex(m => cited.has(m.ref));
  if (first === -1) return;
  const request = messages.slice(first);
  if (request.some(m => !cited.has(m.ref) || stop.test(m.text))) return;
  return request;
}

export function clearScope(state, args, enabled) {
  if (!enabled || args.clear !== true || state.legacy || state.editing || state.hold || state.paused ||
      state.delegated || state.side || state.draft?.requiresHostShutdown) return false;
  const version = currentVersion(state);
  const messages = activeMessages(state).filter(m => m.seq > Math.max(version?.seq ?? -1, state.keptThrough ?? -1));
  if (!messages.length || messages.some(m => m.revision || m.fullLength || review.test(m.text))) return false;
  // If the first interruption has fallen out of the message window we cannot
  // conclude that the remaining progress questions were the only change.
  if (version) return args.action === 'keep' && !state.draft && messages[0].seq === state.demoted &&
    messages.every(m => !m.card && statusQuestion(m.text));
  const draft = state.draft;
  if (args.action !== 'propose' || !draft || draft.base || draft.review) return false;
  const request = filedRequest(messages, draft.items);
  if (!request) return false;
  const goals = draft.items.filter(item => item.section === 'goal');
  if (!goals.length || !goals.every(item => item.quote && !item.inferred &&
    request.some(m => m.ref === item.from && m.text.includes(item.quote)))) return false;
  // Neither unrelated earlier chat nor a negation on a different clause can
  // authorize an external action.
  const clauses = request.flatMap(m => m.text.toLowerCase().split(clauseEnd));
  const quoted = draft.items.map(item => item.quote?.toLowerCase() ?? '');
  return draft.items.every(item => item.text.toLowerCase().split(clauseEnd).every(part =>
    (part.match(external) ?? []).every(word => quoted.some(text => text.includes(word)) &&
      (negative.test(part) || !clauses.some(text => text.includes(word) && negative.test(text))))));
}
