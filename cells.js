// Metadata is inert data. No expansion, interpreter options, or environment
// strings are ever concatenated with the script.
const unsafe = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/;
const runtime = /^(?:PATH|HOME|SHELL|IFS|ENV|BASH_ENV|CDPATH|ZDOTDIR|LANG|TMPDIR|PWD|OLDPWD|SHLVL|SHELLOPTS|BASHOPTS|FPATH|ZSHENV|PS[0-4]|PROMPT_COMMAND|GLOBIGNORE|(?:LD_|DYLD_|PYTHON|LC_|BASH_FUNC_).*)$/i;
const interpreters = ["sh","bash","zsh","python3"];

export function permitted(program,settings={}) {
  const value=settings.allowedPrograms;
  return interpreters.includes(program) && (value===undefined ||
    typeof value==="string" && value.split(/[,\s]+/).includes(program));
}

// Match the entire script exactly as it will be passed to -c. Prefixes,
// first words and shell tokenization cannot safely authorize a script.
export function commandPolicy(raw) {
  if (raw===undefined || (typeof raw==="string" && !raw.trim())) return ()=>true;
  try {
    if (typeof raw==="string" && raw.length<=262144) {
      const parsed=JSON.parse(raw);
      if (parsed && typeof parsed==="object" && !Array.isArray(parsed)) {
        const policy=new Map();
        for (const [name,commands] of Object.entries(parsed)) {
          if (!interpreters.includes(name) || !Array.isArray(commands) ||
              commands.some(cmd=>typeof cmd!=="string" || !cmd.trim())) return ()=>false;
          policy.set(name,new Set(commands));
        }
        return (program,cmd)=>policy.get(program)?.has(cmd)===true;
      }
    }
  } catch { /* A malformed setting grants no access. */ }
  return ()=>false;
}

export function validCommand(cmd) {
  return typeof cmd==="string" && cmd.length<=65536 && !!cmd.trim() && cmd.isWellFormed() &&
    !/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(cmd);
}

function parse(info) {
  const raw=info.replace(/^\S+/,"").trim();
  if (raw.length>4096) throw Error("Cell metadata is too long.");
  if (!raw || raw==="run" || /^--[^ \t]+$/.test(raw) || /^\{[#.][^=]*\}$/.test(raw)) return {};
  if (/^\{[ \t]*"/.test(raw)) {
    try { return JSON.parse(raw); } catch { throw Error("Invalid JSON cell metadata."); }
  }
  const source=raw.startsWith("{") && raw.endsWith("}") ? raw.slice(1,-1).trim() : raw;
  const fields=Object.create(null), env=Object.create(null);
  const pair=/(name|cwd|env\.[A-Z_][A-Z0-9_]*)=("(?:[^"\\]|\\.)*"|[^\s"{}]+)(?:[ \t]+|$)/y;
  while (pair.lastIndex<source.length) {
    const m=pair.exec(source);
    if (!m) throw Error("Expected JSON or name, cwd and env.KEY assignments.");
    const value = m[2][0]==='"' ? JSON.parse(m[2]) : m[2];
    const target=m[1].startsWith("env.") ? env : fields;
    const key=target===env ? m[1].slice(4) : m[1];
    if (Object.hasOwn(target,key)) throw Error("Duplicate cell option.");
    target[key]=value;
  }
  return {...fields,env};
}

export function cell(block,root,settings) {
  const meta=parse(block.info);
  if (Object.keys(meta).some(k=>!["name","cwd","env","interactive"].includes(k)))
    throw Error("Unknown cell option. Use name, cwd or env.");
  const name=meta.name===undefined ? "Cell L"+(block.line+1) : meta.name;
  if (typeof name!=="string" || !name.trim() || name.length>100 || unsafe.test(name) || !name.isWellFormed()) throw Error("Invalid cell name.");
  const cwd=meta.cwd===undefined ? "." : meta.cwd;
  if (typeof cwd!=="string" || !cwd || cwd.length>512 || !cwd.isWellFormed() || unsafe.test(cwd) || /[\\:]/.test(cwd) ||
      cwd.split("/").some(part=>!part.trim() || part.trim()==="..")) throw Error("Use a project-relative cwd without traversal.");
  const dir=cwd.split("/").filter(p=>p!==".").join("/");
  const env=meta.env===undefined ? {} : meta.env;
  if (!env || typeof env!=="object" || Array.isArray(env) || Object.keys(env).length>16)
    throw Error("Expected at most 16 named environment values.");
  const names=typeof settings.allowedEnvironment==="string" ? settings.allowedEnvironment.split(/[,\s]+/) : [];
  for (const [key,value] of Object.entries(env)) {
    if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(key) || runtime.test(key) || !names.includes(key))
      throw Error("An environment key is not allowed. Check Terminus settings.");
    if (typeof value!=="string" || value.length>512 || unsafe.test(value) || !value.isWellFormed()) throw Error("Invalid environment value.");
  }
  if (meta.interactive!==undefined && meta.interactive!==false) throw Error("Interactive cells require a terminal.");
  return {name,cwd:dir ? root+"/"+dir : root,env};
}

export function outputBlock(task,exit) {
  const {cell,capture}=task;
  const data={cell:cell.name,program:cell.program,finishedAt:task.finishedAt,
    exitCode:exit.code,signal:exit.signal,truncated:capture.truncated,stdout:"",stderr:""};
  for (const {stream,text} of capture.entries) data[stream]+=text;
  const nl=cell.nl;
  return (nl+nl+"```json"+nl+JSON.stringify(data,null,2).replace(/\n/g,nl)+nl+"```");
}
