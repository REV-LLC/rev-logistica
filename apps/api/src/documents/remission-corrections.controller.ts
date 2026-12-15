import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { RemissionCorrectionsService } from './remission-corrections.service';
type ActorRequest = Request & { user: { sub: string; role: Role } };

@Controller('documents/:documentId/corrections')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.OFFICE)
export class RemissionCorrectionsController {
  constructor(private readonly corrections: RemissionCorrectionsService) {}
  @Get('context')
  context(
    @Param('documentId', ParseUUIDPipe) id: string,
    @Req() req: ActorRequest,
  ) {
    return this.corrections.context(id, req.user.sub);
  }
  @Get('assets')
  assets(
    @Param('documentId', ParseUUIDPipe) id: string,
    @Query('q') query: string | undefined,
    @Req() req: ActorRequest,
  ) {
    return this.corrections.assets(id, query, req.user.sub);
  }
  @Get(':correctionId')
  get(
    @Param('documentId', ParseUUIDPipe) id: string,
    @Param('correctionId', ParseUUIDPipe) correctionId: string,
    @Req() req: ActorRequest,
  ) {
    return this.corrections.get(id, correctionId, req.user.sub);
  }
  @Post('preview')
  preview(
    @Param('documentId', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Req() req: ActorRequest,
  ) {
    return this.corrections.preview(id, body, req.user.sub);
  }
  @Post(':correctionId/confirm')
  confirm(
    @Param('documentId', ParseUUIDPipe) id: string,
    @Param('correctionId', ParseUUIDPipe) correctionId: string,
    @Body() body: unknown,
    @Req() req: ActorRequest,
  ) {
    return this.corrections.confirm(id, correctionId, body, req.user.sub);
  }
}
