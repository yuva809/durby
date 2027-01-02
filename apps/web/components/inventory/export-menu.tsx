'use client';

import { zonedParts } from '@durby/shared';
import { ChevronDown, Download } from 'lucide-react';
import { useState } from 'react';
import { Notice } from '../../app/auth-layout';
import { useT } from '../../app/labels-provider';
import { useAuth } from '../../app/providers';
import { brandLogo } from '../../lib/brand-logo';
import { downloadCsv, saveBlob } from '../../lib/csv';
import { csvRows, type ExportTable, pdfBlob, xlsxBlob } from '../../lib/inventory/export';
import { useMoney } from '../pos/money';
import { useBrand } from '../theme-provider';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';

type Format = 'xlsx' | 'csv' | 'pdf';

const FORMATS = [
  ['xlsx', 'inventory.overview.exportExcel'],
  ['csv', 'inventory.overview.exportCsv'],
  ['pdf', 'inventory.overview.exportPdf'],
] as const;

/** Export of a list as Excel, CSV or PDF (docs/modules/inventory.md): the file has what the page lists. */
export function ExportMenu({
  table,
  fileName,
  sheet,
  title,
  filters,
  disabled,
  testId,
}: {
  /** Made when a format is chosen. */
  table: () => ExportTable;
  /** Without the day and the extension. */
  fileName: string;
  sheet: string;
  /** The PDF's title, and under it the filters in use, one per line. */
  title: string;
  filters: () => string[];
  disabled: boolean;
  testId: string;
}) {
  const t = useT();
  const money = useMoney();
  const { session } = useAuth();
  const { logoUrl } = useBrand();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function exportAs(format: Format) {
    const made = table();
    const now = new Date();
    const today = zonedParts(now, Intl.DateTimeFormat().resolvedOptions().timeZone).date;
    const name = `${fileName}-${today}`;
    if (format === 'csv') {
      downloadCsv(name, made.header, csvRows(made));
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      const totalLabel = t('inventory.overview.exportTotal');
      const blob =
        format === 'xlsx'
          ? await xlsxBlob(made, { sheet, totalLabel })
          : await pdfBlob(made, {
              title,
              lines: [
                session?.organizations.find((o) => o.id === session.activeOrganizationId)?.name ??
                  '',
                t('inventory.overview.exportPrinted', {
                  date: new Intl.DateTimeFormat(undefined, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }).format(now),
                }),
                ...filters(),
              ].filter((l) => l !== ''),
              totalLabel,
              page: (page, pages) =>
                t('inventory.overview.exportPage', { page: String(page), pages: String(pages) }),
              money,
              logo: logoUrl ? await brandLogo(logoUrl) : null,
            });
      saveBlob(`${name}.${format}`, blob);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" disabled={disabled || busy} data-testid={testId}>
            <Download aria-hidden />
            {t('inventory.overview.export')}
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {FORMATS.map(([format, label]) => (
            <DropdownMenuItem
              key={format}
              className="min-h-11"
              data-testid={`${testId}-${format}`}
              onSelect={() => void exportAs(format)}
            >
              {t(label)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Notice text={failed ? t('inventory.overview.exportFailed') : null} tone="error" />
    </div>
  );
}
