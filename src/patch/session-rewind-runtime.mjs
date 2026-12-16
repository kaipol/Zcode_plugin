// V4 marks composer input as resolved sendText, which skips the runtime's
// legacy rewind parser. Restore only the controls emitted by sessionrewind.
import fs from "node:fs";
import path from "node:path";
import { atomicWriteBuffer } from "../core/verify.mjs";

const START = "/* __ZCODE_SESSION_REWIND_RUNTIME_V1__ */";
const END = "/* __ZCODE_SESSION_REWIND_RUNTIME_END__ */";
const GUARD = /(?<prefix>(?<flag>[$\w]+)=(?<options>[$\w]+)\?\.intent\?\.inputSyntax===["']resolved["']&&\k<options>\.intent\.kind===["']sendText["'],[$\w]+=\k<flag>\?null:[$\w]+\((?<input>[$\w]+)\),[$\w]+=)\k<flag>\?null:(?<parser>[$\w]+)\(\k<input>\)/g;

export function patchSessionRewindRuntime(source, enabled = true) {
  let clean = source;
  const start = clean.indexOf(START);
  const end = clean.indexOf(END);
  if (start >= 0 || end >= 0) {
    if (start < 0 || end < start || clean.indexOf(START, start + START.length) >= 0 ||
        clean.indexOf(END, end + END.length) >= 0) {
      throw new Error("会话回退运行时补丁标记不完整,已停止修改");
    }
    clean = clean.slice(0, start) + clean.slice(end + END.length);
  }
  if (!enabled) return clean;
  const matches = [...clean.matchAll(GUARD)];
  if (!matches.length && !clean.includes("inputSyntax") && clean.includes("executeRewindCommand")) return clean;
  if (matches.length !== 1) throw new Error("未找到唯一的会话回退解析入口,ZCode 运行时版本不兼容");
  return clean.replace(GUARD, (...args) => {
    const { prefix, flag, input, parser } = args.at(-1);
    const control = `/^(?:\\/rewind\\s+cascade\\s+conversation\\s+msg_[\\w-]+|\\/fork)$/.test(${input}.trim())`;
    return `${prefix}${flag}${START}&&!${control}${END}?null:${parser}(${input})`;
  });
}

export function prepareSessionRewindRuntime(resourcesDir, enabled) {
  const file = path.join(resourcesDir, "glm", "zcode.cjs");
  if (!fs.existsSync(file)) return { changed: false };
  const before = fs.readFileSync(file, "utf8");
  const after = patchSessionRewindRuntime(before, enabled);
  return { file, before, after, changed: before !== after };
}

// Keep the external runtime and archive in step; undo our bounded edit if
// replacing the archive fails. Removing the feature preserves other edits.
export function commitSessionRewindRuntime(plan, commit = () => {}) {
  if (!plan.changed) return commit();
  if (fs.readFileSync(plan.file, "utf8") !== plan.before) {
    throw new Error("ZCode 运行时在安装期间发生变化,请重试");
  }
  const mode = fs.statSync(plan.file).mode;
  const write = (source) => {
    const bytes = Buffer.from(source, "utf8");
    atomicWriteBuffer(plan.file, bytes, { expectSize: bytes.length });
    if (process.platform !== "win32") fs.chmodSync(plan.file, mode);
  };
  try {
    write(plan.after);
    return commit();
  } catch (error) {
    try { write(plan.before); } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], "会话回退运行时补丁失败且未能还原");
    }
    throw error;
  }
}
