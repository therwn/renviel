// The time scheduled runs and the inbox read. It is the real clock; only the
// dev mock (src/dev/mock-automations.ts) moves `offset`, so a person looking at
// the UI in a plain browser can make a day pass in a second.
export const clock = {
  offset: 0,
  now: (): number => Date.now() + clock.offset,
};
