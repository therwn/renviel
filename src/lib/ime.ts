// An input method (Japanese, Chinese, Korean; Turkish dead keys on some
// layouts) composes text in steps, and the Enter that picks a candidate
// reaches the field as a keydown too. A field that sends, saves or answers on
// Enter must let that one through (a half-typed answer
// went to the agent from the question card). WebKit reports keyCode 229 for
// the confirming keydown and sometimes isComposing false on it.

interface KeyLike {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

/** true while an input method composes: this Enter picks a candidate */
export function composing(e: KeyLike): boolean {
  return !!(e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229 || e.nativeEvent?.keyCode === 229);
}

/** a plain Enter that is not an input method's */
export function enterKey(e: KeyLike & { key: string }): boolean {
  return e.key === "Enter" && !composing(e);
}
