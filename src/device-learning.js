'use strict';

const { spawnSync } = require('node:child_process');
const { createResponsesParser } = require('./openai-responses');
const { createDeviceOnboarder } = require('./device-onboarding');
const { searchAndSelect } = require('./live-selection');

const QUERIES_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['queries'],
  properties: { queries: { type: 'array', items: { type: 'string' } } },
};
const QUERIES_INSTRUCTIONS = [
  '你是 wish2pcb 的器件选型助手。设计电路的模型需要一个 Agent 还不认识的器件，见 input.need。',
  '给出最多 3 个到嘉立创EDA器件库里搜索用的关键词，按优先级排列，每个不超过三个词：器件库里的类别叫法加一个关键参数（如“数码管 共阴”“拨码开关 4位”“驻极体麦克风”），或者具体的厂商型号（如 MP1584EN、TP4056）。长句和带很多词的关键词在库里搜不出有用的结果。',
  '只输出 JSON：{ "queries": ["…"] }。',
].join('\n');
const CHOICE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['supplierPart', 'reason'],
  properties: { supplierPart: { type: ['string', 'null'] }, reason: { type: 'string' } },
};
const CHOICE_INSTRUCTIONS = [
  '你是 wish2pcb 的器件选型助手。input.need 是电路需要的器件，input.candidates 是器件库里搜到的候选。',
  '只有当某个候选在类型、关键参数和封装上都满足需要时才选它：输出它的 supplierPart（C 编号），并在 reason 里一句话说明它为什么合适。只凭标题判断不了它是不是这种器件时不要选。',
  '都不满足时 supplierPart 输出 null，并在 reason 里说明最接近的候选差在哪里。只能从候选里选，不要用常识补充候选里没有的信息。',
  'input.rejected 是这次已经试过、没能入库的候选和原因，不要再选它们。',
  '只输出 JSON：{ "supplierPart": "C…" 或 null, "reason": "…" }。',
].join('\n');
// The candidates offered this way carry no datasheet: only the very part asked for may be taken, never a stand-in.
const SYMBOL_CHOICE_INSTRUCTIONS = [
  '你是 wish2pcb 的器件选型助手。input.need 是电路需要的器件；input.candidates 是器件库里搜到的候选，它们都没有数据手册。',
  '其中型号正是需要的那一个时（候选的 partName 或 manufacturerPart 与需要里的型号相同，例如需要 XL6009，候选也是 XL6009），可以选它：输出它的 supplierPart，并在 reason 里一句话说明。Agent 会先到网上找这个型号的数据手册来学它，找不到再按库里的符号引脚和模型对它的了解学，那样会在结果里标明未经数据手册核对。封装等别的条件明显不符时不要选。',
  '只是名字里带着这个词的（模块、评估板、别的型号、改了后缀的兼容片），或者拿不准是不是同一个型号时不要选：supplierPart 输出 null，并在 reason 里说明。只能从候选里选。',
  '只输出 JSON：{ "supplierPart": "C…" 或 null, "reason": "…" }。',
].join('\n');
// The same question asked before a datasheet is looked for elsewhere: one the user gave, or one on the web.
const GIVEN_INSTRUCTIONS = [
  '你是 wish2pcb 的器件选型助手。input.need 是电路需要的器件，input.candidates 是器件库里搜到的候选。',
  '只做一件事：候选里有没有型号正是需要的那一个（候选的 partName 或 manufacturerPart 与需要里的型号相同，例如需要 XL6009，候选也是 XL6009）。有就输出它的 supplierPart，并在 reason 里一句话说明；Agent 会用用户给出的数据手册，或者到网上找这个型号的数据手册，把它学会。',
  '只是名字里带着这个词的（模块、评估板、别的型号、改了后缀的兼容片），或者拿不准是不是同一个型号时输出 null，并在 reason 里说明。只能从候选里选。',
  '只输出 JSON：{ "supplierPart": "C…" 或 null, "reason": "…" }。',
].join('\n');

const TAVILY_SEARCH = 'https://api.tavily.com/search';

/**
 * Tavily's web search over its REST API. With a key the search is on that key's quota; with none Tavily is asked
 * keyless, which it rate-limits (it answered from here that way on 2026-12-17). Returns { title, url, snippet } for
 * every hit.
 */
async function searchTheWeb(query, { apiKey, fetchImpl, timeoutMs = 60000 } = {}) {
  const response = await fetchImpl(TAVILY_SEARCH, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : { 'X-Tavily-Access-Mode': 'keyless' }) }, signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ query, max_results: 10 }),
  });
  const payload = await response.json().catch(() => ({}));
  // Tavily says why it refused in detail: an object with an error, a string, or (a malformed request) a list of field errors.
  const detail = payload?.detail;
  const reason = typeof detail === 'string' ? detail : Array.isArray(detail) ? detail.map(item => item?.msg).join(' ') : detail?.error;
  if (!response.ok) throw new Error(`HTTP ${response.status}${reason ? ` ${reason}` : ''}`);
  return (Array.isArray(payload.results) ? payload.results : []).flatMap(item => (typeof item?.url === 'string' && /^https?:\/\//i.test(item.url) ? [{ title: String(item.title ?? ''), url: item.url, snippet: String(item.content ?? '') }] : []));
}

/**
 * The names a part's datasheet goes by: its own number, then its family's. What comes before the first hyphen is the
 * family, when it still says what the part is: WS2812B-B-T is described in the WS2812B datasheet and
 * STC8G1K08-36I-SOP16 in the STC8G1K08 one. A package or version tacked onto a number that has no hyphen comes off
 * too, a package letter with its number (XL6009E1 is in the XL6009 one, STM32F103C8T6 in the STM32F103C8 one). A
 * version letter after a digit stays where it is: MT3608B and TP4056X are parts of their own. Asked of Tavily on
 * 2026-12-17, "HT7333-A datasheet pdf" turned up no PDF at all and "TP4056-MS datasheet pdf" pages only: their
 * datasheets are found as HT7333 and TP4056.
 */
const datasheetNames = part => {
  const stem = part.split(/[-/]/)[0];
  const family = stem !== part && stem.length >= 4 && /\d/.test(stem) ? stem : part.replace(/[A-Z]\d+$/i, '');
  const names = [part, family].filter(name => name.length >= 4 && /\d/.test(name));
  return names.length ? [...new Set(names)] : [part];
};

/**
 * Links on the web that may be the datasheet of a part the library lists without one. A link straight to a PDF that
 * names the part is tried first, then a PDF naming its family, then a page naming either; hits that name neither are
 * left alone, for a search for one part number turns up its relatives as readily. Says why nothing was looked for
 * when nothing was.
 */
async function datasheetsOnTheWeb(candidate, searchWeb) {
  const part = String(candidate.manufacturerPart ?? candidate.partName ?? candidate.title ?? '').replace(/_C\d+\s*$/i, '').trim();
  const found = { part, queries: [], hits: [], note: null };
  if (!part) return { ...found, note: '库里的这个器件没有型号，没法到网上找。' };
  if (!searchWeb) return { ...found, note: '这次运行没有联网搜索，网上没有找。' };
  const [own, family] = datasheetNames(part);
  // 0: a PDF naming the part itself; 1: a PDF naming its family; 2: a page naming either; 3: another part's.
  const rank = hit => {
    const text = `${hit.url} ${hit.title}`.toUpperCase();
    const pdf = /\.pdf(\?|$)/i.test(hit.url);
    if (text.includes(own.toUpperCase())) return pdf ? 0 : 2;
    return family && text.includes(family.toUpperCase()) ? (pdf ? 1 : 2) : 3;
  };
  try {
    for (const query of [`${part} datasheet pdf`, family ? `${family} datasheet pdf` : `${part} 数据手册`]) {
      found.queries.push(query);
      for (const hit of await searchWeb(query)) if (!found.hits.some(item => item.url === hit.url)) found.hits.push(hit);
      // One query is enough when it turned up a PDF that names the part itself. A PDF that names only its family may
      // be anyone's copy of it: so the family is asked for as well, and the maker's own document is usually in that
      // answer (asked of Tavily on 2026-12-17, "STC8G1K08-36I-SOP8 datasheet pdf" turned up a distributor's copy and
      // no more; the maker's two PDFs came for "STC8G1K08 datasheet pdf").
      if (found.hits.some(hit => rank(hit) === 0)) break;
    }
  } catch (error) {
    return { ...found, hits: [], note: `网上搜索没有成功：${error.message}` };
  }
  found.hits = found.hits.filter(hit => rank(hit) < 3).sort((one, other) => rank(one) - rank(other)).slice(0, 4);
  if (!found.hits.length) found.note = found.queries.length ? '网上没有搜到它的数据手册。' : null;
  return found;
}
// Keys of the catalog's own bookkeeping, which say nothing about what a part is.
const BOOKKEEPING =/^(3D Model|Name$|Designator|Add into BOM|Convert to PCB|Supplier$|Footprint|Symbol|Datasheet|Data Sheet|Supplier Part|Manufacturer|Mfr\.|Description|Supplier Footprint|Attribute|Image|Library Path)/i;
/** The catalog's parameters of a part, as it lists them: the title of many a part is its number alone. */
const parametersOf = candidate => Object.fromEntries(Object.entries(candidate.attributes ?? {})
  .filter(([key, value]) => !BOOKKEEPING.test(key) && String(value).trim() !== '')
  .map(([key, value]) => [key, String(value).slice(0, 80)])
  .slice(0, 20));
const brief = candidate => ({
  supplierPart: candidate.partNumber,
  title: candidate.description ?? null,
  partName: candidate.partName ?? null,
  manufacturer: candidate.manufacturer ?? null,
  manufacturerPart: candidate.manufacturerPartNumber ?? null,
  pinCount: candidate.pinCount ?? null,
  footprint: candidate.footprint ?? null,
  // Two real lookups on 2026-12-11 refused every display they found: the titles were SC56-11GWA and GS5611ASR-G,
  // and the catalog parameters that say one-digit, 0.56 inch, common cathode were not shown.
  parameters: parametersOf(candidate),
  // Knowledge comes from the datasheet: a part the library holds none for cannot be learned.
  datasheet: typeof candidate.datasheet === 'string' && candidate.datasheet.trim() !== '',
});

/**
 * Teaches the Agent a device a design needs and its catalog does not have. The need becomes library search
 * terms, the model picks one of the parts the library returned, and the onboarder learns it from its datasheet
 * and checks its pins against the library symbol. A part is only usable once that check passed. A datasheet is
 * taken where the user gave one (with the request or in an answer), then where the library links one, then from the
 * web; a part the library lists without a datasheet is last learned from its symbol, marked unchecked. Everything
 * that was considered comes back, so a device that cannot be found is reported with what was closest.
 */
function createDeviceLearner({
  sessionId,
  executable = process.env.LCEDA_PRO_BIN || 'lceda-pro',
  invoke = spawnSync,
  fetchImpl = fetch,
  apiKey = process.env.OPENAI_API_KEY,
  model = process.env.OPENAI_MODEL,
  baseUrl = process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
  // A design round or a datasheet read can take minutes on a service that thinks before it answers.
  timeoutMs = 300000,
  // No hard filter here: the model chooses from what the library returned. The search still needs a requirement object.
  // A page is twenty hits, the most the library gives at once.
  search = (query, { offset = 0 } = {}) => searchAndSelect({ sessionId, query, requirement: {}, executable, invoke, limit: 20, offset }).candidates,
  onboard = createDeviceOnboarder({ sessionId, executable, invoke, fetchImpl, apiKey, model, baseUrl, timeoutMs }),
  tavilyApiKey = process.env.TAVILY_API_KEY ?? '',
  // The web, for a datasheet the library does not link: Tavily, keyless when no key is given. null keeps a run offline.
  searchWeb = query => searchTheWeb(query, { apiKey: tavilyApiKey, fetchImpl }),
} = {}) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) throw new TypeError('sessionId is required; select an alive lceda-pro session explicitly.');
  const ask = async (schema, name, instructions, context) => {
    try {
      return (await createResponsesParser({ apiKey, model, baseUrl, fetchImpl, timeoutMs, schema, schemaName: name, instructions, input: () => JSON.stringify(context) })(null)).requirements;
    } catch (error) {
      // Output the Agent cannot read, or a response with no text in it, counts as "nothing chosen"; anything else is the run's to report.
      if (/模型输出不是有效 JSON|模型响应缺少 output_text/.test(error.message)) return null;
      throw error;
    }
  };

  return async function learn(needs, { datasheets = [] } = {}) {
    const given = datasheets.map(source => String(source ?? '').trim()).filter(Boolean);
    const results = [];
    for (const need of [...new Set(needs.map(need => String(need).trim()).filter(Boolean))]) {
      const outcome = { need, queries: [], candidates: [], choice: null, onboarding: null, status: 'not_found', reason: null };
      try {
        const suggested = await ask(QUERIES_SCHEMA, 'device_search_queries', QUERIES_INSTRUCTIONS, { need });
        outcome.queries = (Array.isArray(suggested?.queries) ? suggested.queries : []).map(query => String(query).trim()).filter(Boolean).slice(0, 3);
        const look = async (query, offset) => {
          // The library search is read-only; a query that fails is one fewer place looked, not the end.
          const candidates = await Promise.resolve(search(query, { offset })).catch(error => { outcome.searchError = error.message; return []; });
          for (const candidate of Array.isArray(candidates) ? candidates : []) {
            if (typeof candidate?.partNumber === 'string' && !outcome.candidates.some(item => item.supplierPart === candidate.partNumber)) outcome.candidates.push(brief(candidate));
          }
        };
        for (const query of outcome.queries) await look(query, 0);
        // The library lists user-contributed parts, which carry no datasheet, before the real ones: asked for a
        // seven-segment display on 2026-12-12, it showed five of them and nothing else. Further pages are asked for
        // until something learnable turns up, two more pages for each search term.
        for (let page = 1; page <= 2 && outcome.queries.length && !outcome.candidates.some(candidate => candidate.datasheet); page += 1) {
          for (const query of outcome.queries) await look(query, 20 * page);
        }
        if (!outcome.candidates.length) {
          outcome.reason = outcome.queries.length ? '器件库里没有搜到候选。' : '没有想出可用的搜索词。';
          results.push(outcome);
          continue;
        }
        // A part the library holds a datasheet for is learned from the datasheet, and those are offered first: the
        // first real run lost three of its five rounds to the model picking parts without datasheets first. One the
        // library lists by name but holds no datasheet for (XL6009 on 2026-12-17) is offered next on its own terms.
        const learnable = outcome.candidates.filter(candidate => candidate.datasheet);
        const withoutDatasheet = outcome.candidates.filter(candidate => !candidate.datasheet);
        if (!learnable.length) outcome.reason = '器件库里搜到的候选都没有数据手册。';
        const tried = [];
        // Learns one candidate one way and keeps what came of it. Returns whether the part can be used now, and why not.
        // What the onboarder would have asked a person (a missing datasheet, an ambiguous part) is the reason here.
        const attempt = async (candidate, way) => {
          outcome.choice = candidate;
          const learned = await onboard({ lcsc: candidate.supplierPart, ...way });
          // What the onboarder would ask a person standing at its own entry, the reply for a datasheet, is left out: in
          // a design the Agent never asks for one, and the model took to putting that very request to the user.
          const withoutAsking = text => String(text ?? '').replace(/[。；]?\s*请回复数据手册 PDF 的链接或本地路径。?/g, '').replace(/[；;]\s*$/, '').trim() || '没能拿到数据手册';
          const why = withoutAsking(learned?.reason ?? learned?.questions?.[0] ?? (learned?.crossCheck ? `数据手册提取的引脚与器件库符号没有对上（${learned.status}）。` : `入库没有成功（${learned?.status ?? '没有结果'}）。`));
          const ok = learned?.status === 'learned';
          tried.push({ supplierPart: candidate.supplierPart, status: learned?.status ?? 'failed', ...way, reason: ok ? null : why });
          outcome.onboarding = { status: learned?.status ?? 'failed', reason: learned?.reason ?? null, crossCheck: learned?.crossCheck ?? null, entryPath: learned?.entryPath ?? null, runId: learned?.runId ?? null, ...(way.fromSymbol ? { fromSymbol: true } : {}), ...(way.datasheetOrigin ? { datasheetOrigin: way.datasheetOrigin } : {}), ...(learned?.datasheet ? { datasheet: learned.datasheet } : {}), ...(learned?.unverified ? { unverified: true } : {}), ...(learned?.kept ? { kept: learned.kept } : {}) };
          if (ok) { outcome.status = 'learned'; outcome.reason = null; }
          return { ok, why };
        };
        // A datasheet the user gave comes before everything: the library's own link, the web. Only the very part is
        // learned from it, never a stand-in.
        if (given.length) {
          const picked = await ask(CHOICE_SCHEMA, 'device_choice', GIVEN_INSTRUCTIONS, { need, candidates: outcome.candidates });
          const veryPart = outcome.candidates.find(candidate => candidate.supplierPart === picked?.supplierPart) ?? null;
          let last = { ok: false, why: '' };
          for (const datasheet of veryPart ? given : []) { last = await attempt(veryPart, { datasheet, datasheetOrigin: 'user' }); if (last.ok) break; }
          if (last.ok) { results.push(outcome); continue; }
          if (veryPart) outcome.givenDatasheet = last.why;
        }
        // The model picks, the onboarder tries, and a candidate that could not be learned is set aside for the next
        // pick, three picks at most. A real run of an LED lamp was refused its 1 W LED because the first candidate
        // turned out to be an addressable colour LED, and the model then lit the lamp with a red indicator LED.
        const refused = [];
        for (let pick = 0; pick < 3 && learnable.length > refused.length; pick += 1) {
          const offered = learnable.filter(candidate => !refused.some(item => item.supplierPart === candidate.supplierPart));
          const picked = await ask(CHOICE_SCHEMA, 'device_choice', CHOICE_INSTRUCTIONS, { need, candidates: offered, rejected: refused });
          // Only a part the library actually returned can be chosen.
          outcome.choice = offered.find(candidate => candidate.supplierPart === picked?.supplierPart) ?? null;
          if (!outcome.choice) {
            outcome.reason = picked?.reason?.trim() || '候选里没有满足需要的器件。';
            break;
          }
          const last = await attempt(outcome.choice, {});
          if (last.ok) break;
          refused.push({ supplierPart: outcome.choice.supplierPart, title: outcome.choice.title, reason: last.why });
          outcome.status = 'not_learned';
          outcome.reason = last.why;
        }
        // Looks for the part's datasheet on the web and learns the part from the first link that works. Says what came
        // of it: why nothing was found, or why the last link tried was refused. Nothing is said of a run kept offline.
        const fromTheWeb = async candidate => {
          const web = await datasheetsOnTheWeb(candidate, searchWeb);
          outcome.web = { part: web.part, queries: web.queries, links: web.hits.map(hit => hit.url), note: web.note };
          let last = { ok: false, why: '没有试过' };
          for (const hit of web.hits) { last = await attempt(candidate, { datasheet: hit.url, datasheetOrigin: 'web' }); if (last.ok) break; }
          return { ...last, note: web.queries.length ? web.note ?? last.why : null };
        };
        // The library links a datasheet for the very part and that one cannot be read: the library's file for STC8G1K08
        // is the maker's 45 MB book, which is no datasheet, and seven lookups of a strip controller's wish failed on
        // it on 2026-12-17 while the maker's own 3.7 MB manual sits on its site. So the datasheet is looked for on the
        // web, as it is for a part the library links none for, and what is found is checked like any other.
        if (outcome.status !== 'learned') {
          // Only a part that could not be read is tried again elsewhere; one whose pins did not line up with the library
          // symbol was read.
          const unread = tried.filter(item => item.status !== 'learned_needs_review' && item.reason);
          const unreadable = learnable.filter(candidate => unread.some(item => item.supplierPart === candidate.supplierPart));
          if (unreadable.length) {
            const picked = await ask(CHOICE_SCHEMA, 'device_choice', GIVEN_INSTRUCTIONS, { need, candidates: unreadable });
            const veryPart = unreadable.find(candidate => candidate.supplierPart === picked?.supplierPart) ?? null;
            if (veryPart) {
              const last = await fromTheWeb(veryPart);
              if (last.ok) { outcome.choice = veryPart; results.push(outcome); continue; }
              // Nothing is added for a run kept offline: the library's own reason says it all.
              if (last.note) outcome.reason = [outcome.reason, `库里的数据手册读不了（${[...new Set(unread.map(item => item.reason))].map(text => String(text).replace(/[。.\s]+$/, '')).join('；')}），到网上找：${last.note}`].filter(Boolean).map(text => String(text).replace(/[。.\s]+$/, '')).join('；');
            }
          }
        }
        // The library lists the very part by name and gives no datasheet for it: the datasheet is looked for on the
        // web, and what is found is checked like any other. What is not found is learned from the symbol, with what the
        // model knows of the part around it. Six runs of a boost module asked for XL6009 were talked into MT3608
        // before this (2026-12-14). Only the part itself may be taken either way.
        const datasheetReason = outcome.reason;
        if (outcome.status !== 'learned' && withoutDatasheet.length) {
          const picked = await ask(CHOICE_SCHEMA, 'device_choice', SYMBOL_CHOICE_INSTRUCTIONS, { need, candidates: withoutDatasheet });
          const veryPart = withoutDatasheet.find(candidate => candidate.supplierPart === picked?.supplierPart) ?? null;
          outcome.choice = veryPart;
          if (!veryPart) outcome.reason = [datasheetReason, picked?.reason?.trim()].filter(Boolean).map(text => text.replace(/[。.\s]+$/, '')).join('；') || null;
          else {
            const webbed = await fromTheWeb(veryPart);
            const last = webbed.ok ? webbed : await attempt(veryPart, { fromSymbol: true });
            outcome.status = last.ok ? 'learned' : 'not_learned';
            outcome.reason = last.ok ? null : `${datasheetReason ? `${datasheetReason.replace(/[。.\s]+$/, '')}；` : ''}库里有 ${veryPart.supplierPart} ${veryPart.title ?? ''}，但没有它的数据手册${webbed.note ? `，${webbed.note.replace(/[。.\s]+$/, '')}` : ''}，按库里的符号学没有成功：${last.why}`;
          }
        }
        // What each candidate came to is kept when more than one was tried.
        if (tried.length > 1) outcome.attempts = tried;
      } catch (error) {
        outcome.status = 'failed';
        outcome.reason = error.message;
      }
      results.push(outcome);
    }
    return results;
  };
}

/** What the circuit model is told about a device that could not be had, with what was closest. */
function notFoundMessage(outcome) {
  // At most a dozen, the learnable ones first: a search that paged through user-contributed parts lists many more.
  const considered = [...outcome.candidates].sort((a, b) => Number(b.datasheet) - Number(a.datasheet)).slice(0, 12).map(candidate => `${candidate.supplierPart} ${candidate.title ?? ''}`.trim()).join('、') || '没有搜到候选';
  const reason = String(outcome.reason ?? '原因未知').replace(/[。.\s]+$/, '');
  // The candidates are named so the model can see what exists, but none of them was learned: a real run took
  // one of these numbers and filled it straight in, and lost a round to it.
  return `没有找到可用的“${outcome.need}”：${reason}。考虑过的候选：${considered}。这些候选 Agent 都没有学会，不能把它们的编号直接填进 supplierPart；请放宽要求、换一种写法重新写 need，或者换一种用可用器件能实现的方案。如果这个器件无可替代，就保留 need。`;
}

module.exports = { createDeviceLearner, datasheetsOnTheWeb, notFoundMessage, searchTheWeb };
