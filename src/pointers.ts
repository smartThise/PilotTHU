import type { AtomManifest, AtomSpec, DecisionOption, EntityRef } from "@pilotthu/brain";

/** 可以被预测成指针的原子：内容型原子。固定组件（页面头、按钮、输入框、胶囊控件）不参与。 */
const ELIGIBLE = new Set<AtomSpec["type"]>([
  "RichDoc",
  "ItemStream",
  "KeyValueGrid",
  "AttachmentRow",
  "DocPreviewer",
  "WeekGrid",
  "MetaStrip",
]);

/** 只取内容字段：id / kind / label / empty / placeholder 这类结构字段不算「文字」 */
const CONTENT_KEYS = new Set(["text", "html", "title", "body", "value", "name", "meta", "detail", "sub", "subtitle", "unit", "hint"]);
/** 包含内容项的列表容器字段 */
const CONTAINER_KEYS = new Set(["items", "rows", "files", "slots"]);

/** 非功能正文里的自然语义短语（通用校园模式，绝不硬编码特定课程英文缩写），点击一律进入 IFGO 雾层 */
const SEMANTIC_PATTERNS: Array<{ tag: string; prior: number; re: RegExp }> = [
  {
    tag: "loc",
    prior: 0.52,
    re: /(?:[一二三四五六]教|蒙民伟(?:科技|音乐)?(?:大楼|厅)?|主楼(?:后厅)?|新清华学堂|旧经管(?:报告厅)?|经管新楼|建华楼?|建馆|理学院|伟伦楼|明理楼|FIT\s*楼|李兆基(?:科技)?大楼|紫荆(?:公寓)?\s*\d+\s*号楼|南区\s*\d+\s*号楼|双清公寓[南北]?楼|新斋|观畴园(?:食堂)?|紫荆食堂|紫荆园|清芬园(?:食堂)?|桃李园(?:食堂)?|丁香园(?:食堂)?|听涛园(?:食堂)?|芝兰园(?:食堂)?|玉树园(?:食堂)?|万人食堂|[南北西]馆(?:[一二三四五六]层)?|李文正馆|人文馆|美术馆|西体|综体|气膜馆)(?:\s*[A-Za-z]?\d{2,4}(?:-\d{1,3})?)?/g,
  },
  {
    tag: "time",
    prior: 0.44,
    re: /(?:今[天日早晚]|明[天日早晚]|后天|本?周[一二三四五六日天][早中晚]?|\d{1,2}月\d{1,2}日)(?:\s*\d{1,2}:\d{2})?/g,
  },
  {
    tag: "topic",
    prior: 0.42,
    re: /清华云盘|云盘|圈存充值|圈存|骨架代码|习题课|评分细则|期末考试|期中考试|考场安排|考场|空教室|自习室|自习|洗衣机|烘干机|电费|成绩单|绩点|补退选|选课|研讨间|图书馆|体育场馆|体测|校园网|助研津贴|奖学金|发票|雨课堂|清小搭|课件|讲义|大纲|仓库|邮件|咖啡|饭卡余额|校园卡余额|卡内余额|网费余额|账户余额|\b(?:GPA|GitLab|PDF|ZIP|TUOJ)\b/g,
  },
];

function extractSemanticSpans(text: string): Array<{ label: string; tag: string; prior: number }> {
  const hits: Array<{ label: string; tag: string; prior: number; start: number; end: number }> = [];
  for (const { tag, prior, re } of SEMANTIC_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const label = m[0].trim();
      if (label.length < 2) continue;
      const start = m.index;
      const end = start + m[0].length;
      if (!hasAsciiBoundary(text, start, end)) continue;
      if (hits.some((h) => start < h.end && end > h.start)) continue;
      hits.push({ label, tag, prior, start, end });
    }
  }
  return hits.map(({ label, tag, prior }) => ({ label, tag, prior }));
}

export interface PointerCandidate {
  id: string;
  /** 画虚线的字样 */
  label: string;
  /** 点它进 IFGO；纯文字指针的 kind 是 "text" */
  ref: EntityRef;
  atomId: string;
  prior: number;
}

function collectStrings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) collectStrings(x, out);
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (CONTENT_KEYS.has(k) || (CONTAINER_KEYS.has(k) && Array.isArray(x))) collectStrings(x, out);
    }
  }
  return out;
}

const ASCII_WORD = /[A-Za-z0-9_]/;

function hasAsciiBoundary(text: string, start: number, end: number): boolean {
  const first = text[start] ?? "";
  const last = text[end - 1] ?? "";
  if (ASCII_WORD.test(first) && start > 0 && ASCII_WORD.test(text[start - 1]!)) return false;
  if (ASCII_WORD.test(last) && end < text.length && ASCII_WORD.test(text[end]!)) return false;
  return true;
}

/** 一段文字里出现的实体字样：最长优先、互不重叠、ASCII 词边界对齐（避免 POS 误命中 OS） */
function occurrences(text: string, labels: string[]): string[] {
  const hits: Array<{ label: string; start: number; end: number }> = [];
  for (const label of labels) {
    let from = 0;
    for (;;) {
      const i = text.indexOf(label, from);
      if (i < 0) break;
      const end = i + label.length;
      if (hasAsciiBoundary(text, i, end) && !hits.some((h) => i < h.end && end > h.start)) {
        hits.push({ label, start: i, end });
      }
      from = i + 1;
    }
  }
  return hits.map((h) => h.label);
}

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export interface CollectPointerOptions {
  currentCourseId?: string;
  courseIdOf?: (ref: EntityRef) => string | undefined;
  /** 交给大脑排名之前先过滤掉死胡同候选,避免无去处的纯文字被画上虚线 */
  isValidRef?: (ref: EntityRef) => boolean;
}

/**
 * 「什么可以点」由大脑界定：这里先把非固定组件里的文字变成有真实去处的候选——
 * 同名实体优先按当前课程消歧,仍不唯一时交由 IFGO 雾层列出全部同名去处,绝不静默覆盖成最后一个。
 * 调用方可按候选先验选择本页展示的入口。
 */
export function collectPointers(manifest: AtomManifest, catalog: EntityRef[], opts: CollectPointerOptions = {}): PointerCandidate[] {
  const byLabel = new Map<string, EntityRef[]>();
  for (const r of catalog) {
    if (!r.label || r.label.length <= 1) continue;
    const list = byLabel.get(r.label) ?? [];
    if (!list.some((x) => x.kind === r.kind && x.id === r.id)) list.push(r);
    byLabel.set(r.label, list);
  }
  const labels = [...byLabel.keys()].sort((a, b) => b.length - a.length);
  const seen = new Set<string>();
  const out: PointerCandidate[] = [];
  const push = (label: string, ref: EntityRef, atomId: string, prior: number) => {
    const id = `${ref.kind}:${ref.id}`;
    if (seen.has(id)) return;
    if (opts.isValidRef && !opts.isValidRef(ref)) return;
    seen.add(id);
    out.push({ id, label, ref, atomId, prior });
  };
  const isSelf = (ref: EntityRef) => ref.kind === manifest.entity.kind && ref.id === manifest.entity.id;

  for (const spec of manifest.atoms) {
    const rawStrings =
      spec.type === "TextHero"
        ? typeof spec.props.subtitle === "string"
          ? [spec.props.subtitle]
          : []
        : ELIGIBLE.has(spec.type)
          ? collectStrings(spec.props)
          : [];
    if (rawStrings.length === 0) continue;
    for (const raw of rawStrings) {
      const text = raw.replace(/<[^>]*>/g, " ").replace(/&[a-z]+;/gi, " ");
      const hits = occurrences(text, labels);
      const matchedLabels = new Set<string>(hits);
      for (const label of hits) {
        const matches = byLabel.get(label)!;
        if (matches.length === 1) {
          const ref = matches[0]!;
          if (isSelf(ref)) continue;
          push(label, ref, spec.id, 0.5);
          continue;
        }
        /* 跨课重名（如「第二次作业」）：当前处于其中唯一一门课的上下文时直接绑定该课实体 */
        if (opts.currentCourseId && opts.courseIdOf) {
          const sameCourse = matches.filter((m) => opts.courseIdOf!(m) === opts.currentCourseId);
          if (sameCourse.length === 1) {
            if (!isSelf(sameCourse[0]!)) push(label, sameCourse[0]!, spec.id, 0.5);
            continue;
          }
        }
        /* 仍存在多个真实同名去处：生成 ambig 指针,点击弹 IFGO 雾层列出全部候选 */
        push(label, { kind: "ambig", id: `a-${hash(label)}`, label }, spec.id, 0.44);
      }
      /* 提取非功能正文中的地点、时间与校园概念短语，画虚线并经 IFGO 雾层跳转 */
      for (const sp of extractSemanticSpans(text)) {
        if ([...matchedLabels].some((ml) => ml.includes(sp.label) || sp.label.includes(ml))) continue;
        matchedLabels.add(sp.label);
        push(sp.label, { kind: "text", id: `t-${sp.tag}-${hash(sp.label)}`, label: sp.label, meta: { semantic: sp.tag } }, spec.id, sp.prior);
      }
    }
  }
  return out;
}

export function pointerOptions(candidates: PointerCandidate[]): DecisionOption[] {
  return candidates.map((c) => ({ id: c.id, label: c.label, prior: c.prior }));
}
