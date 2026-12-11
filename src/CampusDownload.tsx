import { useState, type ComponentPropsWithoutRef } from "react";
import { ui } from "@pilotthu/gui";
import { isAndroidRuntime } from "./runtimeBridge.ts";
import { saveAndroidFile } from "./androidBackend.ts";
import { reportPilotError } from "./diagnostics.ts";

type Props = Omit<ComponentPropsWithoutRef<"a">, "download" | "href" | "onClick"> & { href: string; name: string };

export function CampusDownload({ href, name, children, className, style, ...props }: Props) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!isAndroidRuntime() || !href.startsWith("/__pilot/file/")) {
    return <a {...props} href={href} download={name} className={className} style={style}>{children}</a>;
  }
  return <>
    <button type="button" className={className} style={style} disabled={busy} onClick={() => {
      setBusy(true);
      setFailed(false);
      void saveAndroidFile(href, name).catch(error => {
        setFailed(true);
        reportPilotError("file.android-save", error);
      }).finally(() => setBusy(false));
    }}>{children}</button>
    {failed && <small role="status">{ui("文件保存失败")}</small>}
  </>;
}
