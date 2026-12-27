import { AppConfig } from '../../config.js';
import { TomatoDatabase } from '../../db/database.js';
import { AppError, AuthActor, nowIso } from '../../types.js';
import { SupportTools, ToolCallRecord } from './tools.js';

export interface SupportAnswer {
  answer: string;
  order_id: string | null;
  grounded_status: string | null;
  delay_reason: string | null;
  is_delayed: boolean;
  eta_seconds: number | null;
  tool_calls: ToolCallRecord[];
  confidence: 'grounded' | 'no_order_found';
  provider: string;
}

const ORDER_ID_REGEX = /\bord_[a-zA-Z0-9]+\b/;

/**
 * Grounded AI Support Agent.
 *
 * Always invokes real read-only tool calls against live DB + GeoStore state first.
 * Never invents order statuses, rider locations, or ETAs.
 *
 * If GEMINI_API_KEY is configured, uses Gemini to polish the final response strictly from tool outputs;
 * otherwise runs the deterministic grounded response synthesizer so evals and offline deployments
 * always get fast, accurate, zero-hallucination answers with full tool_calls traceability.
 */
export class SupportAgent {
  private readonly tdb: TomatoDatabase;
  private readonly tools: SupportTools;
  private readonly config: AppConfig;

  constructor(tdb: TomatoDatabase, tools: SupportTools, config: AppConfig) {
    this.tdb = tdb;
    this.tools = tools;
    this.config = config;
  }

  public async ask(
    actor: AuthActor,
    question: string,
    explicitOrderId?: string,
  ): Promise<SupportAnswer> {
    const toolCalls: ToolCallRecord[] = [];
    const matchedId = explicitOrderId ?? question.match(ORDER_ID_REGEX)?.[0] ?? null;

    let orderId = matchedId;
    if (!orderId && actor.role === 'customer') {
      const latest = this.tdb.db
        .prepare('SELECT id FROM orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(actor.sub) as { id: string } | undefined;
      orderId = latest?.id ?? null;
    }

    if (!orderId) {
      const result: SupportAnswer = {
        answer:
          'I could not find an order to check. Please provide your order ID (for example: ord_...) so I can look up its real-time status.',
        order_id: null,
        grounded_status: null,
        delay_reason: null,
        is_delayed: false,
        eta_seconds: null,
        tool_calls: [],
        confidence: 'no_order_found',
        provider: 'deterministic-tools',
      };
      this.logSupport(actor, result, question);
      return result;
    }

    // 1. Always execute real get_order_status tool call
    let statusResult: Record<string, unknown>;
    try {
      statusResult = this.tools.getOrderStatus(orderId, actor);
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 404) {
        const notFound: SupportAnswer = {
          answer: `I checked our system and could not find any order with ID ${orderId}. Please double-check the order ID.`,
          order_id: orderId,
          grounded_status: null,
          delay_reason: null,
          is_delayed: false,
          eta_seconds: null,
          tool_calls: [
            {
              tool: 'get_order_status',
              args: { order_id: orderId },
              result: { found: false, error: 'ORDER_NOT_FOUND' },
            },
          ],
          confidence: 'no_order_found',
          provider: 'deterministic-tools',
        };
        this.logSupport(actor, notFound, question);
        return notFound;
      }
      throw err;
    }

    toolCalls.push({
      tool: 'get_order_status',
      args: { order_id: orderId },
      result: statusResult,
    });

    // 2. Always execute rider/ETA + dispatch + delay classifier tools for grounded answers
    const riderResult = this.tools.getRiderAndEta(orderId, actor);
    toolCalls.push({
      tool: 'get_rider_and_eta',
      args: { order_id: orderId },
      result: riderResult,
    });

    const dispatchResult = this.tools.getDispatchStatus(orderId, actor);
    toolCalls.push({
      tool: 'get_dispatch_status',
      args: { order_id: orderId },
      result: dispatchResult,
    });

    const delayResult = this.tools.classifyDelayReason(orderId, actor);
    toolCalls.push({
      tool: 'classify_delay_reason',
      args: { order_id: orderId },
      result: delayResult as unknown as Record<string, unknown>,
    });

    const lowerQ = question.toLowerCase();
    if (lowerQ.includes('history') || lowerQ.includes('timeline') || lowerQ.includes('when')) {
      const timelineResult = this.tools.getOrderTimeline(orderId, actor);
      toolCalls.push({
        tool: 'get_order_timeline',
        args: { order_id: orderId },
        result: timelineResult,
      });
    }

    // 3. Build strictly grounded answer (optional Gemini phrasing if key configured)
    let answer = this.composeGroundedAnswer(orderId, statusResult, riderResult, dispatchResult, delayResult, question);
    let provider = 'deterministic-tools';

    if (this.config.geminiApiKey) {
      const llmAnswer = await this.tryGeminiCompose(question, toolCalls);
      if (llmAnswer) {
        answer = llmAnswer;
        provider = 'gemini-grounded-tools';
      }
    }

    const finalResponse: SupportAnswer = {
      answer,
      order_id: orderId,
      grounded_status: String(statusResult.status),
      delay_reason: delayResult.reason,
      is_delayed: delayResult.is_delayed,
      eta_seconds: typeof statusResult.eta_seconds === 'number' ? statusResult.eta_seconds : null,
      tool_calls: toolCalls,
      confidence: 'grounded',
      provider,
    };

    this.logSupport(actor, finalResponse, question);
    return finalResponse;
  }

  private composeGroundedAnswer(
    orderId: string,
    status: Record<string, unknown>,
    rider: Record<string, unknown>,
    dispatch: Record<string, unknown>,
    delay: { reason: string; is_delayed: boolean; summary: string },
    question: string,
  ): string {
    const orderStatus = String(status.status);
    const paymentStatus = String(status.payment_status);
    const etaMin = typeof status.eta_minutes === 'number' ? status.eta_minutes : null;
    const distanceKm = typeof rider.distance_km === 'number' ? rider.distance_km : null;
    const riderId = typeof rider.rider_id === 'string' ? rider.rider_id : null;
    const expiredOffers = Number(dispatch.expired_offers ?? 0);
    const pendingOffer = dispatch.pending_offer as { rider_id?: string; expires_at?: string } | null;

    const parts: string[] = [`Order ${orderId} is currently ${orderStatus} (payment: ${paymentStatus}).`];

    if (orderStatus === 'PLACED') {
      if (paymentStatus !== 'PAID') {
        parts.push('It is waiting for payment confirmation before the restaurant can accept it.');
      } else {
        parts.push('Payment is confirmed and it is awaiting restaurant acceptance.');
      }
    } else if (orderStatus === 'ACCEPTED') {
      parts.push('The restaurant has accepted your order and is preparing it.');
      if (etaMin !== null) parts.push(`Estimated delivery time is about ${etaMin} min.`);
    } else if (orderStatus === 'READY') {
      if (riderId) {
        parts.push(
          `Rider ${riderId} is assigned and heading to the restaurant for pickup${etaMin !== null ? ` (ETA ~${etaMin} min` : ''}${distanceKm !== null ? `, ${distanceKm} km away` : ''}${etaMin !== null ? ')' : ''}.`,
        );
      } else if (pendingOffer?.rider_id) {
        parts.push(
          `Dispatch is currently offering the order to rider ${pendingOffer.rider_id}${expiredOffers > 0 ? ` (${expiredOffers} previous offer(s) timed out)` : ''}.`,
        );
      } else {
        parts.push(
          `The food is ready and we are actively searching for an available nearby rider${expiredOffers > 0 ? ` after ${expiredOffers} expired offer(s)` : ''}.`,
        );
      }
    } else if (orderStatus === 'PICKED_UP') {
      parts.push(
        `Rider ${riderId ?? ''} has picked up your order and is on the way${etaMin !== null ? ` (ETA ~${etaMin} min` : ''}${distanceKm !== null ? `, ${distanceKm} km remaining` : ''}${etaMin !== null ? ')' : ''}.`,
      );
    } else if (orderStatus === 'DELIVERED') {
      parts.push(`It was delivered at ${status.delivered_at ?? 'the recorded delivery time'}.`);
    } else if (orderStatus === 'CANCELLED') {
      parts.push(
        status.cancellation_reason
          ? `Reason: ${status.cancellation_reason}.`
          : 'This order has been cancelled.',
      );
    }

    const asksWhyLate =
      question.toLowerCase().includes('late') ||
      question.toLowerCase().includes('delay') ||
      question.toLowerCase().includes('slow') ||
      question.toLowerCase().includes('why') ||
      delay.is_delayed;

    if (asksWhyLate) {
      parts.push(`Delay check (${delay.reason}): ${delay.summary}`);
    }

    return parts.join(' ');
  }

  private async tryGeminiCompose(question: string, toolCalls: ToolCallRecord[]): Promise<string | null> {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(
        this.config.geminiApiKey!,
      )}`;
      const systemText =
        'You are Tomato customer support. Answer strictly using the provided tool_calls JSON. Never invent or guess any status, ETA, or rider detail not present in tool_calls. Keep the answer concise (2-3 sentences) and mention the exact order status.';
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemText }] },
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `Question: ${question}\n\nVerified tool_calls:\n${JSON.stringify(toolCalls)}`,
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      return text || null;
    } catch {
      return null;
    }
  }

  private logSupport(actor: AuthActor, result: SupportAnswer, question: string): void {
    try {
      this.tdb.db
        .prepare(
          `INSERT INTO support_logs (actor_id, order_id, question, answer, delay_reason, tool_calls_json, provider, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          actor.sub,
          result.order_id,
          question,
          result.answer,
          result.delay_reason,
          JSON.stringify(result.tool_calls),
          result.provider,
          nowIso(),
        );
    } catch {
      // Non-fatal audit logging failure
    }
  }
}
