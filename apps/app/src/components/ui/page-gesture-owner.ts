export type PageGestureToken = number & {
  readonly __brand: "PageGestureToken";
};

let currentToken = 0 as PageGestureToken;
let inFlightToken: PageGestureToken | null = null;

export function claimPageGesture(): PageGestureToken {
  currentToken = (currentToken + 1) as PageGestureToken;
  inFlightToken = null;
  return currentToken;
}

export function ownsPageGesture(token: PageGestureToken): boolean {
  return token === currentToken;
}

export function markPageGestureInFlight(token: PageGestureToken): void {
  if (ownsPageGesture(token)) inFlightToken = token;
}

export function isPageGestureInFlight(): boolean {
  return inFlightToken !== null && ownsPageGesture(inFlightToken);
}
