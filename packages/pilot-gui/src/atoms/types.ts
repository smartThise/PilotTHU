import type { AtomSpec, EntityRef } from "@pilotthu/brain";
import type { ReactNode } from "react";

/** 大脑预测的指针：这些字样会被画上虚线，意思是「我猜你想点这儿」。 */
export interface PointerSpec {
  /** 文本里出现的字样 */
  label: string;
  ref: EntityRef;
  /** 神经网络与点击历史预测出的置信档位 */
  tier?: "strong" | "mid" | "soft";
}

/** 原子与宿主之间的唯一通道。写操作只能走 onMutation，且只由 ConfirmGate 触发。 */
export interface AtomHost {
  timetableChrome?: ReactNode;
  timetableSettings?: ReactNode;
  onEntityRef: (ref: EntityRef) => void;
  /** 「什么可以点」由大脑判定：只有这里列出的字样才画虚线 */
  pointers?: PointerSpec[];
  /** 只读交互：筛选、选择、展开、暂存草稿…… */
  onAction: (atomId: string, action: string, payload?: unknown) => void;
  /** 写操作：必须经用户显式确认，绝无自动路径 */
  onMutation: (atomId: string, action: string, payload?: unknown) => void;
}

export interface AtomProps {
  spec: AtomSpec;
  host: AtomHost;
}
