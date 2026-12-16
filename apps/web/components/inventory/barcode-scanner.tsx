'use client';

import { ScanBarcode } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../../app/labels-provider';
import { type Reader, startReader } from '../../lib/inventory/barcode';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';

/**
 * A Scan button that opens the back camera and hands over the first barcode it reads (ADR 0088), then closes and
 * stops the camera. Without a camera (refused, none, not a secure page) it says to type the code instead; hardware
 * scanners type into the nearby field anyway.
 */
export function BarcodeScanButton({
  onCode,
  label,
  testId = 'scan-barcode',
}: {
  onCode: (code: string) => void;
  /** The button's accessible name; the default says "Scan barcode". */
  label?: string;
  testId?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // After a read, focus goes where the caller puts it (the item's line), not back to this button.
  const read = useRef(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={label ?? t('inventory.barcodes.scan')}
        onClick={() => {
          read.current = false;
          setOpen(true);
        }}
        data-testid={testId}
      >
        <ScanBarcode aria-hidden />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          closeLabel={t('platform.common.close')}
          onCloseAutoFocus={(e) => {
            if (read.current) e.preventDefault();
          }}
        >
          <DialogTitle>{t('inventory.barcodes.scan')}</DialogTitle>
          <DialogDescription>{t('inventory.barcodes.hint')}</DialogDescription>
          {open && (
            <Camera
              onCode={(code) => {
                read.current = true;
                setOpen(false);
                onCode(code);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Camera({ onCode }: { onCode: (code: string) => void }) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const done = useRef(onCode);
  useEffect(() => {
    done.current = onCode;
  }, [onCode]);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let reader: Reader | null = null;
    let cancelled = false;
    const stop = () => {
      reader?.stop();
      stream?.getTracks().forEach((track) => track.stop());
    };
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
        if (cancelled || !video.current) return stop();
        video.current.srcObject = stream;
        await video.current.play().catch(() => undefined);
        reader = await startReader(video.current, (code) => {
          if (cancelled) return;
          cancelled = true;
          navigator.vibrate?.(80);
          stop();
          done.current(code);
        });
        if (cancelled) stop();
      } catch {
        if (!cancelled) setFailed(true);
        stop();
      }
    })();
    return () => {
      cancelled = true;
      stop();
    };
  }, []);

  if (failed) {
    return (
      <p role="alert" className="text-sm" data-testid="scan-failed">
        {t('inventory.barcodes.noCamera')}
      </p>
    );
  }
  return (
    <video
      ref={video}
      className="aspect-[4/3] w-full rounded-md bg-muted object-cover"
      muted
      playsInline
      data-testid="scan-video"
    />
  );
}
