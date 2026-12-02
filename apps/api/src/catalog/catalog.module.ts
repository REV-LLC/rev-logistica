import { CatalogPublicController } from './catalog-public.controller';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [CatalogController, CatalogPublicController],
  providers: [CatalogService],
})
export class CatalogModule {}
