// Keep untrusted terminal data in DOM text nodes, including commands and status.
export function attachPanel(item, document, mardo, requestAnimationFrame) {
  const statusEl = item.querySelector("#t-status");
  const outEl = item.querySelector("#t-out");
  const stopBtn = item.querySelector("#t-stop");
  const insertBtn = item.querySelector("#t-insert");
  const clearBtn = item.querySelector("#t-clear");
  const closeBtn = item.querySelector("#t-close");
  const form = item.querySelector("#t-form");
  const input = item.querySelector("#t-cmd");

  function render() {
    const d = item.data || {};
    stopBtn.disabled = !d.running;
    insertBtn.disabled = !d.canInsert;
    input.disabled = !!d.running;
    if (d.running) {
      statusEl.className = "terminus-status running";
      statusEl.textContent = "Running: " + (d.currentCmd || "sh");
    } else if (d.lastExit) {
      const ok = d.lastExit.code === 0 && !d.lastExit.signal;
      statusEl.className = "terminus-status " + (ok ? "ok" : "err");
      statusEl.textContent = d.lastExit.signal
        ? "Stopped (" + d.lastExit.signal + ")"
        : "Exited (" + d.lastExit.code + ")";
    } else {
      statusEl.className = "terminus-status";
      statusEl.textContent = "Idle";
    }
    if (d.truncated) statusEl.textContent += " · Output truncated";

    const frag = document.createDocumentFragment();
    for (const entry of d.entries || []) {
      const span = document.createElement("span");
      span.className = entry.stream || "stdout";
      span.textContent = entry.text || "";
      frag.appendChild(span);
    }
    outEl.replaceChildren(frag);
    outEl.scrollTop = outEl.scrollHeight;
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const cmd = input.value.trim();
    if (!cmd || item.data?.running) return;
    input.value = "";
    mardo.send({id: "terminus-panel", data: {action: "run", cmd}});
  });
  stopBtn.addEventListener("click", () => {
    mardo.send({id: "terminus-panel", data: {action: "stop"}});
  });
  insertBtn.addEventListener("click", () => {
    mardo.send({id: "terminus-panel", data: {action: "insert"}});
  });
  clearBtn.addEventListener("click", () => {
    mardo.send({id: "terminus-panel", data: {action: "clear"}});
  });
  closeBtn.addEventListener("click", () => {
    mardo.send({id: "terminus-panel", data: {action: "close"}});
  });

  let frame = 0;
  item.addEventListener("mardodata", () => {
    if (!frame) frame=requestAnimationFrame(()=>{frame=0;render();});
  });
  render();
}
