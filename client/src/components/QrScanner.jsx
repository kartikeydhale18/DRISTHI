import React, { useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import jsQR from 'jsqr';
import { Camera, CameraOff, Upload } from 'lucide-react';

/**
 * Extract the JWS token from a scanned QR payload (either a full /v/<token> URL or raw token).
 */
function extractToken(decodedText) {
  const trimmed = (decodedText || '').trim();
  const match = trimmed.match(/\/v\/([^/?#]+)/);
  if (match && match[1]) {
    return decodeURIComponent(match[1]);
  }
  return trimmed;
}

/**
 * Decode a QR code from an image File using jsQR on an offscreen canvas
 * (with automatic white quiet-zone padding fallback for tight exports).
 */
function decodeQrFromImageFile(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      try {
        const tryDecode = (pad, scale) => {
          const w = Math.round(img.width * scale + pad * 2);
          const h = Math.round(img.height * scale + pad * 2);
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(img, pad, pad, img.width * scale, img.height * scale);
          const imageData = ctx.getImageData(0, 0, w, h);
          return jsQR(imageData.data, w, h, { inversionAttempts: 'attemptBoth' });
        };

        const result =
          tryDecode(0, 1) ||
          tryDecode(24, 2) ||
          tryDecode(40, 1);

        URL.revokeObjectURL(objectUrl);
        if (result?.data) {
          resolve(result.data);
        } else {
          reject(new Error('No QR code found in image'));
        }
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Failed to load image'));
    };

    img.src = objectUrl;
  });
}

export default function QrScanner({ onScan }) {
  const regionId = useId().replace(/:/g, '_');
  const scannerRef = useRef(null);
  const fileInputRef = useRef(null);

  const [scanning, setScanning] = useState(false);
  const [camError, setCamError] = useState(null);

  async function stopCamera() {
    if (scannerRef.current) {
      try {
        if (scannerRef.current.isScanning) {
          await scannerRef.current.stop();
        }
        scannerRef.current.clear();
      } catch {
        // ignore cleanup errors
      }
      scannerRef.current = null;
    }
    setScanning(false);
  }

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, []);

  async function startCamera() {
    setCamError(null);
    try {
      const qr = new Html5Qrcode(regionId);
      scannerRef.current = qr;
      setScanning(true);

      await qr.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        async (decodedText) => {
          const token = extractToken(decodedText);
          await stopCamera();
          onScan(token);
        },
        () => {
          // ignore per-frame decode misses
        }
      );
    } catch (err) {
      setScanning(false);
      setCamError(
        err?.message ||
          'Could not access camera. Please allow camera permission or upload a QR image below.'
      );
    }
  }

  async function handleFileUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setCamError(null);
    try {
      await stopCamera();
      const decodedText = await decodeQrFromImageFile(file);
      onScan(extractToken(decodedText));
    } catch {
      setCamError('No valid DRISTHI QR code detected in that image.');
    } finally {
      e.target.value = '';
    }
  }

  return (
    <div className="space-y-3">
      {/* Camera Viewfinder Container */}
      <div
        id={regionId}
        className={`w-full rounded-xl overflow-hidden bg-slate-900 border border-slate-300 ${
          scanning ? 'min-h-[260px]' : 'hidden'
        }`}
      />

      {camError && (
        <div className="bg-amber-50 border border-amber-300 text-amber-900 text-xs rounded-xl p-3">
          {camError}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {!scanning ? (
          <button
            type="button"
            onClick={startCamera}
            className="bg-emerald-600 hover:bg-emerald-700 text-white py-3 px-4 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 shadow-sm transition"
          >
            <Camera className="w-4 h-4" />
            Open Camera Scanner
          </button>
        ) : (
          <button
            type="button"
            onClick={stopCamera}
            className="bg-rose-600 hover:bg-rose-700 text-white py-3 px-4 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 shadow-sm transition"
          >
            <CameraOff className="w-4 h-4" />
            Stop Camera
          </button>
        )}

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 py-3 px-4 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 transition"
        >
          <Upload className="w-4 h-4" />
          Scan QR Image
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleFileUpload}
          className="hidden"
        />
      </div>
    </div>
  );
}
