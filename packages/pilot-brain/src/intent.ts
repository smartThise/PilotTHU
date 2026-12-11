import type { DecisionOption } from "./types.ts";

/**
 * 完整自然语言句子意图理解（< 1ms 端侧首帧层，与神经重排、Embedding 与类 Jev LLM 协同）。
 * 解决传统短词搜索在面对长句（如「我快饿死了饭卡里还有多少钱」「明天早八数据结构的课在哪上」）时
 * `target.includes(query)` 恒假、bigram 重叠度被句长稀释的问题。
 */

export interface IntentMatch {
  score: number;
  reason?: string;
  domainId?: string;
}

interface DomainRule {
  /** 命中的目标 hub / 实体前缀 */
  targetId: string;
  /** 可匹配 option.id 前缀（如 homework: / course:） */
  targetKind?: string;
  /** 展示给用户的简短中文识别标签（绝不含中点符） */
  reason: string;
  /** 高置信核心短语（命中即强指向该功能） */
  strong: string[];
  /** 弱意图线索词（多词共现叠加提权） */
  cues: string[];
}

const DOMAIN_RULES: DomainRule[] = [
  {
    targetId: "card:card-main",
    reason: "校园卡余额与充值",
    strong: ["校园卡", "饭卡", "一卡通", "圈存", "充饭卡", "充卡", "交饭钱", "刷卡记录", "消费流水", "余额不足"],
    cues: ["饿", "吃饭", "干饭", "食堂", "宵夜", "午饭", "晚饭", "早饭", "咖啡", "充钱", "充值", "余额", "刷卡", "花钱", "花了多少", "账单", "消费", "流水", "扣款", "买饭", "没钱"],
  },
  {
    targetId: "hub:trace",
    reason: "校园地图与去哪路线",
    strong: ["寻迹", "怎么走", "怎么去", "路线", "导航", "走过去", "骑车去", "远不远", "离我多远", "地图", "教学楼在哪", "教室在哪", "在哪栋楼", "在哪个楼"],
    cues: ["位置", "在哪", "哪里上", "去哪", "多久到", "步行", "骑行", "高德", "定位", "楼", "馆", "操场"],
  },
  {
    targetId: "schedule:today",
    reason: "课表与上课安排",
    strong: ["课表", "课程表", "早八", "早十", "晚课", "下节课", "今天有什么课", "明天有什么课", "今天几节课", "明天几节课", "什么时候上课", "几点上课", "上完课", "有课吗", "排课"],
    cues: ["今天", "明天", "后天", "本周", "这周", "上周", "下周", "周一", "周二", "周三", "周四", "周五", "上午", "下午", "晚上", "上课", "教室", "哪节", "几节", "日程"],
  },
  {
    targetId: "hub:homeworks",
    targetKind: "homework",
    reason: "作业与待交截止",
    strong: ["作业", "ddl", "截止", "待交", "交作业", "补交", "没交", "未交", "过期作业", "实验报告", "大作业", "习题", "小测", "批改", "评语"],
    cues: ["要交", "赶", "熬夜", "写完", "提交", "到期", "逾期", "迟交", "任务", "还剩", "多久交", "pa", "lab", "homework"],
  },
  {
    targetId: "hub:exthw",
    reason: "雨课堂与 OJ 作业",
    strong: ["雨课堂", "yuketang", "tuoj", "在线评测", "外部作业", "编程题"],
    cues: ["oj", "刷题", "测验", "课件雨", "签退", "代码题"],
  },
  {
    targetId: "hub:courses",
    targetKind: "course",
    reason: "本学期课程与课件",
    strong: ["全部课程", "我的课程", "网络学堂", "所有课", "这学期课", "历史学期", "学堂公告", "课程公告", "讨论区"],
    cues: ["课件", "讲义", "ppt", "pdf", "老师", "大纲", "资料", "复习资料", "课程", "学堂"],
  },
  {
    targetId: "hub:report",
    reason: "成绩单与绩点",
    strong: ["成绩单", "gpa", "绩点", "均分", "出分", "查分", "挂科", "满绩", "总学分", "修了多少学分"],
    cues: ["成绩", "分数", "考了多少", "考得怎么样", "保研", "等级", "学分", "上学期", "掉了没", "涨了没"],
  },
  {
    targetId: "hub:exams",
    reason: "考试时间与考场",
    strong: ["考试安排", "期末考", "期中考", "考场", "什么时候考", "几点考", "有几门考", "缓考", "补考"],
    cues: ["考试", "期末", "期中", "座位号", "考完", "复习", "闭卷", "开卷", "倒计时"],
  },
  {
    targetId: "hub:deadlines",
    reason: "校历与重要节点",
    strong: ["校历", "重要事项", "什么时候放假", "什么时候开学", "寒假", "暑假", "退课截止", "预选时间", "日历"],
    cues: ["放假", "开学", "节点", "节假日", "国庆", "五一", "清明", "中秋", "校内日程", "安排"],
  },
  {
    targetId: "hub:classrooms",
    reason: "空教室与自习地点",
    strong: ["空教室", "自习室", "找教室", "哪里可以自习", "没课的教室", "教室占用", "通宵自习"],
    cues: ["自习", "背书", "安静", "没人", "找地方", "学习", "学习的地方", "六教", "三教", "四教", "五教", "一教", "二教", "建筑馆"],
  },
  {
    targetId: "hub:bookings",
    reason: "图书馆与空间预约",
    strong: ["预约记录", "图书馆座位", "约座", "占座", "研讨间", "体育场馆", "约场地", "公共空间", "空间预约"],
    cues: ["图书馆", "北馆", "西馆", "逸夫", "文图", "李文正", "座位", "预约", "羽毛球", "篮球", "乒乓球", "网球", "小组讨论", "场馆"],
  },
  {
    targetId: "hub:dorm",
    reason: "宿舍电费与卫生",
    strong: ["电费", "购电", "剩余电量", "还有多少电", "查寝", "卫生分", "宿舍卫生", "宿舍电", "买电", "充点电"],
    cues: ["宿舍", "寝室", "停电", "没电", "电量", "几度电", "跳闸", "空调", "紫荆", "公寓", "卫生"],
  },
  {
    targetId: "hub:network",
    reason: "校园网余额与设备",
    strong: ["校园网", "网费", "tunet", "在线设备", "流量超了", "连不上网", "断网"],
    cues: ["宽带", "流量", "ip", "mac", "下线", "欠费", "上网", "终端", "wifi"],
  },
  {
    targetId: "hub:gateway",
    reason: "校园网关与代理状态",
    strong: ["校园网关", "本机代理", "系统代理", "ca证书", "校外访问", "webvpn", "代理端口"],
    cues: ["网关", "代理", "vpn", "证书", "trust", "proxy", "gateway", "连内网", "校外"],
  },
  {
    targetId: "hub:physical",
    reason: "体质测试记录",
    strong: ["体测", "体质测试", "体能测试", "长跑成绩", "800米", "1000米", "引体向上", "肺活量", "立定跳远", "坐位体前屈"],
    cues: ["体育", "跑步", "身高", "体重", "bmi", "仰卧起坐", "50米", "及格"],
  },
  {
    targetId: "hub:finance",
    reason: "财务发放与发票",
    strong: ["财务", "银行代扣", "电子发票", "发票", "助研津贴", "津贴", "奖学金", "助学金", "勤工俭学", "补助到账"],
    cues: ["发钱", "到账", "补助", "工资", "劳务", "报销", "学费", "住宿费", "银行卡", "打款"],
  },
  {
    targetId: "hub:evaluation",
    reason: "教学评估",
    strong: ["教学评估", "评教", "给老师打分", "课程评估"],
    cues: ["评估", "评价老师", "问卷", "待评"],
  },
  {
    targetId: "hub:xk",
    reason: "选课结果与课评",
    strong: ["选课结果", "已选课程", "查课评", "课评", "抢课", "掉课", "给分好不好", "老师怎么样", "避雷"],
    cues: ["选课", "预选", "补退选", "抽签", "志愿", "口碑", "推荐选", "水课", "硬课", "zhjwxk"],
  },
  {
    targetId: "hub:coursex",
    reason: "全校开课目录检索",
    strong: ["全校课程", "开课目录", "全校开课", "搜课", "查课", "历年开课", "coursex"],
    cues: ["蹭课", "旁听", "课号", "开不开", "哪个系开", "培养方案"],
  },
  {
    targetId: "hub:services",
    reason: "校园在线办事服务",
    strong: ["校园服务", "办事大厅", "在学证明", "在读证明", "离校手续", "请假申请", "在线办事", "thos"],
    cues: ["证明", "盖章", "请假", "补办", "流程", "办理", "申请", "大厅", "报修"],
  },
  {
    targetId: "hub:news",
    reason: "校园新闻与门户公告",
    strong: ["校园新闻", "信息门户", "教务处通知", "门户公告", "最新公告", "订阅动态", "停课通知"],
    cues: ["新闻", "通知", "公告", "动态", "发文", "消息", "最近发生了什么"],
  },
  {
    targetId: "hub:cloud_repos",
    targetKind: "cloud_node",
    reason: "清华云盘资料库",
    strong: ["清华云盘", "资料库", "看云盘", "打开云盘", "seafile", "同步盘", "共享盘"],
    cues: ["云盘", "网盘", "文件", "目录", "共享", "上传", "下载"],
  },
  {
    targetId: "hub:gitlab",
    reason: "清华 GitLab 仓库",
    strong: ["gitlab", "代码仓库", "合并请求", "git仓库"],
    cues: ["git", "代码", "仓库", "repo", "issue", "mr", "分支", "提交", "源码"],
  },
  {
    targetId: "hub:vault",
    reason: "暂存箱与收藏",
    strong: ["暂存箱", "vault", "中转站", "稍后看"],
    cues: ["收藏", "暂存", "箱子", "存起来", "待看"],
  },
  {
    targetId: "hub:mail",
    reason: "清华邮箱收件箱",
    strong: ["清华邮箱", "收件箱", "收邮件", "看邮件", "查邮件", "老师回信", "验证码邮件"],
    cues: ["邮箱", "邮件", "来信", "回信", "email", "mail", "发信"],
  },
  {
    targetId: "hub:organizations",
    reason: "组织与团队",
    strong: ["组织", "社团", "项目组", "团队"],
    cues: ["成员", "协作", "org"],
  },
  {
    targetId: "hub:contacts",
    reason: "联系人与好友",
    strong: ["联系人", "通讯录", "好友列表"],
    cues: ["好友", "找人", "联系方式", "联系"],
  },
  {
    targetId: "hub:tasks",
    reason: "定时任务与收件箱",
    strong: ["定时任务", "后台任务", "自动任务", "任务收件箱"],
    cues: ["定时", "自动化", "cron", "推送", "提醒"],
  },
  {
    targetId: "hub:settings",
    reason: "系统设置与决策大脑",
    strong: ["打开设置", "设置", "换主题", "深色模式", "浅色模式", "夜间模式", "护眼模式", "决策大脑", "神经网络", "配置模型", "接入模型", "导出习惯", "重置习惯", "通知权限", "定位权限", "切换模式", "离线演示"],
    cues: ["主题", "深色", "浅色", "暗黑", "黑夜", "偏好", "权限", "缓存", "清空缓存", "api", "模型", "注入", "大脑", "重排", "布局", "疯狂模式"],
  },
  {
    targetId: "hub:profile",
    reason: "个人学籍信息",
    strong: ["学籍信息", "学籍", "个人信息", "我的学号", "我什么专业", "个人档案"],
    cues: ["院系", "专业", "班级", "档案", "学号", "身份"],
  },
  {
    targetId: "hub:all",
    reason: "浏览全部功能",
    strong: ["全部功能", "所有功能", "有哪些功能", "你能干嘛", "能做什么", "功能列表", "功能目录"],
    cues: ["目录", "菜单", "大全", "一览", "帮忙"],
  },
];

const URGENT_RE = /最近|最急|快到期|快截止|紧急|马上|今晚|今天|明天|下一|还没交|未交|待交/;
const ASCII_RE = /^[a-z0-9]+$/;
const ASCII_CHAR = /[a-z0-9_]/;
const STRIP_PUNCT = /[\s\u3000，。、；：！？,.;:!?()（）【】[\]"'“”‘’\-—_/\\]+/g;
const FILLER_RE = /你好|请问|麻烦|帮我|给我|替我|想要|我想|我要|能否|能不能|可以|可不可以|一下|一下子|看看|看一下|查查|查一下|找找|找一下|告诉我|到底|现在|目前|顺便|还有|有没有|是不是|怎么回事|啊|呀|呢|吧|吗|嘛|哦|啦|哈/g;

function normalizeSentence(raw: string): { compact: string; core: string; isSentence: boolean } {
  const lower = raw.toLowerCase().trim();
  const compact = lower.replace(STRIP_PUNCT, "");
  const core = compact.replace(FILLER_RE, "");
  const isSentence = compact.length >= 4;
  return { compact, core: core.length >= 2 ? core : compact, isSentence };
}

function containsCue(haystack: string, cue: string): boolean {
  const c = cue.toLowerCase().replace(STRIP_PUNCT, "");
  if (!c) return false;
  if (!ASCII_RE.test(c)) return haystack.includes(c);
  let from = 0;
  for (;;) {
    const i = haystack.indexOf(c, from);
    if (i < 0) break;
    const before = i > 0 ? haystack[i - 1]! : "";
    const after = i + c.length < haystack.length ? haystack[i + c.length]! : "";
    if (!ASCII_CHAR.test(before) && !ASCII_CHAR.test(after)) return true;
    from = i + 1;
  }
  return false;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 解析用户输入（尤其完整自然语言长句），返回每个候选 option.id 的语义意图匹配分与简短识别理由。
 * 无关乱码（如 zzzznonexistent999）返回空 Map，绝不强猜误命中。
 */
export function understandSentence(query: string, items: DecisionOption[]): Map<string, IntentMatch> {
  const out = new Map<string, IntentMatch>();
  const { compact, core } = normalizeSentence(query);
  if (compact.length < 2) return out;

  const urgent = URGENT_RE.test(compact);

  /* 1. 领域语义原型打分（支持完全不含功能原字的日常口语表达） */
  const domainScores = new Map<string, { score: number; reason: string; kind?: string }>();
  for (const rule of DOMAIN_RULES) {
    let strongHits = 0;
    let strongBonus = 0;
    for (const s of rule.strong) {
      if (containsCue(compact, s) || containsCue(core, s)) {
        strongHits += 1;
        strongBonus += Math.min(0.18, s.length * 0.035);
      }
    }
    let cueHits = 0;
    let cueWeight = 0;
    for (const c of rule.cues) {
      if (containsCue(compact, c) || containsCue(core, c)) {
        cueHits += 1;
        cueWeight += c.length >= 2 ? 0.24 : 0.16;
      }
    }
    if (strongHits === 0 && cueHits === 0) continue;
    let score = 0;
    if (strongHits > 0) {
      score = Math.min(0.95, 0.56 + strongBonus + Math.min(0.24, cueWeight * 0.6));
    } else if (cueHits >= 2) {
      score = Math.min(0.86, 0.28 + cueWeight);
    } else if (cueWeight >= 0.24) {
      score = 0.42;
    } else if (compact.length <= 4 && cueHits === 1) {
      score = 0.36;
    }
    if (score >= 0.34) {
      domainScores.set(rule.targetId, { score, reason: rule.reason, kind: rule.targetKind });
    }
  }

  /* 2. 识别长句里点名的具体课程（用于「交数据结构作业」「线代课件在哪」跨槽位联动） */
  const mentionedCourses: Array<{ id: string; label: string; norm: string }> = [];
  for (const it of items) {
    if (!it.id.startsWith("course:")) continue;
    const normLabel = it.label.toLowerCase().replace(STRIP_PUNCT, "");
    const shortLabel = normLabel.replace(/[ab]?\(\d+\)|（\d+）|概论|导论|基础$/g, "");
    if (
      (normLabel.length >= 2 && compact.includes(normLabel)) ||
      (shortLabel.length >= 2 && compact.includes(shortLabel))
    ) {
      mentionedCourses.push({ id: it.id, label: it.label, norm: normLabel });
    }
  }

  const hwDomain = domainScores.get("hub:homeworks");
  const courseDomain = domainScores.get("hub:courses");
  const cloudDomain = domainScores.get("hub:cloud_repos");
  const wantsFiles = /课件|讲义|ppt|pdf|大纲|笔记/.test(compact);
  const wantsBbs = /讨论区|帖子|问答/.test(compact);

  const upsert = (id: string, score: number, reason?: string, domainId?: string) => {
    const s = clamp01(score);
    if (s < 0.34) return;
    const prev = out.get(id);
    if (!prev || s > prev.score) out.set(id, { score: s, reason: reason ?? prev?.reason, domainId: domainId ?? prev?.domainId });
  };

  /* 3. 将领域意图与反向实体包含映射到实际候选列表 */
  for (const it of items) {
    const direct = domainScores.get(it.id);
    if (direct) {
      upsert(it.id, direct.score, direct.reason, it.id);
    }

    /* 反向包含：完整句子里直接提到候选标题（如「打开紫荆书院共享云盘」或「帮我交PA3」） */
    const tLabel = it.label.toLowerCase().replace(STRIP_PUNCT, "");
    if (tLabel.length >= 2 && containsCue(compact, tLabel)) {
      const lenBoost = Math.min(0.28, tLabel.length * 0.045);
      const isCap = it.id.startsWith("cap-");
      upsert(it.id, (isCap ? 0.52 : 0.62) + lenBoost, `命中「${it.label}」`);
    }

    /* 具体课程被点名时的跨槽位精准提权 */
    if (it.id.startsWith("homework:")) {
      const courseHit = mentionedCourses.find((c) => (it.keywords ?? []).includes(c.label) || it.label.toLowerCase().includes(c.norm));
      const isPending = (it.prior ?? 0) >= 0.45;
      if (courseHit && hwDomain) {
        const boost = isPending ? (urgent ? 0.99 : 0.96) : 0.72;
        upsert(it.id, boost, `${courseHit.label} 作业`, "hub:homeworks");
      } else if (hwDomain && urgent && isPending) {
        upsert(it.id, Math.min(0.92, hwDomain.score + 0.08), "最近待交作业", "hub:homeworks");
      } else if (courseHit && !wantsFiles && !wantsBbs) {
        upsert(it.id, isPending ? 0.68 : 0.48, `${courseHit.label} 相关作业`);
      }
    } else if (it.id.startsWith("course:")) {
      const courseHit = mentionedCourses.find((c) => c.id === it.id);
      if (courseHit) {
        const boost = wantsFiles || wantsBbs ? 0.98 : hwDomain ? 0.76 : 0.9 + (courseDomain ? 0.06 : 0);
        upsert(it.id, boost, wantsFiles ? `${courseHit.label} 课件` : `${courseHit.label} 课程`, "hub:courses");
      }
    } else if (it.id.startsWith("cloud_node:")) {
      const courseHit = mentionedCourses.find((c) => (it.keywords ?? []).includes(c.label) || it.label.toLowerCase().includes(c.norm));
      if (courseHit && cloudDomain) {
        upsert(it.id, 0.95, `${courseHit.label} 云盘`, "hub:cloud_repos");
      }
    }
  }

  return out;
}
