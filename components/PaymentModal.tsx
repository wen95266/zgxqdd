import React, { useState } from 'react';
import { User } from '../types';
import { X, Sparkles, Coins, ShieldCheck, ExternalLink } from 'lucide-react';
import { ToastState } from './FeedbackModal';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  onSuccess: () => void;
  onNotify?: (toast: ToastState) => void;
}

export const PaymentModal: React.FC<Props> = ({ isOpen, onClose, user, onSuccess, onNotify }) => {
  const [buyAmount, setBuyAmount] = useState<string>('50');
  const [isBuying, setIsBuying] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [manualInvoiceLink, setManualInvoiceLink] = useState<string | null>(null);

  // @ts-ignore
  const WebApp = window.Telegram?.WebApp;

  const notify = (message: string, tone: ToastState['tone'] = 'info') => {
    if (onNotify) {
      onNotify({ message, tone });
    } else if (WebApp?.showAlert) {
      WebApp.showAlert(message);
    } else {
      setStatusMsg(message);
    }
  };

  const handleConfirmBuy = async () => {
    const starsToBuy = parseInt(buyAmount, 10);
    if (!starsToBuy || starsToBuy <= 0) {
      notify("请输入有效的星星数量（正整数）。", 'warning');
      return;
    }

    if (isBuying || !user) return;
    setIsBuying(true);
    setManualInvoiceLink(null);
    setStatusMsg('正在创建充值订单...');

    try {
      const invoiceRes = await fetch('/api/create_invoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ telegram_id: user.telegram_id, stars: starsToBuy })
      });

      const invoiceData = await invoiceRes.json();

      if (!invoiceData.success) {
        if (invoiceData.error && invoiceData.error.includes("BOT_TOKEN")) {
          const testRes = await fetch('/api/buy_points', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ telegram_id: user.telegram_id, stars: starsToBuy })
          });
          const testData = await testRes.json();
          if (testData.success) {
            notify(`预览体验充值成功！获得 ${starsToBuy * 500} 积分。`, 'success');
            onSuccess();
            onClose();
            return;
          }
        }

        notify(`订单创建失败: ${invoiceData.error || "机器人配置异常"}`, 'warning');
        return;
      }

      const invoiceLink = invoiceData.invoice_link;

      if (WebApp?.openInvoice) {
        WebApp.openInvoice(invoiceLink, async (status: string) => {
          setIsBuying(false);
          if (status === 'paid') {
            notify("支付成功！游戏积分已到账。", 'success');
            setTimeout(onSuccess, 800);
            onClose();
          } else if (status === 'failed' || status === 'error') {
            notify("支付未完成或已被取消。", 'warning');
          }
        });
        return;
      }

      if (WebApp?.openTelegramLink) {
        WebApp.openTelegramLink(invoiceLink);
      } else {
        setManualInvoiceLink(invoiceLink);
      }
    } catch {
      notify("网络异常，无法连接支付服务器。", 'warning');
    } finally {
      setIsBuying(false);
      setStatusMsg('');
    }
  };

  if (!isOpen) return null;

  const quickPackages = [
    { stars: 20, points: 10000, desc: '入门' },
    { stars: 50, points: 25000, desc: '推举' },
    { stars: 100, points: 50000, desc: '豪礼' }
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4">
      <div
        role="dialog"
        aria-modal="true"
        className="bg-[#FAF7F0] border border-[#D5C7B4] w-full max-w-sm rounded-2xl p-6 relative shadow-2xl"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭充值窗口"
          className="absolute top-4 right-4 p-2 hover:bg-black/5 text-[#5C493A] rounded-full transition cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center justify-center space-x-2 border-b border-[#3D281C]/15 pb-3 mb-5">
          <Coins className="w-5 h-5 text-[#B93829]" />
          <h2 className="text-xl font-black font-serif text-[#2B231C] tracking-wide">积分星标充值</h2>
        </div>

        <div className="space-y-4">
          <div className="bg-white p-3 rounded-xl border border-[#DCD1C0] flex justify-between items-center text-sm font-bold text-[#5C493A]">
            <span>当前账户余额</span>
            <span className="text-[#B93829] font-mono tabular-nums text-base font-bold">
              {(user?.points ?? 0).toLocaleString()} 积分
            </span>
          </div>

          <div>
            <label className="text-xs font-bold text-[#5C493A] block mb-2 font-serif">选择快捷充值包</label>
            <div className="grid grid-cols-3 gap-2">
              {quickPackages.map(pkg => (
                <button
                  key={pkg.stars}
                  type="button"
                  onClick={() => setBuyAmount(pkg.stars.toString())}
                  className={`p-2.5 rounded-xl border text-center transition cursor-pointer ${
                    buyAmount === pkg.stars.toString()
                      ? 'bg-[#B93829] text-white border-[#B93829] shadow-xs font-bold'
                      : 'bg-white text-[#5C493A] border-[#DCD1C0] hover:border-[#B93829]/50'
                  }`}
                >
                  <div className="text-sm font-black font-mono tabular-nums">{pkg.stars} Stars</div>
                  <div className="text-[11px] font-semibold mt-0.5 tabular-nums">{pkg.points.toLocaleString()}</div>
                  <div className="text-[10px] opacity-80">{pkg.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-[#5C493A] font-serif block">
              自定义 Stars 数量 (1 Star = 500 积分)
            </label>
            <div className="relative">
              <input
                type="number"
                min="1"
                value={buyAmount}
                onChange={(e) => setBuyAmount(e.target.value)}
                className="w-full bg-white border border-[#DCD1C0] rounded-xl px-4 py-2.5 font-bold font-mono tabular-nums text-[#2B231C] text-base focus:outline-none focus:border-[#B93829]"
                placeholder="输入星星数量"
              />
              <span className="absolute right-3.5 top-3 text-xs font-bold text-amber-700">Stars</span>
            </div>
          </div>

          <div className="bg-white/85 border border-[#DCD1C0] p-3 rounded-xl text-xs text-[#5C493A] space-y-1">
            <div className="flex items-center gap-1.5 font-bold">
              <ShieldCheck className="w-4 h-4 text-[#B93829]" />
              <span>
                预计到账：<strong className="text-[#B93829] font-mono tabular-nums">{((parseInt(buyAmount, 10) || 0) * 500).toLocaleString()}</strong> 积分
              </span>
            </div>
            <div className="text-[11px] text-[#5C493A]/85">使用 Telegram Stars 官方安全支付，即充即到。</div>
          </div>

          {statusMsg && (
            <p className="text-center text-xs font-bold text-[#B93829]">{statusMsg}</p>
          )}

          {manualInvoiceLink && (
            <a
              href={manualInvoiceLink}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-2.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition"
            >
              <ExternalLink className="w-4 h-4" />
              <span>前往 Telegram 完成 Stars 支付</span>
            </a>
          )}

          <div className="pt-1 flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-2.5 bg-white hover:bg-stone-100 text-[#5C493A] border border-[#DCD1C0] font-bold rounded-xl transition cursor-pointer whitespace-nowrap"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleConfirmBuy}
              disabled={isBuying}
              className="flex-[2] py-2.5 bg-[#B93829] hover:bg-[#A0281A] active:scale-[0.99] text-white font-bold rounded-xl shadow-xs transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              <Sparkles className="w-4 h-4" />
              <span>{isBuying ? "正在处理..." : `确认支付 ${buyAmount || 0} Stars`}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
