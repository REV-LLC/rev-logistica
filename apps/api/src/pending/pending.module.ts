import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PendingService } from './pending.service';
import { PendingController } from './pending.controller';
import { PendingScheduler } from './pending.scheduler';
@Module({
  imports: [PrismaModule, AuthModule, NotificationsModule],
  providers: [PendingService, PendingScheduler],
  controllers: [PendingController],
  exports: [PendingService],
})
export class PendingModule {}
