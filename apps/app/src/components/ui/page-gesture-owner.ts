export type PageGestureToken = number & {
  readonly __brand: "PageGestureToken";
};

let currentToken = 0 as PageGestureToken;
let committingToken: PageGestureToken | null = null;

export function claimPageGesture(): PageGestureToken {
  currentToken = (currentToken + 1) as PageGestureToken;
  committingToken = null;
  return currentToken;
}

export function ownsPageGesture(token: PageGestureToken): boolean {
  return token === currentToken;
}

export function markPageGestureCommit(token: PageGestureToken): void {
  if (ownsPageGesture(token)) committingToken = token;
}

export function isPageGestureCommitting(): boolean {
  return committingToken !== null && ownsPageGesture(committingToken);
}
