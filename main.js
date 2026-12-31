// Terminus Runner: review scripts from margin badges or the command palette,
// streaming stdout/stderr into an interactive bottom terminal panel via mardo.exec(mode: "stream").

import { cell, permitted, commandPolicy, validCommand, outputBlock } from "./cells.js";
import { fencedBlocks } from "./fences.js";
import { outputDecoder, scrollback } from "./output.js";

// Normalize fence aliases for review. Metadata cannot override interpreters.
const programs = new Map([
  ["sh", "sh"], ["shell", "sh"], ["bash", "bash"], ["zsh", "zsh"],
  ["python", "python3"], ["python3", "python3"], ["py", "python3"],
]);
const MAX_BADGES = 200;

const PANEL_HTML = `<style>
  .terminus {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 10px;
    background: var(--mardo-panel);
    color: var(--mardo-text);
    border-top: 1px solid var(--mardo-border);
    font-family: var(--mardo-font);
    font-size: 12px;
    box-sizing: border-box;
  }
  .terminus-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .terminus-title {
    font-weight: 600;
    color: var(--mardo-text);
  }
  .terminus-status {
    color: var(--mardo-muted);
    font-family: var(--mardo-mono);
    font-size: 11px;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .terminus-status.running { color: var(--mardo-accent); }
  .terminus-status.ok { color: var(--mardo-success); }
  .terminus-status.err { color: var(--mardo-error); }
  .terminus-actions { display: flex; gap: 6px; }
  .terminus button {
    border: 1px solid var(--mardo-border);
    background: var(--mardo-background);
    color: var(--mardo-text);
    border-radius: 4px;
    padding: 2px 8px;
    font: inherit;
    cursor: pointer;
  }
  .terminus button.stop {
    color: var(--mardo-error);
    border-color: var(--mardo-error);
  }
  .terminus button:disabled { opacity: 0.45; cursor: default; }
  .terminus-out {
    margin: 0;
    padding: 8px;
    min-height: 72px;
    max-height: 220px;
    overflow: auto;
    background: var(--mardo-background);
    border: 1px solid var(--mardo-border);
    border-radius: 4px;
    font-family: var(--mardo-mono);
    font-size: 12px;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .terminus-out .cmd { color: var(--mardo-accent); font-weight: 600; }
  .terminus-out .stderr { color: var(--mardo-error); }
  .terminus-out .meta { color: var(--mardo-muted); }
  .terminus-form {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .terminus-prompt {
    font-family: var(--mardo-mono);
    color: var(--mardo-accent);
    font-weight: 600;
  }
  .terminus-input {
    flex: 1;
    border: 1px solid var(--mardo-border);
    background: var(--mardo-background);
    color: var(--mardo-text);
    border-radius: 4px;
    padding: 4px 8px;
    font-family: var(--mardo-mono);
    font-size: 12px;
  }
</style>
<section class="terminus" aria-label="Terminus terminal">
  <header class="terminus-bar">
    <span class="terminus-title">Terminus</span>
    <span class="terminus-status" id="t-status">Idle</span>
    <div class="terminus-actions">
      <button type="button" class="stop" id="t-stop" disabled>Stop</button>
      <button type="button" id="t-insert" disabled>Insert result</button>
      <button type="button" id="t-clear">Clear</button>
      <button type="button" id="t-close">Hide</button>
    </div>
  </header>
  <pre class="terminus-out" id="t-out"></pre>
  <form class="terminus-form" id="t-form">
    <span class="terminus-prompt">$</span>
    <input class="terminus-input" id="t-cmd" type="text" placeholder="Run shell command…" autocomplete="off" spellcheck="false">
    <button type="submit">Run</button>
  </form>
</section>
<script type="module">
  import { attachPanel } from "plugin:panel.js";
  const item = document.querySelector('mardo-item[item="terminus-panel"]');
  attachPanel(item, document, mardo, callback => requestAnimationFrame(callback));
</script>`;

function stripFence(raw, lang) {
  const [block] = fencedBlocks(raw);
  // Treat the host range as an upper bound. A stale range containing
  // multiple blocks or trailing prose must never become a shell command.
  if (!block || block.lang !== lang || !programs.has(lang) || block.at[0] !== 0 ||
      !/^(?:\r?\n)?$/.test(raw.slice(block.at[1]))) return "";
  return block.body.replace(/\r\n/g, "\n");
}
function summary(cmd) {
  const line = cmd.trim().split("\n", 1)[0];
  if (line.length <= 80) return line;
  return line.slice(0, /[\uDC00-\uDFFF]/.test(line[80]) ? 79 : 80) + "…";
}
async function kill(proc) {
  try {
    if (proc) await proc.kill();
  } catch { /* Already reaped by the host. */ }
}

export function onLoad({ mardo, doc, settings = {} }) {
  const editor = doc.id;
  const instance = "term-" + editor + "-" + Date.now().toString(36) + "-" +
    Math.random().toString(36).slice(2);
  let serial = 0, disposed = false, run = null, prompt = null, open = false, lastExit = null;
  const history = scrollback(settings);
  const { entries, append, clear, trim } = history;
  let badges = [], blocks = [], completed = null;
  function info() {
    return disposed ? null : mardo.editorInfo({ editor });
  }
  function notice(text) {
    open = true;
    append("meta", "[Terminus] " + text + "\n");
  }
  let scannedVersion = -1;
  function scan(force=false) {
    const e = info();
    if (!force && e && !e.capped && doc.version===scannedVersion) return;
    blocks = [];
    badges = [];
    scannedVersion = -1;
    if (!e || e.capped) return;
    try {
      // A range in isolation can look runnable inside a longer example
      // fence or a quote. Require agreement with the whole document.
      const version=doc.version;
      const candidates = doc.codeBlocks().filter(b => programs.has(b.lang?.toLowerCase()));
      if (!candidates.length) { scannedVersion=version; return; }
      const text = doc.readText({ all: true });
      if (text.length!==doc.length || version!==doc.version) return;
      const top = new Map(fencedBlocks(text).map(b => [b.at[0], b]));
      const allowed=commandPolicy(settings.allowedCommands);
      for (const candidate of candidates) {
        const [start, end] = candidate.at;
        const block = top.get(start===1 && text[0]==="\uFEFF" ? 0 : start);
        if (!block || block.lang !== candidate.lang.toLowerCase() ||
            end < block.at[1] || end > text.length || end > block.at[1] + 2 ||
            !/^(?:\r?\n)?$/.test(text.slice(block.at[1], end))) continue;
        top.delete(block.at[0]);
        const program=programs.get(block.lang);
        const blocked=!permitted(program,settings) || !allowed(program,block.body.replace(/\r\n/g,"\n"));
        blocks.push({at:candidate.at, end:block.at[1], lang:block.lang, program, blocked,
          info:block.info, line:block.lines[0], nl:block.body.includes("\r\n") ||
            text.slice(start,block.at[1]).includes("\r\n") ? "\r\n" : "\n"});
      }
      scannedVersion = version;
      badges = blocks.slice(0, MAX_BADGES).map((b, index) => ({
        id: "run-block-" + index,
        kind: "text",
        at: { editor, margin: b.at[0] },
        text: b.blocked ? "Blocked" : "▶ Run",
        style: "color: var(--mardo-accent); font-size: 0.85em",
        hover: { text: b.blocked ? "Blocked by Terminus settings" : "Review and run this block in " + b.program },
        click: { action: "run", index, version },
      }));
    } catch {
      blocks = [];
    }
  }
  function stop(reason = "Cancelled") {
    prompt = null;
    if (!run) return;
    const old = run;
    run = null;
    lastExit = { code: null, signal: reason };
    append("meta", "[" + reason + "]\n");
    return kill(old.proc);
  }
  // Keep each exec target literal and in one-to-one correspondence with plugin.json.
  function execStream(program, id, cmd, cwd, env) {
    const options = { mode: "stream", id, args: ["-c", cmd], cwd };
    if (env && Object.keys(env).length) options.env = env;
    switch (program) {
      case "sh": return mardo.exec({ ...options, program: "sh" });
      case "bash": return mardo.exec({ ...options, program: "bash" });
      case "zsh": return mardo.exec({ ...options, program: "zsh" });
      case "python3": return mardo.exec({ ...options, program: "python3" });
      default: return false;
    }
  }
  async function launch(cmd, program = "sh", reviewed = null) {
    const e = info();
    if (!e?.focused || e.capped || !e.root?.startsWith("/")) return notice("Open a project to run commands.");
    if (!permitted(program,settings)) return notice("Interpreter blocked by Terminus settings.");
    if (!validCommand(cmd) || (!reviewed && cmd.includes("\n"))) {
      return notice("Invalid or oversized shell command.");
    }
    if (!commandPolicy(settings.allowedCommands)(program,cmd))
      return notice("Command blocked. Check the exact command list in Terminus settings.");
    if (reviewed && settings.allowedEnvironment!==reviewed.environmentPolicy)
      return notice("Environment settings changed. Review again.");
    if (run) return notice("Stop the running command first.");
    prompt = null;
    const seconds = settings.timeoutSeconds;
    const timeout = Number.isFinite(seconds) ? Math.min(300, Math.max(1, seconds)) : 30;
    const task = {
      id: instance + "-" + (++serial),
      program,cmd,root:e.root,path:e.path,window:e.window,
      summary: summary(cmd), cell:reviewed, capture:reviewed ? scrollback(settings) : null,
      deadline: Date.now() + Math.round(timeout * 1000),
      stdout: outputDecoder(),
      stderr: outputDecoder(),
      proc: null,
    };
    open = true;
    completed = null;
    run = task;
    lastExit = null;
    append("cmd", "$ " + cmd + "\n");
    let proc;
    try {
      proc = await execStream(program, task.id, cmd, reviewed?.cwd ?? e.root, reviewed?.env);
    } catch {
      proc = false;
    }
    if (task.exited) return;
    if (disposed || run !== task) return kill(proc);
    if (!proc) {
      run = null;
      lastExit = { code: -1, signal: null };
      append("stderr", "Failed to launch " + program + "\n");
      return;
    }
    task.proc = proc;
    const latest=info();
    if (!latest?.focused || latest.capped || latest.root!==task.root || latest.path!==task.path ||
        latest.window!==task.window || !permitted(program,settings) || !commandPolicy(settings.allowedCommands)(program,cmd))
      return stop("Launch cancelled");
    if (Date.now() >= task.deadline) return stop("Timed out");
    try {
      await proc.closeStdin();
    } catch { /* A short command may have exited. */ }
  }
  function list() {
    const e = info();
    if (!e?.focused || e.capped || run) return;
    scan();
    prompt = null;
    const choices = [];
    for (let i=0;i<blocks.length && choices.length<1000;i++) {
      const block=blocks[i];
      let title;
      try { title=cell(block,e.root,settings).name; } catch { title="Check metadata"; }
      choices.push({title,detail:"L"+(block.line+1)+" · "+block.program+
        (block.blocked ? " · blocked" : ""),data:{index:i}});
    }
    if (!choices.length) return notice("No complete supported cells.");
    prompt={id:instance+"-list-"+(++serial),window:e.window,path:e.path,root:e.root,version:doc.version,choices};
  }
  function insert() {
    const e=info(), result=completed;
    if (!e?.focused || e.capped) return;
    if (!result) return notice("Run a cell to completion before inserting a result.");
    const p=result.cell;
    if (doc.version!==p.version || e.path!==p.path || e.root!==p.root)
      return notice("Document changed. Run the cell again before inserting.");
    const text=outputBlock(result,lastExit), range=[...doc.selection()].sort((a,b)=>a-b);
    if (!doc.edit({range:[p.end,p.end],text})) return notice("Switch to Edit mode to insert.");
    completed=null;
    const [a,b]=range;
    const shift=a>p.end;
    doc.select({range:[shift ? a+text.length : a,b>p.end ? b+text.length : b],align:"nearest"});
    scan();
    notice("Inserted cell result. Review output for sensitive data before sharing.");
  }
  function review(index, dry=false) {
    prompt = null;
    const e = info();
    if (!e?.focused || e.capped || run) return;
    scan();
    try {
      const [a,b] = doc.selection(), caret=Math.min(a,b);
      const block = index == null ? blocks.find((item) => caret >= item.at[0] && caret < item.end &&
        Math.max(a,b)<=item.at[1]) : blocks[index];
      if (!block) return notice("Place the cursor inside a supported script block.");
      if (block.at[1] - block.at[0] > 65536) return notice("Script block exceeds the size limit.");
      const cmd = stripFence(doc.readText({ range: block.at }), block.lang);
      if (!validCommand(cmd)) return notice("Use a nonempty script without hidden control or directional characters.");
      let options;
      try { options = cell(block,e.root,settings); }
      catch (error) { return notice(error.message); }
      if (!permitted(block.program,settings)) return notice("Interpreter blocked by Terminus settings.");
      if (!dry && !commandPolicy(settings.allowedCommands)(block.program,cmd))
        return notice("Command blocked. Check the exact command list in Terminus settings.");
      prompt = {
        ...options, dry, end:block.end, nl:block.nl,
        cmd,
        program: block.program,
        environmentPolicy:settings.allowedEnvironment,
        id: instance + "-review-" + (++serial),
        root: e.root,
        path: e.path,
        version: doc.version,
        window: e.window,
      };
    } catch {
      notice("Could not read this script block.");
    }
  }
  scan();
  return {
    on: {
      settings() {
        prompt=null;
        trim();
        run?.capture?.trim();
        completed?.capture.trim();
        scan(true);
        if (run && (!permitted(run.program,settings) || !commandPolicy(settings.allowedCommands)(run.program,run.cmd) ||
            run.cell && run.cell.environmentPolicy!==settings.allowedEnvironment)) return stop("Permission changed");
      },
      change({ edits = [] }) {
        if (edits.length) {
          prompt = null;
          badges = [];
          scannedVersion = -1;
        }
      },
      pause() { scan(); },
      editorChanged() {
        const e = info();
        if (!e?.focused || e.capped || prompt?.root !== e.root || prompt?.path !== e.path ||
            prompt?.window!==e.window || prompt?.version!==doc.version) prompt = null;
        if (!e || e.capped) {
          blocks=[]; badges=[]; scannedVersion=-1; completed=null;
          return stop();
        }
        if (run && !run.proc && (!e.focused || e.root!==run.root || e.path!==run.path || e.window!==run.window))
          return stop("Launch cancelled");
        scan();
      },
      command({ command }) {
        if (disposed) return;
        if (command === "toggle-terminal") open = !open;
        if (command === "run-code-block") review();
        if (command === "list-cells") list();
        if (command === "inspect-cell") review(null,true);
        if (command === "insert-output") insert();
        if (command === "kill-process") return stop();
      },
      click({ data, editor:target }) {
        const e=info();
        if (e && !e.capped && (!target || target===editor) && data?.action === "run" &&
            Number.isInteger(data.index) && data.version === doc.version) {
          review(data.index);
        }
      },
      pick({ id, cancelled, data, window, editor: target }) {
        if ((target && target !== editor) || !prompt || id !== prompt.id || prompt.window !== window) return;
        const p = prompt;
        prompt = null;
        if (cancelled || p.dry) return;
        const e = info();
        if (
          !e?.focused || e.capped || p.version !== doc.version || p.path !== e.path || p.root !== e.root ||
          e.window !== window
        ) return;
        if (p.choices) {
          if (Number.isInteger(data?.index) && p.choices[data.index]) review(data.index);
          return;
        }
        if (data?.run===true) return launch(p.cmd,p.program,p);
      },
      message({ id, data, window, editor: target }) {
        if (target && target !== editor) return;
        if (id !== "terminus-panel" || !open || !data || window !== info()?.window) return;
        if (data.action === "run" && typeof data.cmd === "string") return launch(data.cmd);
        if (data.action === "insert") return insert();
        if (data.action === "stop") return stop();
        if (data.action === "close") open = false;
        if (data.action === "clear") {
          clear();
          completed = null;
          run?.capture?.clear(true);
          if (!run) lastExit = null;
        }
      },
      alarm({ id }) {
        if (run && id === run.id) return stop("Timed out");
      },
      execOutput({ id, stream, text }) {
        if (!run || id !== run.id) return;
        const channel = stream === "stderr" ? "stderr" : "stdout";
        const clean = run[channel](text);
        append(channel, clean);
        run.capture?.append(channel,clean);
      },
      execExit({ id, code, signal }) {
        if (!run || id !== run.id) return;
        for (const channel of ["stdout","stderr"]) {
          const tail=run[channel].finish();
          append(channel,tail);
          run.capture?.append(channel,tail);
        }
        run.exited = true;
        run.finishedAt = new Date().toISOString();
        completed = run.cell ? run : null;
        run = null;
        lastExit = { code: code ?? null, signal: signal ?? null };
        append("meta", signal ? "[terminated by " + signal + "]\n" : "[exit code " + code + "]\n");
      },
    },
    onRender() {
      const e = info();
      if (!e || e.capped) return [];
      const items = badges.slice();
      if (run) items.push({ kind: "alarm", id: run.id, at: { scope: "session" }, time: run.deadline });
      if (e.focused && e.window) {
        if (prompt) {
          items.push({
            id: prompt.id,
            kind: "picker",
            at: { window: e.window },
            mode: "filter",
            placeholder: prompt.choices ? "Select one cell to review" :
              (prompt.dry ? "Dry run · " : "Only run trusted scripts · ")+prompt.name+" · "+prompt.cwd,
            choices: prompt.choices || [
              {title:prompt.dry ? "Close" : "Cancel",data:{run:false}},
              {title:(prompt.dry ? "Inspect only · " : "Run entire block in ")+prompt.program,
                detail:prompt.cmd,data:{run:!prompt.dry}},
              {title:"Working directory",detail:prompt.cwd,data:{run:false}},
              ...Object.entries(prompt.env).map(([key,value])=>({title:"env · "+key,detail:value,data:{run:false}}))
            ],
          });
        }
        if (open) {
          items.push({
            id: "terminus-panel",
            kind: "html",
            at: { window: e.window, place: "bottom" },
            html: PANEL_HTML,
            data: { running: !!run, canInsert:!!completed && completed.cell.version===doc.version &&
              completed.cell.path===e.path && completed.cell.root===e.root && e.mode!=="view",
              truncated:history.truncated || !!(run || completed)?.capture?.truncated,
              currentCmd: run?.summary || "", lastExit, entries },
          });
        }
      }
      return items;
    },
    onUnload() {
      disposed = true;
      void stop();
      open = false;
      completed = lastExit = null;
      clear();
      blocks = [];
      badges = [];
    },
  };
}
