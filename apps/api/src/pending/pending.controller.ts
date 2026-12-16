import { Controller, Get, UseGuards, Header } from '@nestjs/common';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { PendingService } from './pending.service';
@Controller('pending')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.OFFICE)
export class PendingController {
  constructor(private readonly service: PendingService) {}
  @Get() @Header('Cache-Control', 'no-store') list() {
    return this.service.list();
  }
}
