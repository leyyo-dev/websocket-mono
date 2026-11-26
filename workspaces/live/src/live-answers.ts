import { asl, callLanguage, errorTexts, HIDDEN_ERROR_NAME, toErrorResult } from '@leyyo/core';
import type { WsAnswer } from '@leyyo/websocket';

/** The answers Live gives itself, as the WebSocket server writes those of its handlers. */
export interface LiveAnswers {
  /**
   * The answer of an error, in the running call's context: its public body, and `language` when
   * the error texts wrote its message (the process has error texts, the error is not a hidden
   * `leyyo.core.InternalError`), by the rule every Leyyo transport follows for `Content-Language`.
   */
  error(error: unknown): WsAnswer;
}

class LiveAnswersImpl implements LiveAnswers {
  error(error: unknown): WsAnswer {
    const result = toErrorResult(error, asl.correlationId);
    if (result.ok) {
      return { data: result.body };
    }
    return errorTexts.source !== undefined && result.body.name !== HIDDEN_ERROR_NAME
      ? { error: result.body, language: callLanguage.locale }
      : { error: result.body };
  }
}

/** The answers of Live. */
export const liveAnswers: LiveAnswers = new LiveAnswersImpl();
