// Return only closed fences. Source ranges are half-open UTF-16 offsets,
// lines are inclusive and zero-based. Retain the original line endings in
// the body, excluding the separator immediately before the closing fence.
export function fencedBlocks(text) {
  const blocks = [];
  let open = null, start = 0, line = 0, yaml = false;
  while (start < text.length) {
    const lf = text.indexOf("\n", start);
    const next = lf < 0 ? text.length : lf;
    const end = next > start && text[next - 1] === "\r" ? next - 1 : next;
    const row = text.slice(start===0 && text[0]==="\uFEFF" ? 1 : start, end);
    if (!line && /^---[ \t]*$/.test(row)) yaml=true;
    else if (yaml) {
      if (/^(?:---|\.\.\.)[ \t]*$/.test(row)) yaml=false;
    } else if (!open) {
      const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(row);
      if (match && !(match[1][0] === "`" && match[2].includes("`"))) {
        open = { marker: match[1], info: match[2].trim(), start, line, bodyStart: next + 1 };
      }
    } else {
      const close = /^ {0,3}(`+|~+)[ \t]*$/.exec(row);
      if (close && close[1].startsWith(open.marker)) {
        const bodyEnd = start - (text[start - 2] === "\r" ? 2 : 1);
        blocks.push({
          lang: open.info.split(/\s/, 1)[0].toLowerCase(),
          info: open.info,
          at: [open.start, end],
          lines: [open.line, line],
          body: text.slice(open.bodyStart, bodyEnd),
        });
        open = null;
      }
    }
    start = next + 1;
    line++;
  }
  return blocks;
}
