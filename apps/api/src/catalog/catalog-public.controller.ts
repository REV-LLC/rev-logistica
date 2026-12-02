import { Controller, Get } from '@nestjs/common';
import { CatalogService } from './catalog.service';

// Only contact types are exposed to the customer update form without a session.
@Controller('catalog/public')
export class CatalogPublicController {
  constructor(private readonly catalog: CatalogService) {}
  @Get('options')
  options() {
    return this.catalog.listPublicOptions();
  }
}
