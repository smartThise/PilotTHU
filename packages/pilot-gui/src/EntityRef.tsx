import type { EntityRef } from "@pilotthu/brain";
import type { ReactNode } from "react";

/** 一切可交互语义元素的统一封装：点击必进 IFGO，不硬编码去哪个 Tab。 */
export function EntityRefLink({
  entityRef,
  onOpen,
  children,
}: {
  entityRef: EntityRef;
  onOpen: (ref: EntityRef) => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className="pt-entity-ref"
      data-entity-kind={entityRef.kind}
      data-entity-id={entityRef.id}
      title={entityRef.sublabel ?? entityRef.kind}
      onClick={() => onOpen(entityRef)}
    >
      {children ?? entityRef.label}
    </button>
  );
}
