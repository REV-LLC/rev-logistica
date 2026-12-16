import { WhatsappOfficeService } from './whatsapp-office.service';
import { WhatsappCustomerProfilesService } from './whatsapp-customer-profiles.service';
import {
  Body,
  BadRequestException,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { OfficeUpload } from './whatsapp-office-media';
import { Role } from '@prisma/client';
import {
  IsBoolean,
  IsUUID,
  IsInt,
  Min,
  MinLength,
  IsDateString,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import type { Response } from 'express';
import sharp from 'sharp';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { WhatsappCustomerService } from './whatsapp-customer.service';
import { WhatsappCloudService } from './whatsapp-cloud.service';
import { PrismaService } from '../prisma/prisma.service';
import { NotFoundException } from '@nestjs/common';
class OfficeMessageDto {
  @IsString() @MinLength(1) @MaxLength(4000) text: string;
  @IsUUID() id: string;
}
class OfficeMediaDto {
  @IsOptional() @IsString() @MaxLength(1024) text?: string;
  @IsUUID() id: string;
}
class ReviewChatDto {
  @IsString() @MaxLength(4000) notes: string;
  @IsBoolean() paused: boolean;
  @IsOptional() @IsDateString() reviewedThrough?: string;
}
class SaveCustomerProfileDto {
  @IsString() @MinLength(2) @MaxLength(80) contactName: string;
  @IsUUID() customerId: string;
  @IsOptional() @IsUUID() customerWorksiteId?: string;
  @IsOptional() @IsUUID() requestId?: string;
  @IsInt() @Min(0) version: number;
}
@Controller('whatsapp-customers')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN, Role.OFFICE)
export class WhatsappCustomerController {
  constructor(
    private readonly customers: WhatsappCustomerService,
    private readonly cloud: WhatsappCloudService,
    private readonly prisma: PrismaService,
    private readonly profiles: WhatsappCustomerProfilesService,
    private readonly office: WhatsappOfficeService,
  ) {}
  @Get()
  list(
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
  ) {
    return this.customers.list(
      search?.slice(0, 100),
      status,
      page ? Number(page) : 0,
    );
  }
  @Get('catalog/customers')
  customerCatalog(@Query('search') search?: string) {
    return this.profiles.customers(search?.slice(0, 160));
  }
  @Get('catalog/worksites')
  worksiteCatalog(
    @Query('customerId', new ParseUUIDPipe()) customerId: string,
    @Query('search') search?: string,
  ) {
    return this.profiles.worksites(customerId, search?.slice(0, 160));
  }
  @Post(':phone/profile')
  saveProfile(
    @Param('phone') phone: string,
    @Body(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    )
    body: SaveCustomerProfileDto,
    @Req() req: { user: { sub: string } },
  ) {
    return this.profiles.save(phone, body, req.user.sub);
  }
  @Post(':phone/messages')
  sendOfficeMessage(
    @Param('phone') phone: string,
    @Body(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    )
    body: OfficeMessageDto,
    @Req() req: { user: { sub: string } },
  ) {
    return this.office.send(phone, body.text, body.id, req.user.sub);
  }
  @Post(':phone/media')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 2, parts: 4 },
    }),
  )
  sendOfficeMedia(
    @Param('phone') phone: string,
    @Body(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    )
    body: OfficeMediaDto,
    @UploadedFile() file: OfficeUpload | undefined,
    @Req() req: { user: { sub: string } },
  ) {
    if (!file)
      throw new BadRequestException('Selecciona una foto o documento.');
    return this.office.send(
      phone,
      body.text ?? '',
      body.id,
      req.user.sub,
      file,
    );
  }
  @Get(':phone/office-messages/:id/attachment')
  async officeAttachment(
    @Param('phone') phone: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ) {
    await this.customers.assertCustomerPhone(phone);
    const message = await this.prisma.whatsappOfficeMessage.findFirst({
      where: {
        id,
        phone,
        phoneNumberId:
          process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || 'not-configured',
        type: { in: ['image', 'document'] },
      },
      select: { type: true, mediaId: true, mediaFilename: true },
    });
    if (!message?.mediaId)
      throw new NotFoundException('Adjunto no disponible.');
    const file =
      message.type === 'image'
        ? await this.cloud.photo(message.mediaId)
        : await this.cloud.document(message.mediaId, message.mediaFilename);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader(
      'Content-Disposition',
      message.type === 'image'
        ? 'inline; filename="foto.jpg"'
        : `attachment; filename="documento"; filename*=UTF-8''${encodeURIComponent('filename' in file ? file.filename : file.originalname)}`,
    );
    res.type(file.mimetype).send(file.buffer);
  }
  @Get(':phone/office-messages')
  officeMessages(
    @Param('phone') phone: string,
    @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return this.office.list(phone, before);
  }
  @Get('updates')
  @Header('Cache-Control', 'private, no-store')
  updates(@Query('after') after?: string) {
    return this.customers.updates(after);
  }
  @Get(':phone')
  detail(
    @Param('phone') phone: string,
    @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return this.customers.detail(phone, before);
  }
  @Patch(':phone')
  review(
    @Param('phone') phone: string,
    @Body(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    )
    body: ReviewChatDto,
    @Req() req: { user: { sub: string } },
  ) {
    return this.customers.review(phone, body, req.user.sub);
  }
  @Get(':phone/messages/:id/photo')
  async photo(
    @Param('phone') phone: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('download') download: string | undefined,
    @Res() res: Response,
  ) {
    await this.customers.assertCustomerPhone(phone);
    const message = await this.prisma.whatsappInboundMessage.findFirst({
      where: { id, phone, employeeId: null, type: 'image' },
    });
    if (!message?.mediaId) throw new NotFoundException('Foto no disponible');
    const file = await this.cloud.photo(message.mediaId);
    res.setHeader('Cache-Control', 'private, no-store');
    if (download === '1') {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.attachment(`whatsapp-${id}.jpg`).type(file.mimetype).send(file.buffer);
      return;
    }
    const buffer = await sharp(file.buffer)
      .resize({ width: 900, withoutEnlargement: true })
      .jpeg({ quality: 72 })
      .toBuffer();
    res.type('image/jpeg').send(buffer);
  }
}
