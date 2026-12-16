import { Controller, Get, Header, Req } from '@nestjs/common';
import type { Receipt } from '@durby/shared';
import type { Request } from 'express';
import { Public } from '../../platform/auth';
import { ReceiptLinkService } from './receipt-link.service';

/**
 * A guest's digital receipt (ADR 0093). No session: the link token (in `Authorization: Bearer`, read by the page from
 * the URL fragment so it never reaches a server log) names the receipt.
 */
@Controller('public/receipt')
export class PublicReceiptController {
  constructor(private readonly links: ReceiptLinkService) {}

  @Public()
  @Get()
  @Header('Cache-Control', 'no-store')
  view(@Req() req: Request): Promise<Receipt> {
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    return this.links.view(token, req.ip ?? req.socket.remoteAddress ?? 'unknown');
  }
}
