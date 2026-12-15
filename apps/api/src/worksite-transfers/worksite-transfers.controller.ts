import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { WorksiteTransfersService } from './worksite-transfers.service';
@Controller('worksite-transfers')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.OFFICE)
export class WorksiteTransfersController {
  constructor(private readonly transfers: WorksiteTransfersService) {}
  @Get('context/:siteId') context(
    @Param('siteId', ParseUUIDPipe) id: string,
    @Req() req: any,
  ) {
    return this.transfers.context(id, req.user.sub);
  }
  @Get('commands/:id') get(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: any,
  ) {
    return this.transfers.get(id, req.user.sub);
  }
  @Post('preview') preview(@Body() body: unknown, @Req() req: any) {
    return this.transfers.preview(body, req.user.sub);
  }
  @Post(':id/receive-preview') receive(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Req() req: any,
  ) {
    return this.transfers.preview(body, req.user.sub, id);
  }
  @Post('commands/:id/confirm') confirm(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Req() req: any,
  ) {
    return this.transfers.confirm(id, body, req.user.sub);
  }
}
