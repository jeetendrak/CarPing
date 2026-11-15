import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { jsPDF } from 'jspdf';
import { Download, Printer, FileText } from 'lucide-react';

interface QrStickerProps {
  scanUrl: string;
  tagId?: string;
  headerText?: string;
  footerText?: string;
  subtitleText?: string;
  accentColor?: string;
  size?: 'sm' | 'md' | 'lg';
  showActions?: boolean;
  orgBrandName?: string;
}

export function QrSticker({
  scanUrl,
  tagId,
  headerText = 'CARPING',
  subtitleText = 'SCAN TO CONTACT VEHICLE OWNER',
  footerText = 'SCAN. ALERT. CONNECT.',
  accentColor = '#FFC900',
  size = 'md',
  showActions = false,
  orgBrandName,
}: QrStickerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [dataUrl, setDataUrl] = useState<string>('');

  const qrPixelSize = size === 'sm' ? 140 : size === 'lg' ? 220 : 180;

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(scanUrl, {
      width: 512,
      margin: 2,
      color: {
        dark: '#0B1D33',
        light: '#FFFFFF',
      },
      errorCorrectionLevel: 'H',
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch((err) => console.error('QR generation failed:', err));

    if (canvasRef.current) {
      QRCode.toCanvas(canvasRef.current, scanUrl, {
        width: qrPixelSize,
        margin: 2,
        color: {
          dark: '#0B1D33',
          light: '#FFFFFF',
        },
        errorCorrectionLevel: 'H',
      }).catch((err) => console.error('QR canvas failed:', err));
    }

    return () => {
      active = false;
    };
  }, [scanUrl, qrPixelSize]);

  const buildStickerCanvas = async (): Promise<HTMLCanvasElement> => {
    const canvas = document.createElement('canvas');
    canvas.width = 720;
    canvas.height = 960;
    const ctx = canvas.getContext('2d')!;

    // White background with subtle border
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, 720, 960);

    // Top Yellow Header
    ctx.fillStyle = accentColor;
    ctx.fillRect(0, 0, 720, 140);
    ctx.fillStyle = '#0B1D33';
    ctx.font = '800 56px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(orgBrandName ? `${headerText} · ${orgBrandName}` : headerText, 360, 90);

    // Subheading
    ctx.fillStyle = '#0B1D33';
    ctx.font = '700 28px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(subtitleText, 360, 210);

    // Real QR image in center with quiet zone
    if (dataUrl) {
      const img = new Image();
      await new Promise<void>((resolve) => {
        img.onload = () => resolve();
        img.src = dataUrl;
      });
      ctx.drawImage(img, 110, 245, 500, 500);
    }

    // Tag ID line (zero phone numbers)
    if (tagId) {
      ctx.fillStyle = '#64748B';
      ctx.font = '500 20px "JetBrains Mono", monospace';
      ctx.fillText(`TAG ID: ${tagId}`, 360, 785);
    }

    // Bottom Yellow Footer
    ctx.fillStyle = accentColor;
    ctx.fillRect(0, 820, 720, 140);
    ctx.fillStyle = '#0B1D33';
    ctx.font = '800 34px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(footerText, 360, 902);

    return canvas;
  };

  const handleDownloadPng = async () => {
    const stickerCanvas = await buildStickerCanvas();
    const link = document.createElement('a');
    link.download = `carping-sticker-${tagId || 'qr'}.png`;
    link.href = stickerCanvas.toDataURL('image/png');
    link.click();
  };

  const handleDownloadPdf = async (multiSheet: boolean) => {
    const stickerCanvas = await buildStickerCanvas();
    const imgData = stickerCanvas.toDataURL('image/png');
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
    });

    if (!multiSheet) {
      // Single centered car windshield sticker (90mm x 120mm)
      pdf.setFontSize(11);
      pdf.setTextColor(11, 29, 51);
      pdf.text('CarPing Printable Vehicle QR Sticker — Cut along outer border', 105, 22, {
        align: 'center',
      });
      pdf.addImage(imgData, 'PNG', 60, 35, 90, 120);
      pdf.setDrawColor(203, 213, 225);
      pdf.rect(60, 35, 90, 120);
      pdf.setFontSize(9);
      pdf.setTextColor(100, 116, 139);
      pdf.text(
        'Place inside front windshield or rear glass facing outward. Never share your personal mobile number.',
        105,
        168,
        { align: 'center' }
      );
    } else {
      // 4-up multi-sticker print sheet
      pdf.setFontSize(10);
      pdf.setTextColor(11, 29, 51);
      pdf.text('CarPing Multi-Sticker Print Sheet (4x Copies)', 105, 14, {
        align: 'center',
      });
      const coords = [
        [20, 22],
        [110, 22],
        [20, 152],
        [110, 152],
      ];
      for (const [x, y] of coords) {
        pdf.addImage(imgData, 'PNG', x, y, 80, 108);
        pdf.setDrawColor(203, 213, 225);
        pdf.rect(x, y, 80, 108);
      }
    }

    pdf.save(`carping-${multiSheet ? 'sheet' : 'sticker'}-${tagId || 'qr'}.pdf`);
  };

  const containerWidth =
    size === 'sm' ? 'w-56' : size === 'lg' ? 'w-80' : 'w-68';

  return (
    <div className="flex flex-col items-center">
      <div
        className={`${containerWidth} overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-sm`}
      >
        <div
          className="px-4 py-3 text-center"
          style={{ backgroundColor: accentColor }}
        >
          <p className="font-display text-lg font-extrabold tracking-wider text-[#0B1D33]">
            {orgBrandName ? `${headerText} · ${orgBrandName}` : headerText}
          </p>
        </div>

        <div className="flex flex-col items-center bg-white px-5 py-4">
          <p className="mb-3 text-center font-display text-[11px] font-bold tracking-wide text-[#0B1D33]">
            {subtitleText}
          </p>
          <div className="rounded-xl border border-[#E2E8F0] bg-white p-2">
            <canvas ref={canvasRef} className="block" />
          </div>
          {tagId && (
            <p className="mt-2 font-mono-tabular text-[11px] text-[#64748B]">
              {tagId}
            </p>
          )}
        </div>

        <div
          className="px-4 py-2.5 text-center"
          style={{ backgroundColor: accentColor }}
        >
          <p className="font-display text-xs font-extrabold tracking-widest text-[#0B1D33]">
            {footerText}
          </p>
        </div>
      </div>

      {showActions && (
        <div className="no-print mt-4 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={handleDownloadPng}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#0B1D33] transition-colors hover:bg-[#F5F7FA] whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            PNG
          </button>
          <button
            type="button"
            onClick={() => handleDownloadPdf(false)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#0B1D33] transition-colors hover:bg-[#F5F7FA] whitespace-nowrap"
          >
            <FileText className="h-3.5 w-3.5" />
            Single PDF
          </button>
          <button
            type="button"
            onClick={() => handleDownloadPdf(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B1D33] px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#07182B] whitespace-nowrap"
          >
            <Printer className="h-3.5 w-3.5" />
            A4 Sheet PDF
          </button>
        </div>
      )}
    </div>
  );
}
