// Each process stream has its own decoder. Keep only the state of a
// partially received control sequence and at most one high surrogate.
export function outputDecoder() {
  let state = "", pending = "";
  // Preserve tabs, CR and LF. Copy contiguous text in one operation, even
  // for a multi-megabyte chunk with just one leading color sequence.
  const control = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;
  const terminator = /[\x07\x9c]|\x1b\\/g;
  const decode = text => {
    if (typeof text !== "string" || !text) return "";
    text = pending + text;
    pending = "";
    if (/[\uD800-\uDBFF]/.test(text.at(-1))) {
      pending = text.at(-1);
      text = text.slice(0, -1);
    }
    text = text.toWellFormed();
    let result = "";
    for (let i = 0; i < text.length;) {
      if (state === "string") {
        terminator.lastIndex=i;
        if (!terminator.test(text)) {
          if (text.endsWith("\x1b")) state="terminator";
          return result;
        }
        state="";
        i=terminator.lastIndex;
        continue;
      }
      if (!state) {
        control.lastIndex = i;
        const next = control.exec(text);
        if (!next) return result + text.slice(i);
        result += text.slice(i, next.index);
        i = next.index;
      }
      const c = text[i++];
      if (c >= "\ud800" && c <= "\udbff") i++;
      if (state === "string" || state === "terminator") {
        // OSC, DCS and related strings end with BEL or ST (ESC backslash).
        if (c === "\x07" || c === "\x9c" || (state === "terminator" && c === "\\")) state = "";
        else state = c === "\x1b" ? "terminator" : "string";
      } else if (c === "\x1b") state = "escape";
      else if (c === "\x9b" || (state === "escape" && c === "[")) state = "csi";
      else if (/[\x90\x98\x9d-\x9f]/.test(c) || (state === "escape" && /[\]PX^_]/.test(c))) state = "string";
      else if (state === "csi") {
        if (c >= "@" && c <= "~") state = "";
      } else if (state === "escape") {
        if (c < " " || c > "/") state = "";
      }
    }
    return result;
  };
  decode.finish=()=>pending && !state ? "\uFFFD" : "";
  return decode;
}

function byteWidth(cp) {
  return cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
}
function bytes(text) {
  if (!/[^\x00-\x7f]/.test(text)) return text.length;
  let n = 0;
  for (let i=0;i<text.length;i++) {
    const cp=text.codePointAt(i);
    if (cp>65535) i++;
    n += byteWidth(cp);
  }
  return n;
}

export function scrollback(settings) {
  const entries = [];
  let units = 0, size = 0, truncated = false;
  function clear(markDropped=false) {
    truncated = markDropped && (truncated || units>0);
    entries.length = 0;
    units = size = 0;
  }
  function charLimit() {
    const n = settings.maxOutputChars;
    return Number.isSafeInteger(n) && n > 0 ? Math.min(n, 65536) : 65536;
  }
  function append(stream, text) {
    if (!text) return;
    const limit = charLimit();
    if (text.length >= limit) {
      const dropped = truncated || units>0 || text.length>limit;
      clear();
      truncated = dropped;
      let cut = text.length - limit;
      if (/[\uDC00-\uDFFF]/.test(text[cut])) cut++;
      text = text.slice(cut);
      if (!text) return;
    }
    entries.push({ stream, text });
    units += text.length;
    size += bytes(text);
    trim();
  }
  function trim() {
    const limit = charLimit(), n = settings.maxOutputBytes;
    const byteLimit = Number.isSafeInteger(n) && n > 0 ? n : Infinity;
    while (entries.length > 400 || units > limit || size > byteLimit) {
      truncated = true;
      const first = entries[0];
      if (entries.length > 400 || units - first.text.length >= limit) {
        units -= first.text.length;
        size -= bytes(entries.shift().text);
        continue;
      }
      // Evict only the overflowing prefix, never half of a scalar.
      let cut = 0;
      while (cut < first.text.length && (units > limit || size > byteLimit)) {
        const cp = first.text.codePointAt(cut);
        const width = cp > 65535 ? 2 : 1;
        units -= width;
        cut += width;
        size -= byteWidth(cp);
      }
      if (cut === first.text.length) entries.shift();
      else entries[0] = { stream: first.stream, text: first.text.slice(cut) };
    }
  }
  return { entries, append, clear, trim, get truncated(){ return truncated; } };
}
