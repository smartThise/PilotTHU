import { pilotFetch, reportPilotError } from "./diagnostics.ts";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";
import { ui } from "@pilotthu/gui";
import { CampusLink } from "./CampusControls.tsx";
import { CARD_PORTAL, CARD_SESSION_HELP, inCampusCardBankWindow, requestCampusCardRecharge } from "./cardRecharge.ts";
import type { CardChannel } from "./campusIntent.ts";

const PRESETS = [20, 50, 100, 200, 300];
const CHANNEL_LABEL: Record<CardChannel, string> = {
  alipay: "支付宝扫码",
  wechat: "微信扫码",
  bank: "绑定银行卡圈存",
};

export function CardRechargePanel({
  isReal,
  cardError,
  onPaid,
  onToast,
}: {
  isReal: boolean;
  cardError?: string;
  onPaid: () => Promise<unknown>;
  onToast: (msg: string) => void;
}) {
  const [amountText, setAmountText] = useState("100");
  const [channel, setChannel] = useState<CardChannel>("alipay");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const [sessionRequired, setSessionRequired] = useState(false);

  const amount = Number(amountText);
  const valid = Number.isFinite(amount) && amount >= 10 && amount <= 5000;

  const submit = async () => {
    if (!isReal) {
      onToast("离线演示模式不会发起真实充值");
      setConfirming(false);
      return;
    }
    if (channel === "bank" && !inCampusCardBankWindow()) {
      setStatusMsg("银行卡圈存时段为 06:00 至 20:40，当前请改用支付宝或微信扫码充值");
      setConfirming(false);
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    setQrUrl(null);
    try {
      const data = await requestCampusCardRecharge(amount, channel);
      if (!data.ok) {
        if (data.code === "CARD_SESSION_REQUIRED") setSessionRequired(true);
        else setStatusMsg(ui("暂未确认充值结果，请先核对校园卡流水"));
      } else if (channel === "bank") {
        setSessionRequired(false);
        setStatusMsg(`已提交 ${amount.toFixed(2)} 元银行卡圈存请求`);
        onToast("圈存请求已提交，正在刷新余额");
        onPaid();
      } else if (data.url) {
        setSessionRequired(false);
        setQrUrl(data.url);
        setStatusMsg(`请使用${channel === "alipay" ? "支付宝" : "微信"}扫描下方二维码支付 ${amount.toFixed(2)} 元`);
      } else {
        reportPilotError("card.recharge", "PAYMENT_QR_MISSING");
      }
    } catch {
      setStatusMsg(ui("暂未确认充值结果，请先核对校园卡流水"));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <section className="pv-panel" aria-label="校园卡充值">
      <div className="pv-panel-head">
        <h3>校园卡充值</h3>
        <span className="pv-muted">最低 10 元</span>
      </div>
      {(cardError || sessionRequired) && <div className="pv-note" role="status">
        {ui(sessionRequired || cardError === "CARD_SESSION_REQUIRED" ? CARD_SESSION_HELP : "暂时无法读取余额")}{" "}
        {(sessionRequired || cardError === "CARD_SESSION_REQUIRED") &&
          <CampusLink url={CARD_PORTAL} className="pilot-tool">{ui("打开 WebVPN")}</CampusLink>}
        <button type="button" className="pilot-tool" disabled={busy || rechecking} onClick={() => {
          setRechecking(true);
          void onPaid().finally(() => { setSessionRequired(false); setRechecking(false); });
        }}>{ui(rechecking ? "正在读取…" : "重试")}</button>
      </div>}
      <div className="pt-pills">
        {PRESETS.map((v) => (
          <button key={v} type="button" className="pt-pill pt-pill--sm" aria-pressed={amount === v} onClick={() => setAmountText(String(v))}>
            {v} 元
          </button>
        ))}
        <input
          className="pv-input pv-input--num"
          type="number"
          min={10}
          max={5000}
          step={1}
          value={amountText}
          onChange={(e) => setAmountText(e.target.value)}
          placeholder="自定义金额"
        />
      </div>
      <div className="pt-pills">
        {(["alipay", "wechat", "bank"] as const).map((ch) => (
          <button key={ch} type="button" className="pt-pill pt-pill--sm" aria-pressed={channel === ch} onClick={() => { setChannel(ch); setQrUrl(null); setStatusMsg(null); }}>
            {CHANNEL_LABEL[ch]}
          </button>
        ))}
      </div>
      {!confirming ? (
        <div className="pv-row">
          <button type="button" className="pt-btn" disabled={busy || !valid} onClick={() => setConfirming(true)}>
            {valid ? `${CHANNEL_LABEL[channel]} ${amount.toFixed(2)} 元` : "请输入 10 至 5000 元"}
          </button>
          <button type="button" className="pilot-tool" onClick={onPaid}>
            刷新余额
          </button>
        </div>
      ) : (
        <div className="pv-confirm">
          <div className="pv-muted">
            确认通过<strong>{CHANNEL_LABEL[channel]}</strong>为校园卡充值 <strong>{amount.toFixed(2)} 元</strong>？
            {channel === "bank" ? " 该操作会直接从已绑定银行卡扣款圈存。" : " 将生成一次性支付二维码，扫码后才会扣款。"}
          </div>
          <div className="pv-row">
            <button type="button" className="pt-btn" disabled={busy} onClick={() => void submit()}>
              {busy ? "处理中……" : channel === "bank" ? "确认立即圈存" : "确认生成二维码"}
            </button>
            <button type="button" className="pt-btn pt-btn--quiet" disabled={busy} onClick={() => setConfirming(false)}>
              取消
            </button>
          </div>
        </div>
      )}
      {statusMsg && <div className="pv-note">{statusMsg}</div>}
      {qrUrl && (
        <div className="pv-qr-box">
          <div className="pv-qr-paper">
            <QRCodeSVG value={qrUrl} size={184} level="M" />
          </div>
          <div className="pv-row">
            <button type="button" className="pt-pill pt-pill--sm" onClick={() => { setQrUrl(null); onPaid(); }}>
              我已完成支付，刷新余额
            </button>
            <button type="button" className="pilot-tool" onClick={() => { void navigator.clipboard?.writeText(qrUrl); onToast("已复制支付链接"); }}>
              复制链接
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export function DormRechargePanel({
  isReal,
  onPaid,
  onToast,
}: {
  isReal: boolean;
  onPaid: () => void;
  onToast: (msg: string) => void;
}) {
  const [amountText, setAmountText] = useState("50");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const amount = Number(amountText);
  const valid = Number.isFinite(amount) && amount >= 10 && amount <= 5000;

  const submit = async () => {
    if (!isReal) {
      onToast("离线演示模式不会发起真实电费充值");
      setConfirming(false);
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    setQrUrl(null);
    try {
      const res = await pilotFetch("/__pilot/dorm/recharge", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ amount, confirm: true }),
      });
      const data = (await res.json()) as { ok?: boolean; qrUrl?: string; message?: string };
      if (data.ok && data.qrUrl) {
        setQrUrl(data.qrUrl);
        setStatusMsg(`请使用支付宝扫描下方二维码充值电费 ${amount.toFixed(2)} 元`);
      } else {
        setStatusMsg(null);
      }
    } catch {
      setStatusMsg(null);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <section className="pv-panel" aria-label="宿舍电费充值">
      <div className="pv-panel-head">
        <h3>宿舍电费充值</h3>
        <span className="pv-muted">支付宝扫码，最低 10 元</span>
      </div>
      <div className="pt-pills">
        {[20, 50, 100, 200].map((v) => (
          <button key={v} type="button" className="pt-pill pt-pill--sm" aria-pressed={amount === v} onClick={() => setAmountText(String(v))}>
            {v} 元
          </button>
        ))}
        <input
          className="pv-input pv-input--num"
          type="number"
          min={10}
          max={5000}
          step={1}
          value={amountText}
          onChange={(e) => setAmountText(e.target.value)}
        />
      </div>
      {!confirming ? (
        <button type="button" className="pt-btn" disabled={busy || !valid} onClick={() => setConfirming(true)}>
          生成支付宝充值码 ({valid ? `${amount.toFixed(2)} 元` : "需 >= 10 元"})
        </button>
      ) : (
        <div className="pv-confirm">
          <div className="pv-muted">确认生成 {amount.toFixed(2)} 元宿舍电费支付宝付款码？</div>
          <div className="pv-row">
            <button type="button" className="pt-btn" disabled={busy} onClick={() => void submit()}>
              {busy ? "正在下单……" : "确认生成"}
            </button>
            <button type="button" className="pt-btn pt-btn--quiet" disabled={busy} onClick={() => setConfirming(false)}>
              取消
            </button>
          </div>
        </div>
      )}
      {statusMsg && <div className="pv-note">{statusMsg}</div>}
      {qrUrl && (
        <div className="pv-qr-box">
          <div className="pv-qr-paper">
            <QRCodeSVG value={qrUrl} size={184} level="M" />
          </div>
          <button type="button" className="pt-pill pt-pill--sm" onClick={() => { setQrUrl(null); onPaid(); }}>
            已完成支付，刷新电费
          </button>
        </div>
      )}
    </section>
  );
}
