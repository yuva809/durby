'use client';

import type { FiscalUnit } from '@durby/shared';
import { Download } from 'lucide-react';
import { useT } from '../../app/labels-provider';
import { Button } from '../ui/button';
import { Card } from '../ui/card';

/** What every row says about the TSE and the software (fiskaly SIGN DE, a cloud TSE). */
export const ELSTER_TSE_TYPE = 'Cloud-TSE (fiskaly SIGN DE)';

const csvCell = (value: string) => `"${value.replace(/"/g, '""')}"`;

/** The ELSTER rows as CSV (semicolons, as German spreadsheets open them). */
export function elsterCsv(units: FiscalUnit[], headers: string[], software: string): string {
  const rows = units.map((u) => [
    u.locationName,
    u.address ?? '',
    u.tssSerial ?? '',
    u.clientSerial,
    u.readyAt ? u.readyAt.slice(0, 10) : '',
    ELSTER_TSE_TYPE,
    software,
  ]);
  return [headers, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n');
}

/**
 * The data for the ELSTER registration of each till (ADR 0093, §146a (4) AO): location and address, TSE and till
 * serials, the date it went into use. The owner enters these in "Mein ELSTER" with the tax number.
 */
export function ElsterData({
  units,
  software,
}: {
  units: FiscalUnit[];
  /** The till software's name: the partner brand's product name. */
  software: string;
}) {
  const t = useT();
  const ready = units.filter((u) => u.state === 'ready');
  if (ready.length === 0) return null;
  const headers = [
    t('fiscal.elster.location'),
    t('fiscal.elster.address'),
    t('fiscal.elster.tseSerial'),
    t('fiscal.elster.clientSerial'),
    t('fiscal.elster.since'),
    t('fiscal.elster.tseType'),
    t('fiscal.elster.software'),
  ];

  function download() {
    // A BOM so spreadsheet programs read the umlauts.
    const blob = new Blob(['﻿', elsterCsv(ready, headers, software)], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'elster-kassen.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Card className="flex flex-col gap-3 p-4" data-testid="fiscal-elster">
      <div className="flex flex-col gap-1">
        <h3 className="font-medium">{t('fiscal.elster.title')}</h3>
        <p className="max-w-2xl text-sm text-muted-foreground">{t('fiscal.elster.description')}</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>
              {headers.map((h) => (
                <th key={h} className="whitespace-nowrap py-1 pr-3 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ready.map((u) => (
              <tr
                key={u.locationId}
                className="border-t border-border"
                data-testid="fiscal-elster-row"
              >
                <td className="py-1 pr-3">{u.locationName}</td>
                <td className="py-1 pr-3">{u.address ?? ''}</td>
                <td className="break-all py-1 pr-3">{u.tssSerial}</td>
                <td className="py-1 pr-3">{u.clientSerial}</td>
                <td className="whitespace-nowrap py-1 pr-3">{u.readyAt?.slice(0, 10) ?? ''}</td>
                <td className="py-1 pr-3">{ELSTER_TSE_TYPE}</td>
                <td className="py-1 pr-3">{software}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        <Button variant="outline" onClick={download} data-testid="fiscal-elster-download">
          <Download aria-hidden />
          {t('fiscal.elster.download')}
        </Button>
      </div>
    </Card>
  );
}
