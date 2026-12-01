/**
 * #7690 — one web search through Gemini with Grounding with Google Search.
 *
 * The rest of the product reads search results as (title, url, snippet), the
 * shape Tavily gave. Gemini answers with its own text plus grounding metadata:
 * the web pages it used (`groundingChunks`) and which sentence of its answer
 * each page supports (`groundingSupports`). One result per page is rebuilt
 * from that: its title, its real address, and the supported sentences as the
 * snippet. Gemini's own summary is never passed on as a result, for the same
 * reason Tavily's `answer` is not (webSearch.ts, the officeholder rule).
 *
 * Grounded page addresses come back as Google redirect links; each is followed
 * once, without reading the page, so the model is handed the page's own
 * address (fetch_page and „name it with its full link" both need it).
 */

const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
// 27 Oct: a key made after 18 Sep gets 404 on gemini-2.5-flash ("no longer
// available to new users"); the error itself names this one.
const DEFAULT_MODEL = 'gemini-3.8-flash';
/**
 * Ops, 1 Dec 01:08Z: after midnight about 26 of 32 grounded searches were
 * aborted at 20 s and answered by the fallback instead. A grounded search runs
 * Google and then writes; 20 s was too short for most of them. Each call's
 * time is logged (geminiSearch) so this can be set from what it measures.
 */
const SEARCH_TIMEOUT_MS = 40_000;
const REDIRECT_TIMEOUT_MS = 4_000;
const MAX_RESULTS = 5;
const SNIPPET_CHARS = 600;
const REDIRECT_HOST = 'vertexaisearch.cloud.google.com';

const SEARCH_INSTRUCTION =
  'Search the web for the query below. Report what the sources say, one short paragraph per ' +
  'source, keeping every name, job title, organisation and date exactly as the source writes ' +
  'it. Do not add anything the sources do not say.\n\nQuery: ';

export interface GeminiHit {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
}

interface GroundingChunk {
  web?: { uri?: string; title?: string };
}

interface GroundingSupport {
  segment?: { text?: string };
  groundingChunkIndices?: number[];
}

export interface GeminiResponse {
  candidates?: {
    content?: { parts?: { text?: string }[] };
    groundingMetadata?: {
      groundingChunks?: GroundingChunk[];
      groundingSupports?: GroundingSupport[];
    };
  }[];
}

export class GeminiSearchError extends Error {}

/** The Gemini model a search runs on; also booked on its usage row. */
export function geminiModel(): string {
  return process.env.GEMINI_SEARCH_MODEL?.trim() || DEFAULT_MODEL;
}

/** Pure: the pages a grounded answer used, each with the sentences it supports. */
export function groundedHits(data: GeminiResponse): GeminiHit[] {
  const meta = data.candidates?.[0]?.groundingMetadata;
  const chunks = meta?.groundingChunks ?? [];
  const sentences = chunks.map((): string[] => []);
  for (const support of meta?.groundingSupports ?? []) {
    const text = support.segment?.text?.trim() ?? '';
    if (text === '') continue;
    for (const i of support.groundingChunkIndices ?? []) sentences[i]?.push(text);
  }
  const hits: GeminiHit[] = [];
  chunks.forEach((chunk, i) => {
    const url = chunk.web?.uri ?? '';
    if (url === '') return;
    hits.push({
      title: chunk.web?.title ?? '',
      url,
      snippet: [...new Set(sentences[i])].join(' ').slice(0, SNIPPET_CHARS),
    });
  });
  return hits.slice(0, MAX_RESULTS);
}

/** A Google redirect link becomes the page's own address; anything else is kept as it is. */
async function pageAddress(url: string): Promise<string> {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return url;
  }
  if (host !== REDIRECT_HOST) return url;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REDIRECT_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      redirect: 'manual',
      signal: controller.signal,
    });
    return response.headers.get('location') ?? url;
  } catch {
    return url;
  } finally {
    clearTimeout(timer);
  }
}

/** Pure: the text of a grounded answer, its parts joined. */
export function answerText(data: GeminiResponse): string {
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  return parts
    .map((part) => part.text ?? '')
    .join('')
    .trim();
}

/** Each hit with its page's own address in place of a Google redirect link. */
export async function withPageAddresses(hits: readonly GeminiHit[]): Promise<GeminiHit[]> {
  const addresses = await Promise.all(hits.map((h) => pageAddress(h.url)));
  return hits.map((h, i) => ({ ...h, url: addresses[i] }));
}

/** One call with Grounding with Google Search. Throws GeminiSearchError when Gemini cannot answer. */
/**
 * Ops, 1 Dec 03:08Z: with 40 s, about 3 in 10 grounded searches still ran out,
 * the median at 26 s — Gemini is slow, not the odd straggler. A Gemini 3 model
 * thinks before it answers by default; a search that only reports its sources
 * needs little of that, so it is asked to think little. If the model refuses
 * the setting (a 400), the call is made again without it and it is not sent
 * again: a wrong guess here must never cost every search.
 */
const LOW_THINKING = { thinkingConfig: { thinkingLevel: 'low' } };
const BAD_REQUEST = 400;
let thinkingSettingRefused = false;

/** Pure: the request body, with the low-thinking setting unless the model refused it. */
export function groundedBody(prompt: string, withThinkingSetting: boolean): string {
  return JSON.stringify({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    tools: [{ google_search: {} }],
    ...(withThinkingSetting && { generationConfig: LOW_THINKING }),
  });
}

async function post(apiKey: string, body: string, signal: AbortSignal): Promise<Response> {
  return fetch(`${GEMINI_ENDPOINT}/${geminiModel()}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    signal,
    body,
  });
}

export async function groundedCall(
  prompt: string,
  apiKey: string,
  timeoutMs: number = SEARCH_TIMEOUT_MS,
): Promise<GeminiResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const withSetting = !thinkingSettingRefused;
    let response = await post(apiKey, groundedBody(prompt, withSetting), controller.signal);
    if (withSetting && response.status === BAD_REQUEST) {
      thinkingSettingRefused = true;
      // eslint-disable-next-line no-console
      console.warn('[web-search] gemini refused the low-thinking setting; calling without it');
      response = await post(apiKey, groundedBody(prompt, false), controller.signal);
    }
    if (!response.ok) {
      throw new GeminiSearchError(`Gemini error ${response.status}: ${await response.text()}`);
    }
    return (await response.json()) as GeminiResponse;
  } catch (err) {
    if (err instanceof GeminiSearchError) throw err;
    throw new GeminiSearchError((err as Error).message);
  } finally {
    clearTimeout(timer);
  }
}

/** One grounded search. Throws GeminiSearchError when Gemini cannot answer; the caller decides what follows. */
export async function geminiSearch(query: string, apiKey: string): Promise<GeminiHit[]> {
  const started = Date.now();
  try {
    const data = await groundedCall(SEARCH_INSTRUCTION + query, apiKey);
    // eslint-disable-next-line no-console
    console.info(`[web-search] gemini answered in ${Date.now() - started} ms`);
    return await withPageAddresses(groundedHits(data));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.info(`[web-search] gemini gave up after ${Date.now() - started} ms`);
    throw err;
  }
}
