'use client';

import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { ticketIdFromScan } from '@/lib/ticket-qr';
import { Modal } from './ui';

type Detector = { detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue: string }>> };

async function readFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement, detector?: Detector) {
  if (detector) {
    const codes = await detector.detect(video);
    return codes[0]?.rawValue ?? '';
  }
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) return '';
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return '';
  context.drawImage(video, 0, 0, width, height);
  return jsQR(context.getImageData(0, 0, width, height).data, width, height)?.data ?? '';
}

export function TicketScan({ onScan, onClose }: { onScan: (id: string, url: string) => void | Promise<unknown>; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scanned = useRef(false);
  const onScanRef = useRef(onScan);
  const [issue, setIssue] = useState('');
  onScanRef.current = onScan;

  useEffect(() => {
    let active = true;
    let stream: MediaStream | undefined;
    let frame = 0;
    const Detector = (window as Window & { BarcodeDetector?: new (options: { formats: string[] }) => Detector }).BarcodeDetector;
    const detector = Detector ? new Detector({ formats: ['qr_code'] }) : undefined;

    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (!active || !video.current) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        video.current.srcObject = stream;
        await video.current.play();
        const tick = async () => {
          if (!active || scanned.current || !video.current || !canvas.current) return;
          try {
            const value = await readFrame(video.current, canvas.current, detector);
            const id = value ? ticketIdFromScan(value) : null;
            if (id) {
              scanned.current = true;
              onScanRef.current(id, value);
              return;
            }
          } catch { /* Keep scanning through a dropped frame. */ }
          frame = window.requestAnimationFrame(() => { void tick(); });
        };
        frame = window.requestAnimationFrame(() => { void tick(); });
      } catch {
        if (active) setIssue('Camera access is needed to scan a ticket.');
      }
    }

    void start();
    return () => {
      active = false;
      window.cancelAnimationFrame(frame);
      stream?.getTracks().forEach(track => track.stop());
    };
  }, []);

  return <Modal title="Scan pass" description="Point the camera at the member QR code." onClose={onClose}>
    <div className="ticket-scan">
      <video ref={video} playsInline muted aria-label="Ticket camera" />
      <canvas ref={canvas} hidden />
      {issue ? <p role="alert">{issue}</p> : <p>Hold the QR in view. The signature and payment are checked as soon as it is read.</p>}
    </div>
  </Modal>;
}
