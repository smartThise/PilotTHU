import { WeekGrid } from "./WeekGrid.tsx";
import type { AtomType } from "@pilotthu/brain";
import type { ReactElement } from "react";
import { AttachmentRow, EmptyOrError, ItemStream, KeyValueGrid } from "./collection.tsx";
import { DocPreviewer, ProbMatrix, SlotMatrix } from "./composite.tsx";
import { Countdown, EntityChip, MetaStrip, MetricTile, RichDoc, Sparkline, StatusBadge, TextHero } from "./info.tsx";
import { ActionButton, ConfirmGate, FileDropzone, OptionPills, QuickFilterInput, TextComposer } from "./interaction.tsx";
import type { AtomProps } from "./types.ts";

const REGISTRY: Record<AtomType, (props: AtomProps) => ReactElement> = {
  TextHero,
  MetaStrip,
  StatusBadge,
  Countdown,
  RichDoc,
  MetricTile,
  Sparkline,
  EntityChip,
  ItemStream,
  KeyValueGrid,
  AttachmentRow,
  EmptyOrError,
  TextComposer,
  FileDropzone,
  OptionPills,
  QuickFilterInput,
  ActionButton,
  ConfirmGate,
  DocPreviewer,
  WeekGrid,
  ProbMatrix,
  SlotMatrix,
};

/** 封闭 22 原语 → 组件。清单里出现目录外类型时渲染为可读占位，不静默消失。 */
export function AtomView(props: AtomProps) {
  const Cmp = REGISTRY[props.spec.type];
  if (!Cmp) return <span className="pt-metric-hint">未知原子：{props.spec.type}</span>;
  return <Cmp {...props} />;
}
