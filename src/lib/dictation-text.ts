// The message box's text while the person dictates into it: what was there, the
// words heard, and what is typed by hand meanwhile. Pure (hooks/useDictation.ts).

/** `b` after `a` with one space between them, unless one of them is empty */
function join(a: string, b: string): string {
  if (!a || !b) return a + b;
  return /\s$/.test(a) ? a + b.trimStart() : /^\s/.test(b) ? a + b : `${a} ${b}`;
}

export class DictatedText {
  /** the box's text as it was last seen */
  private text: string;
  /** what stands before the words being heard, and what was typed behind them */
  private before: string;
  private after = "";
  /** the settled words of this stretch; the ones still changing are at
   *  `from`…`to` of the text (empty = none) */
  private settled = "";
  private from = 0;
  private to = 0;

  constructor(text: string) {
    this.text = this.before = text;
  }

  /** The recogniser's news: settled words, and how the rest sounds so far.
   *  The box's text with them. */
  hear(settled: string, changing: string): string {
    this.settled += settled;
    const heard = join(this.before, this.settled + changing);
    this.text = heard + this.after;
    this.to = heard.length;
    this.from = this.to - changing.trimStart().length;
    // settled: what comes next goes on behind what the person typed after it
    if (this.after && this.from === this.to) this.rest();
    return this.text;
  }

  /** The person changed the text by hand: it stays as they left it, and the
   *  words still changing keep their place in it. */
  typed(text: string) {
    const was = this.text;
    this.text = text;
    if (this.from === this.to) return this.rest();
    const end = Math.min(was.length, text.length);
    let head = 0;
    while (head < end && was[head] === text[head]) head++;
    let tail = 0;
    while (tail < end - head && was[was.length - 1 - tail] === text[text.length - 1 - tail]) tail++;
    // before the changing words, or behind them; a change in them settles them
    if (head < this.to) {
      if (was.length - tail > this.from) return this.rest();
      this.from += text.length - was.length;
      this.to += text.length - was.length;
    }
    this.before = text.slice(0, this.from);
    this.after = text.slice(this.to);
    this.settled = "";
  }

  private rest() {
    this.before = this.text;
    this.after = this.settled = "";
    this.from = this.to = this.text.length;
  }
}
