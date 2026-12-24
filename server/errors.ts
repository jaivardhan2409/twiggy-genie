export type ErrorCode =
  | 'BAD_REQUEST' | 'UNAUTHORIZED' | 'NOT_FOUND' | 'EMAIL_TAKEN'
  | 'ALLERGEN_BLOCKED' | 'DIET_BLOCKED' | 'OVER_LIMIT'
  | 'RESTAURANT_CLOSED' | 'OUT_OF_AREA' | 'CART_RESTAURANT_CONFLICT' | 'CART_EMPTY'
  | 'CONFIRMATION_INVALID' | 'CONFIRMATION_EXPIRED' | 'CONFIRMATION_USED' | 'CART_CHANGED'
  | 'SECOND_CONFIRMATION_REQUIRED' | 'USER_YES_REQUIRED' | 'NOT_CANCELLABLE';

const HTTP: Partial<Record<ErrorCode, number>> = {
  BAD_REQUEST: 400, UNAUTHORIZED: 401, NOT_FOUND: 404, ALLERGEN_BLOCKED: 422, DIET_BLOCKED: 422, OVER_LIMIT: 422,
};

/** An expected refusal. The message is written for the user or model that has to act on it. */
export class TwiggyError extends Error {
  code: ErrorCode;
  details: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
  get status() { return HTTP[this.code] ?? 409; }
  toJSON() { return { error: { code: this.code, message: this.message, ...this.details } }; }
}
