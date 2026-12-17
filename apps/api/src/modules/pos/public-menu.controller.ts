import { Controller, Get, Header, Param, Req, Res, StreamableFile } from '@nestjs/common';
import type { PublicMenu } from '@durby/shared';
import type { Request, Response } from 'express';
import { Public } from '../../platform/auth';
import { PublicMenuService } from './public-menu.service';

/**
 * The public table menu (docs/modules/pos.md → QR menu, ADR 0026): no session, authenticated by
 * nothing but the table's menu link. Reads only; the service checks the `pos` feature itself
 * (`@RequireFeature` can't sit next to `@Public`).
 */
@Controller('public/menu')
export class PublicMenuController {
  constructor(private readonly menus: PublicMenuService) {}

  @Public()
  @Get(':token')
  @Header('Cache-Control', 'no-store')
  menu(@Param('token') token: string, @Req() req: Request): Promise<PublicMenu> {
    return this.menus.menu(token, clientIp(req));
  }

  /** A product's picture (ADR 0049). Its code changes with the picture, so the phone may keep it. */
  @Public()
  @Get(':token/images/:image')
  async image(
    @Param('token') token: string,
    @Param('image') code: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const image = await this.menus.image(token, code, clientIp(req));
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(image.data, { type: image.contentType, length: image.data.length });
  }
}

/** Client address as Express resolves it with `trust proxy` (TRUST_PROXY hops). */
function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}
