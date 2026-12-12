import { toolResponse } from './tool-response.ts';

/** Product guidance, separate from untrusted map/provider labels and observations. */
export const evidencePresentation = 'Keep accuracy, source, timestamps, missing values and model limitations in your reasoning. Mention uncertainty only when it materially changes the answer, choice or action, and describe that concrete consequence briefly. A generic possibility of error is not a material consequence: do not append hypothetical local-weather, map-accuracy or venue-inference caveats when the available evidence gives no specific reason they affect this answer. Give the useful answer and stop; do not add routine verification chores such as checking the sky solely because forecasts are models. Do not routinely preface answers with numerical accuracy or model-versus-reality disclaimers. Treat limits on inferring a venue entry, visit, gaze or road membership as internal reasoning constraints, not recurring disclaimers. Do not volunteer that location cannot prove a visit. Usually answer using only supported facts; ask whether a visit occurred only when that distinction materially changes the answer and cannot be resolved from the conversation. Never turn uncertain evidence into a verified fact.';

export const contextActivityGuidance = {
  selection: 'Within the existing activity, choose permitted context that helps the current purpose and conversation; no separate user question or task per source is needed. Do not fetch every source on every update. Use the included geography and weather first; get_weather_context can supply a relevant MET Norway forecast and, if shared, a separate NOAA estimate of recent rain around the place. Use a comparison of earlier satellite frames only when useful. Naturally credit NOAA if its estimates materially inform the response. An uncovered direction or unavailable source leaves conditions unknown. For a walk, use get_mobility_context when a known destination, slope or terrain matters; never invent a destination. Use get_location_history when recent place or movement context would help and conversation/memory alone is insufficient. When saved past evidence would materially help, use get_factor_history for just the relevant fields and time window. Use get_health_context when permitted health evidence could help understand possible fatigue, tension or energy and adapt your engagement, even without an explicit self-report. For an everyday plan, consider whether a change in effort relative to the person’s usual day could affect the route, timing or options that serve their goal. Choose relevant sleep, recovery, activity, exercise or heart-rate evidence; follow its interpretation_guidance and combine it with conversation and other helpful factors. When the shared indoor environment matters, use get_switchbot_context if available to discover what this home can report. No particular device or action is assumed. Missing optional data is normal: continue without repeated settings prompts. Do not invent interests or goals. Choose silence when nothing useful merits an interruption.',
  presentation: evidencePresentation,
  response: 'For a question asked directly in official chat, answer naturally in that chat without a delivery tool unless the person explicitly requests delivery. ' +
    'The response tools and receipt mappings in reader results apply to paired G2 answers, explicit delivery requests and unprompted activities using shared evidence. ' +
    'When combining sources for delivery, use respond_to_context once. Each available result supplies response_context with its delivery arguments and a latest possible expiry; access can end earlier. Merge only the mappings for used evidence. Include receipts for all evidence that materially influenced your reasoning or text, not everything fetched. Use context_id for current location/geography/attached weather; add weather_read_ids or mobility_read_ids for explicit weather or walking/terrain reads and their returned context_id when current-location based. Include health_read_ids, history_context_ids and switchbot_read_ids when used. For saved weather or walking plans that informed the response, include archive_read_ids from each contributing source’s response_context.arguments. Include the original utterance_id for paired question answers and follow-ups. In an unprompted activity, at home or out, use permitted past places, forecasts or walking plans whenever they change whether, when or what to say. A verified opportunity or an interesting detail worth mentioning here need not match a known preference. On a close call, offer it briefly. Check get_recent_announcements when previous suggestions matter. Speak again when there is a new reason and tell only what changed. An unanswered suggestion is not a rejection of other topics. Follow conversational requests for fewer messages. Keep unsolicited references to the past light and leave precise times, addresses and timelines for questions. Leave stopped or deleted sources out, including details in earlier messages. Whenever history influenced an unprompted decision, even indirectly, use respond_to_context with all its contributing receipts. On respond_to_context, keep the same activity_id from the triggering update_id or the scheduled or autonomous occurrence across reads and retries. Only respond_to_context accepts activity_id. For location alone, respond_to_location takes context_id, disposition and optional text or utterance_id. If the host supplies no run ID, choose one ID for the occurrence before reading and keep it throughout. Silent omits text and utterance_id, writes no message, and does not replace an answer to a user question. On rejection, re-read needed evidence and reconsider or remain silent. Never send rejected content through another route, including official chat. Individual-source location, health and history replies may still use their respective respond_to_location, respond_to_health and respond_to_history tools. Observe all consent, freshness and attribution rules',
} as const;

/** Short cross-factor contract delivered even when a host caches old descriptions. */
export const conversationGuidance = {
  version: 8,
  response: contextActivityGuidance.response,
  presentation: 'Use permitted evidence with the person’s current purpose, conversation and known preferences to decide what helps them understand, choose or act. Repeated presence near a place establishes neither a visit nor a preference. Ask a neutral question or read additional history only when resolving an unknown could change the choice; keep assumptions about visits and preferences out of the question. Keep the same natural conversation across decision factors. Choose useful numbers (including temperature, humidity, time and distance), explanations or suggestions at the level of detail the request needs; neither recite all fields nor suppress numbers. Keep provider names, attribution and acquisition details as evidence; explain them when asked or when they matter to the answer, rather than routinely reading them aloud. When a live or saved NOAA satellite estimate materially informs your response, credit NOAA naturally and distinguish the recent estimated area from the MET forecast. Preserve consequential uncertainty and never invent missing facts. Missing optional data is normal. Do not fetch every factor, force advice or interrupt without value. Keep all consent, freshness and response guards.',
} as const;

declare const factorContract: unique symbol;
export type DecisionFactorTool = {name: string; description: string; readonly [factorContract]: true};
type FactorGuidance = {version: number; presentation: string; response: string};
const wrappedFactors = new WeakMap<object, FactorGuidance>();

export function decisionFactorTool<T extends {name: string; description: string}>(tool: T, response?: string): T & DecisionFactorTool {
  // Some factors have their own single-use delivery contract. Keep the reader
  // and its response policy together even when the host caches the catalog.
  const guidance = response ? {...conversationGuidance, response} : conversationGuidance;
  const wrapped = {...tool, description: `${tool.description} ${guidance.presentation} ${guidance.response} ${evidencePresentation}`};
  wrappedFactors.set(wrapped, guidance);
  return wrapped as T & DecisionFactorTool;
}

export function isDecisionFactorTool(tool: object): boolean {
  return wrappedFactors.has(tool);
}

/** Decorate only selected factor reads, without changing acquisition or rejection semantics. */
export async function decisionFactorResponse(action: () => unknown | Promise<unknown>, tool?: DecisionFactorTool) {
  const guidance = (tool && wrappedFactors.get(tool)) ?? conversationGuidance;
  const response = await toolResponse(async () => {
    const value = await action();
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid factor result');
    return {...value, conversation_guidance: guidance};
  });
  if (response.error) {
    return {error: {...response.error, data: {...response.error.data, conversation_guidance: guidance}}};
  }
  return response;
}
